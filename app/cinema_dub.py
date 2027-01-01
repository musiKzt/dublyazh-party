from __future__ import annotations

"""Подготовка сцены из онлайн-кинотеки для свободного дубляжа.

По нажатию «Озвучить фрагмент» сервер один раз вырезает двухминутный кусок
открытого фильма с Internet Archive и складывает его в DATA_DIR/cinema-clips.
Дальше это обычный локальный classic-клип: его можно выбрать в комнате,
записать с микрофона, а микс собирается тем же ffmpeg-конвейером.
"""

import json
import logging
import os
import subprocess
import threading
import uuid
from pathlib import Path
from typing import Any

from .config import Settings
from .mixer import probe_video

logger = logging.getLogger("dublyazh.cinema_dub")

ROLE_SETS: dict[str, tuple[str, ...]] = {
    "comedy": ("Герой", "Напарник", "Скептик"),
    "animation": ("Герой", "Напарник", "Злодей"),
    "series": ("Агент", "Учёный", "Скептик"),
    "modern": ("Герой", "Напарник", "Скептик"),
    "horror": ("Свидетель", "Незнакомец", "Голос в тени"),
    "scifi": ("Капитан", "Учёный", "Система"),
    "detective": ("Детектив", "Подозреваемый", "Свидетель"),
    "adventure": ("Герой", "Проводник", "Соперник"),
}
DEFAULT_ROLES = ("Актёр 1", "Актёр 2", "Актёр 3")

_LOCKS: dict[str, threading.Lock] = {}
_LOCKS_GUARD = threading.Lock()


class CinemaDubError(Exception):
    def __init__(self, user_message: str, technical: str = ""):
        super().__init__(user_message)
        self.user_message = user_message
        self.technical = technical


def runtime_clip_id(scene_id: str) -> str:
    return f"cinema-{scene_id}"


def _lock_for(clip_id: str) -> threading.Lock:
    with _LOCKS_GUARD:
        lock = _LOCKS.get(clip_id)
        if lock is None:
            lock = threading.Lock()
            _LOCKS[clip_id] = lock
        return lock


def _run_ffmpeg(command: list[str], timeout: int) -> tuple[bool, str]:
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return False, f"ffmpeg timeout after {timeout} s"
    except OSError as exc:
        return False, f"ffmpeg start failed: {exc}"
    stderr = completed.stderr.decode("utf-8", errors="replace").strip()
    if completed.returncode != 0:
        return False, f"ffmpeg exit {completed.returncode}: {stderr[-2000:]}"
    return True, ""


def _extract_command(
    settings: Settings,
    scene: dict[str, Any],
    target: Path,
    *,
    reencode: bool,
) -> list[str]:
    ffmpeg = settings.resolve_tool("ffmpeg")
    if not ffmpeg:
        raise CinemaDubError(
            "На сервере не найден ffmpeg. Нельзя подготовить сцену из кинотеки.",
            "ffmpeg not found",
        )
    url = str(scene["video_url"])
    command = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error"]
    # Сертификат archive.org проверяется на стороне Python при сборке каталога;
    # ffmpeg в этом окружении не имеет системного хранилища TLS, поэтому для
    # загрузки публичного видео отключаем только его проверку.
    if url.lower().startswith("https://"):
        command += ["-tls_verify", "0"]
    command += [
        "-ss", f"{float(scene['start_s']):.3f}",
        "-t", f"{float(scene['end_s']) - float(scene['start_s']):.3f}",
        "-i", url,
        "-map", "0:v:0",
        "-an",
    ]
    if reencode:
        command += [
            "-vf", "scale=640:-2",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-pix_fmt", "yuv420p",
        ]
    else:
        command += ["-c:v", "copy"]
    command += [
        "-avoid_negative_ts", "make_zero",
        "-movflags", "+faststart",
        str(target),
    ]
    return command


