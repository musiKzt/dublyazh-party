"""Куски видео для порепличной записи полных сцен.

В полноценной сцене у роли несколько реплик, разбросанных по времени. Чтобы
игрок не ждал чужие сцены и не записывал одну длинную дорожку, для каждой
реплики собирается отдельный короткий ролик: сама реплика плюс подводка до
0,25 с до/после (в пределах половины паузы до соседей). Игрок записывает
каждую реплику своей кнопкой: отсчёт 3–2–1, затем можно говорить в любой
момент, пока идёт этот кусок; запись останавливается сама в конце куска.

Таймлайн хранится в метаданных клипа (`role["timeline"]`): для каждой реплики
есть кадры исходного видео, время реплики внутри куска и версия. При сборке
микса сервер кладёт запись каждой реплики на исходное место в полной сцене.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import subprocess
import threading
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:  # предотвращаем циклический импорт при создании приложения
    from .config import Settings

logger = logging.getLogger("dublyazh.reels")

REEL_PAD_S = 0.25
REEL_RENDER_TIMEOUT_S = 180

_FILE_LOCKS: dict[str, threading.Lock] = {}
_FILE_LOCKS_GUARD = threading.Lock()


class ReelError(Exception):
    """Кусок видео не удалось подготовить; пользователь видит короткий русский текст."""

    def __init__(self, user_message: str, technical: str = ""):
        super().__init__(user_message)
        self.user_message = user_message
        self.technical = technical


def _lock_for(path: Path) -> threading.Lock:
    key = str(path)
    with _FILE_LOCKS_GUARD:
        lock = _FILE_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _FILE_LOCKS[key] = lock
        return lock


def build_reel_timeline(cues: list[dict[str, Any]], duration_s: float, fps: float | int) -> dict[str, Any]:
    """Строит покадровый таймлайн кусков для всех реплик одной роли.

    На вход — уже проверенные реплики (start_s/end_s в исходном клипе).
    Возвращает длительность каждого куска, времена реплик (и в накопленном
    таймлайне, и внутри своего куска) и сегменты «кусок → исходный клип».
    Границы выровнены по кадрам, чтобы ffmpeg и браузер видели одинаковые времена.
    """
    rate = float(fps or 24)
    if rate <= 0:
        rate = 24.0
    total_frames = max(1, round(float(duration_s) * rate))
    pad_frames = max(1, round(REEL_PAD_S * rate))

    cue_frames: list[tuple[int, int]] = []
    for cue in cues:
        start_f = min(total_frames - 1, max(0, round(float(cue["start_s"]) * rate)))
        end_f = min(total_frames, max(start_f + 1, round(float(cue["end_s"]) * rate)))
        cue_frames.append((start_f, end_f))

    raw_segments: list[tuple[int, int]] = []
    previous_segment_end = 0
    for index, (cue_start_f, cue_end_f) in enumerate(cue_frames):
        previous_cue_end_f = cue_frames[index - 1][1] if index > 0 else 0
        next_cue_start_f = cue_frames[index + 1][0] if index + 1 < len(cue_frames) else total_frames
        gap_before = max(0, cue_start_f - previous_cue_end_f)
        gap_after = max(0, next_cue_start_f - cue_end_f)
        lead = min(pad_frames, gap_before // 2) if index > 0 else min(pad_frames, cue_start_f)
        tail = min(pad_frames, gap_after // 2) if index + 1 < len(cue_frames) else min(pad_frames, total_frames - cue_end_f)
        segment_start_f = max(previous_segment_end, cue_start_f - lead)
        segment_start_f = min(segment_start_f, cue_start_f)
        segment_end_f = min(total_frames, cue_end_f + tail)
        if segment_end_f <= segment_start_f:
            segment_end_f = min(total_frames, max(segment_start_f + 1, cue_end_f))
        raw_segments.append((segment_start_f, segment_end_f))
        previous_segment_end = segment_end_f

    lines: list[dict[str, Any]] = []
    segments: list[dict[str, Any]] = []
    reel_frame = 0
    for index, ((cue_start_f, cue_end_f), (segment_start_f, segment_end_f)) in enumerate(zip(cue_frames, raw_segments)):
        frame_count = segment_end_f - segment_start_f
        reel_end_frame = reel_frame + frame_count
        line_start_in_clip = round((cue_start_f - segment_start_f) / rate, 4)
        line_end_in_clip = round((cue_end_f - segment_start_f) / rate, 4)
        lines.append(
            {
                "index": index,
                "start_s": round((reel_frame + cue_start_f - segment_start_f) / rate, 4),
                "end_s": round((reel_frame + cue_end_f - segment_start_f) / rate, 4),
            }
        )
        segments.append(
            {
                "line_index": index,
                "reel_start_s": round(reel_frame / rate, 4),
                "reel_end_s": round(reel_end_frame / rate, 4),
                "video_start_s": round(segment_start_f / rate, 4),
                "video_end_s": round(segment_end_f / rate, 4),
                "source_start_frame": segment_start_f,
                "frame_count": frame_count,
                "duration_s": round(frame_count / rate, 4),
                "line_start_s": line_start_in_clip,
                "line_end_s": line_end_in_clip,
            }
        )
        reel_frame = reel_end_frame

    return {
        "fps": rate,
        "duration_s": round(reel_frame / rate, 4),
        "frames": reel_frame,
        "lines": lines,
        "segments": segments,
        "pad_s": REEL_PAD_S,
    }


def reel_version(clip_id: str, fps: float | int, timeline: dict[str, Any], asset_signature: str) -> str:
    """Версия кусков: меняется при изменении кадров, таймлайна или исходного видео."""
    payload = {
        "clip": clip_id,
        "asset": asset_signature,
        "fps": fps,
        "frames": timeline.get("frames"),
        "lines": [[line["start_s"], line["end_s"]] for line in timeline.get("lines", [])],
        "segments": [
            [
                segment["source_start_frame"],
                segment["frame_count"],
                segment["video_start_s"],
                segment["video_end_s"],
                segment.get("line_start_s"),
                segment.get("line_end_s"),
            ]
            for segment in timeline.get("segments", [])
        ],
    }
    encoded = json.dumps(payload, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return hashlib.sha1(encoded).hexdigest()[:12]


def _select_filter(reel: dict[str, Any], segment: dict[str, Any]) -> str:
    start = int(segment["source_start_frame"])
    end = start + int(segment["frame_count"]) - 1
    fps = float(reel["fps"])
    return f"fps={fps},select='between(n,{start},{end})',setpts=N/({fps}*TB)"


def _is_cached(video_path: Path, marker_path: Path, version: str) -> bool:
    if not video_path.exists() or video_path.stat().st_size <= 0:
        return False
    try:
        marker = json.loads(marker_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    return bool(marker.get("version") == version and marker.get("frames"))


def _render_cue(
    ffmpeg: str,
    clip: dict[str, Any],
    role: dict[str, Any],
    segment: dict[str, Any],
    cue_index: int,
    root: Path,
) -> Path:
    timeline = role["timeline"]
    role_index = int(role["index"])
    output_dir = root / str(role_index)
    final_path = output_dir / f"{cue_index}.mp4"
    marker_path = final_path.with_suffix(".json")
    version = f"{timeline.get('version', '')}-{cue_index}"
    if _is_cached(final_path, marker_path, version):
        return final_path

    with _lock_for(final_path):
        if _is_cached(final_path, marker_path, version):
            return final_path
        output_dir.mkdir(parents=True, exist_ok=True)
        temp_path = output_dir / f".{cue_index}.{os.getpid()}.{threading.get_ident()}.tmp.mp4"
        fps = float(timeline["fps"])
        # Быстрый точный seek до начала куска: ffmpeg декодирует только последний
        # GOP и сам кусок, а не всё видео с нулевого кадра. Для длинных runtime-сцен
        # (сценарные сцены кинотеки) это в разы ускоряет подготовку реплик на Render.
        command = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{max(0.0, float(segment['video_start_s'])):.6f}",
            "-i",
            clip["video_path"],
            "-an",
            "-map",
            "0:v:0",
            "-vf",
            f"fps={fps:g}",
            "-frames:v",
            str(int(segment["frame_count"])),
            "-r",
            f"{fps:g}",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "20",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            str(temp_path),
        ]
        started = time.monotonic()
        try:
            completed = subprocess.run(command, capture_output=True, timeout=REEL_RENDER_TIMEOUT_S)
        except (OSError, subprocess.TimeoutExpired) as exc:
            temp_path.unlink(missing_ok=True)
            raise ReelError(
                f"Не удалось подготовить кусок видео для реплики {cue_index + 1} роли «{role['role']}». Попробуй начать запись ещё раз.",
                f"{type(exc).__name__}: {exc}",
            ) from exc
        if completed.returncode != 0:
            temp_path.unlink(missing_ok=True)
            technical = completed.stderr.decode("utf-8", errors="replace")[-2000:]
            logger.error("ffmpeg не собрал кусок clip=%s role=%s cue=%s: %s", clip["id"], role["role"], cue_index, technical)
            raise ReelError(
                f"Не удалось подготовить кусок видео для реплики {cue_index + 1} роли «{role['role']}». Попробуй начать запись ещё раз.",
                technical,
            )
        os.replace(temp_path, final_path)
        marker = {
            "version": version,
            "clip_id": clip["id"],
            "role_index": role_index,
            "cue_index": cue_index,
            "role": role["role"],
            "frames": int(segment["frame_count"]),
            "duration_s": segment.get("duration_s", round(int(segment["frame_count"]) / fps, 4)),
            "generated_at_ms": int(time.time() * 1000),
        }
        marker_tmp = marker_path.with_suffix(".json.tmp")
        marker_tmp.write_text(json.dumps(marker, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(marker_tmp, marker_path)
        logger.info(
            "Кусок реплики готов clip=%s role=%s cue=%s frames=%s за %.2fс -> %s",
            clip["id"],
            role["role"],
            cue_index + 1,
            segment["frame_count"],
            time.monotonic() - started,
            final_path.relative_to(root),
        )
        return final_path


def ensure_cue_clips(settings: "Settings", clip: dict[str, Any]) -> dict[tuple[int, int], Path]:
    """Готовит (или берёт из кеша) короткие видео для каждой реплики каждой роли.

    Для классических клипов (recording_mode == "classic") ничего не делает.
    Возвращает словарь «(номер роли, номер реплики) → путь к mp4».
    """
    if clip.get("recording_mode") != "cue":
        return {}
    ffmpeg = settings.resolve_tool("ffmpeg")
    if not ffmpeg:
        raise ReelError(
            "На сервере не найден ffmpeg — без него не получится подготовить куски видео для реплик.",
            "ffmpeg not found",
        )
    root = settings.reels_dir / clip["id"]
    result: dict[tuple[int, int], Path] = {}
    for role in clip.get("roles", []):
        timeline = role.get("timeline")
        if not timeline:
            continue
        for cue_index, segment in enumerate(timeline.get("segments", [])):
            result[(int(role["index"]), cue_index)] = _render_cue(ffmpeg, clip, role, segment, cue_index, root)
    return result
