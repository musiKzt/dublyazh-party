from __future__ import annotations

"""Своё видео пользователя: нормализация ffmpeg и сохранение как classic-клип.

Загруженный файл превращается в H.264 MP4 без звука (до 3 минут), получает
3 роли для свободной импровизации и попадает в отдельный каталог
`DATA_DIR/custom-clips` (категория «Мои видео»). На бесплатном Render каталог
живёт до перезапуска контейнера.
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

logger = logging.getLogger("dublyazh.custom_clips")

CUSTOM_CATEGORY = "Мои видео"
ROLE_NAMES = ("Герой", "Напарник", "Скептик")
_PROCESS_LOCK = threading.Lock()


class CustomClipError(Exception):
    def __init__(self, user_message: str, code: str = "custom_clip_error", status_code: int = 400, technical: str = ""):
        super().__init__(user_message)
        self.user_message = user_message
        self.code = code
        self.status_code = status_code
        self.technical = technical


def _clean_title(title: str, original_name: str = "") -> str:
    value = " ".join(str(title or "").split()).strip()[:80]
    if not value:
        stem = Path(str(original_name or "")).stem
        value = " ".join(stem.replace("_", " ").replace(".", " ").split()).strip()[:80]
    return value or "Моё видео"


def _run(command: list[str], timeout: int) -> tuple[bool, str]:
    try:
        completed = subprocess.run(command, capture_output=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        return False, f"ffmpeg timeout after {timeout} s"
    except OSError as exc:
        return False, f"ffmpeg start failed: {exc}"
    stderr = completed.stderr.decode("utf-8", errors="replace").strip()
    if completed.returncode != 0:
        return False, f"ffmpeg exit {completed.returncode}: {stderr[-2000:]}"
    return True, ""


def create_custom_clip(settings: Settings, source_path: Path, title: str, original_name: str = "") -> dict[str, Any]:
    """Обрабатывает загруженный файл и создаёт клип в custom_clips_dir."""
    ffmpeg = settings.resolve_tool("ffmpeg")
    ffprobe = settings.resolve_tool("ffprobe")
    if not ffmpeg or not ffprobe:
        raise CustomClipError(
            "На сервере не найдены ffmpeg/ffprobe — видео сейчас добавить нельзя.",
            "tools_missing",
            503,
            "ffmpeg/ffprobe not found",
        )
    with _PROCESS_LOCK:
        try:
            source_probe = probe_video(source_path, ffprobe)
        except Exception as exc:  # noqa: BLE001 - повреждённый файл не должен ронять сервер
            source_probe = None
            logger.warning("Не удалось прочитать загруженное видео %s: %s", original_name, exc)
        if not source_probe or not source_probe.get("duration_s") or not source_probe.get("width") or not source_probe.get("height"):
            raise CustomClipError(
                "Не удалось распознать видео. Загрузи обычный видеофайл (MP4, WebM, MOV или MKV).",
                "bad_video",
                400,
                str(source_probe),
            )
        max_seconds = max(15, int(settings.max_custom_video_seconds))
        directory = settings.custom_clips_dir
        directory.mkdir(parents=True, exist_ok=True)
        clip_id = f"custom-{uuid.uuid4().hex[:12]}"
        token = uuid.uuid4().hex[:8]
        temp_video = directory / f".{clip_id}.{token}.tmp.mp4"
        temp_thumb = directory / f".{clip_id}.{token}.tmp.jpg"
        final_video = directory / f"{clip_id}.mp4"
        final_thumb = directory / f"{clip_id}.jpg"
        json_path = directory / f"{clip_id}.json"
        timeout = max(300, min(int(settings.mix_timeout_seconds), 600))
        base_command = [
            ffmpeg, "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(source_path),
            "-t", f"{max_seconds}",
            "-map", "0:v:0",
            "-an",
        ]
        # Обычный скачанный MP4 (H.264) просто перепаковываем без звука — это
        # секунды даже на слабом CPU Render. Остальное перекодируем в H.264.
        can_copy = (
            str(source_probe.get("codec") or "").lower() == "h264"
            and int(source_probe.get("width") or 0) <= 1920
            and int(source_probe.get("height") or 0) <= 1920
        )
        transcode_command = base_command + [
            "-vf", "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-pix_fmt", "yuv420p",
            "-movflags", "+faststart",
            str(temp_video),
        ]
        copy_command = base_command + [
            "-c:v", "copy",
            "-movflags", "+faststart",
            str(temp_video),
        ]
        try:
            error = ""
            ok = False
            if can_copy:
                ok, error = _run(copy_command, timeout)
                if ok and temp_video.exists():
                    copied_probe = probe_video(temp_video, ffprobe)
                    if not copied_probe or not copied_probe.get("duration_s"):
                        ok = False
                        error = "copy probe failed"
                        try:
                            temp_video.unlink(missing_ok=True)
                        except OSError:
                            pass
            if not ok:
                ok, error = _run(transcode_command, timeout)
            if not ok or not temp_video.exists():
                logger.error("Не удалось обработать пользовательское видео %s: %s", original_name, error)
                raise CustomClipError(
                    "Не удалось обработать видео. Попробуй файл поменьше или в формате MP4 (H.264).",
                    "transcode_failed",
                    400,
                    error,
                )
            probe = probe_video(temp_video, ffprobe)
            if not probe or not probe.get("duration_s") or not probe.get("width") or not probe.get("height"):
                raise CustomClipError(
                    "После обработки не удалось прочитать видео. Попробуй другой файл.",
                    "probe_failed",
                    400,
                    str(probe),
                )
            try:
                _run(
                    [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-ss", "1", "-i", str(temp_video), "-frames:v", "1", "-q:v", "4", str(temp_thumb)],
                    30,
                )
            except Exception:  # noqa: BLE001 - превью не критично
                logger.warning("Не удалось сделать превью для пользовательского видео %s", clip_id)
            os.replace(temp_video, final_video)
            if temp_thumb.exists():
                os.replace(temp_thumb, final_thumb)
            duration = round(float(probe["duration_s"]), 3)
            clean_title = _clean_title(title, original_name)
            roles = [
                {"role": role_name, "start_s": 0.0, "end_s": duration, "text": "Импровизация"}
                for role_name in ROLE_NAMES
            ]
            payload = {
                "id": clip_id,
                "title": clean_title,
                "description": "Видео, добавленное пользователем. Свободная импровизация: придумайте реплики сами.",
                "width": int(probe["width"]),
                "height": int(probe["height"]),
                "fps": int(probe.get("fps") or 24),
                "duration_s": duration,
                "has_audio": False,
                "categories": [CUSTOM_CATEGORY],
                "language": "ru",
                "is_new": True,
                "recording_mode": "classic",
                "improv_only": True,
                "native_canvas": True,
                "roles": roles,
            }
            json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            logger.info("Загружено своё видео %s: %s, %.1f с, %sx%s", clip_id, clean_title, duration, probe["width"], probe["height"])
            return {
                "id": clip_id,
                "title": clean_title,
                "duration_s": duration,
                "width": int(probe["width"]),
                "height": int(probe["height"]),
                "trimmed": float(source_probe["duration_s"]) > max_seconds + 0.5,
                "max_seconds": max_seconds,
            }
        finally:
            for temporary in (temp_video, temp_thumb):
                if temporary.exists():
                    try:
                        temporary.unlink()
                    except OSError:
                        logger.warning("Не удалось удалить временный файл %s", temporary)