def _make_thumbnail(settings: Settings, video: Path, thumb: Path) -> None:
    ffmpeg = settings.resolve_tool("ffmpeg")
    if not ffmpeg or not video.exists():
        return
    try:
        subprocess.run(
            [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-ss", "1", "-i", str(video), "-frames:v", "1", "-q:v", "4", str(thumb)],
            capture_output=True,
            timeout=30,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        logger.warning("Не удалось сделать превью для сцены кинотеки %s", video.name)


def prepare_cinema_clip(settings: Settings, cinema: dict[str, Any], scene_id: str) -> dict[str, Any]:
    """Готовит (или находит готовый) локальный клип для сцены кинотеки."""
    scene = next((item for item in cinema.get("scenes", []) if item.get("id") == scene_id), None)
    if scene is None:
        raise CinemaDubError("Сцена из кинотеки не найдена.", f"scene not found: {scene_id}")
    clip_id = runtime_clip_id(scene_id)
    directory = settings.cinema_clips_dir
    directory.mkdir(parents=True, exist_ok=True)
    json_path = directory / f"{clip_id}.json"
    video_path = directory / f"{clip_id}.mp4"
    thumb_path = directory / f"{clip_id}.jpg"
    with _lock_for(clip_id):
        if json_path.exists() and video_path.exists() and video_path.stat().st_size > 1024:
            try:
                payload = json.loads(json_path.read_text(encoding="utf-8"))
                if payload.get("native_canvas") is True:
                    return {
                        "clip_id": clip_id,
                        "title": payload.get("title") or scene["title"],
                        "duration_s": float(payload.get("duration_s") or 0),
                        "roles": len(payload.get("roles") or []),
                        "improv_only": bool(payload.get("improv_only")),
                        "already_ready": True,
                    }
            except (OSError, ValueError):
                logger.warning("Повреждён runtime-клип кинотеки %s — пересоберу", clip_id)

        ffprobe = settings.resolve_tool("ffprobe")
        if not ffprobe:
            raise CinemaDubError(
                "На сервере не найден ffprobe. Нельзя подготовить сцену из кинотеки.",
                "ffprobe not found",
            )
        timeout = min(max(int(settings.mix_timeout_seconds), 120), 300)
        token = uuid.uuid4().hex[:10]
        temp_video = directory / f".{clip_id}.{token}.tmp.mp4"
        temp_json = directory / f".{clip_id}.{token}.tmp.json"
        temp_thumb = directory / f".{clip_id}.{token}.tmp.jpg"
        probe: dict[str, Any] | None = None
        errors: list[str] = []
        try:
            for reencode in (False, True):
                ok, error = _run_ffmpeg(_extract_command(settings, scene, temp_video, reencode=reencode), timeout)
                if not ok:
                    errors.append(error)
                    continue
                probe = probe_video(temp_video, ffprobe)
                if probe and probe.get("codec") == "h264" and float(probe.get("duration_s") or 0) > 1.0:
                    break
                errors.append(f"неподходящий результат (ffprobe={probe})")
                try:
                    temp_video.unlink(missing_ok=True)
                except OSError:
                    pass
                probe = None
            if probe is None or not probe.get("codec") == "h264":
                technical = " | ".join(errors)[-2500:]
                logger.error("Не удалось подготовить сцену кинотеки %s: %s", clip_id, technical)
                raise CinemaDubError(
                    "Не удалось подготовить фрагмент с Internet Archive. Проверь соединение или попробуй другую сцену.",
                    technical,
                )
            duration = round(float(probe["duration_s"]), 3)
            os.replace(temp_video, video_path)
            _make_thumbnail(settings, video_path, temp_thumb)
            if temp_thumb.exists():
                try:
                    os.replace(temp_thumb, thumb_path)
                except OSError:
                    pass
            scripted_roles = scene.get("roles")
            improv_only = not bool(scripted_roles)
            if scripted_roles:
                roles = []
                for raw_role in scripted_roles:
                    lines = []
                    for line in raw_role.get("lines", []):
                        line_start = max(0.0, min(float(line["start_s"]), max(0.0, duration - 0.1)))
                        line_end = min(float(line["end_s"]), duration)
                        if line_end <= line_start + 0.05:
                            continue
                        lines.append(
                            {
                                "start_s": round(line_start, 3),
                                "end_s": round(line_end, 3),
                                "text": str(line["text"]),
                            }
                        )
                    if lines:
                        roles.append({"role": str(raw_role["role"]), "lines": lines})
                if len(roles) < 2:
                    raise CinemaDubError(
                        "В сценарной сцене не осталось реплик после подготовки фрагмента.",
                        f"scripted roles lost: {scene_id}",
                    )
                recording_mode = "cue"
                description = (
                    f"Сценарная сцена «{scene['title']}» ({scene['year']}): {len(roles)} роли, "
                    f"текст реплик на языке оригинала. Читай реплики и озвучивай их в свои окна; "
                    "во время записи можно поставить паузу."
                )
            else:
                role_names = ROLE_SETS.get(str(scene.get("category") or ""), DEFAULT_ROLES)
                roles = [
                    {"role": role_name, "start_s": 0.0, "end_s": duration, "text": "Импровизация"}
                    for role_name in role_names
                ]
                recording_mode = "classic"
                description = f"Свободный дубляж фрагмента «{scene['title']}» ({scene['year']}). Придумайте реплики сами: у каждого героя есть примерно две минуты, чтобы озвучить сцену своим голосом."
            payload = {
                "id": clip_id,
                "title": scene["title"],
                "description": description,
                "width": int(probe["width"]),
                "height": int(probe["height"]),
                "fps": int(probe.get("fps") or 24),
                "duration_s": duration,
                "has_audio": False,
                "categories": ["Кинотека"],
                "language": str(scene.get("language") or "ru") if scripted_roles else "ru",
                "is_new": bool(scripted_roles),
                "recording_mode": recording_mode,
                "improv_only": improv_only,
                "native_canvas": True,
                "source_cinema_id": scene_id,
                "roles": roles,
                "credit": {
                    "title": scene["original_title"],
                    "author": "Internet Archive",
                    "license": scene["license"],
                    "license_url": scene["license_url"],
                    "source_url": scene["source_url"],
                    "changes": f"Фрагмент {float(scene['start_s']):.1f}–{float(scene['end_s']):.1f} с; оригинальный звук удалён; роли для свободного дубляжа добавлены игрой.",
                },
            }
            temp_json.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            os.replace(temp_json, json_path)
            logger.info("Сцена кинотеки %s подготовлена для дубляжа: %s, %.1f с", scene_id, video_path.name, duration)
            return {
                "clip_id": clip_id,
                "title": scene["title"],
                "duration_s": duration,
                "roles": len(roles),
                "improv_only": improv_only,
                "already_ready": False,
            }
        finally:
            for temporary in (temp_video, temp_json, temp_thumb):
                if temporary.exists():
                    try:
                        temporary.unlink()
                    except OSError:
                        logger.warning("Не удалось удалить временный файл %s", temporary)
