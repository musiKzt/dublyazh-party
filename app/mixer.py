from __future__ import annotations

import json
import logging
import os
import subprocess
import uuid
from pathlib import Path
from typing import Any

from .config import Settings
from .effects import effect_filter

logger = logging.getLogger("dublyazh.mixer")


class MixError(Exception):
    """Ошибка сборки микса с понятным пользователю текстом и техническими деталями для лога."""

    def __init__(self, user_message: str, technical: str = ""):
        super().__init__(user_message)
        self.user_message = user_message
        self.technical = technical


def _run_json(command: list[str], timeout: int = 30) -> dict[str, Any] | None:
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            timeout=timeout,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if completed.returncode != 0:
        return None
    try:
        return json.loads(completed.stdout.decode("utf-8", errors="replace"))
    except (ValueError, UnicodeDecodeError):
        return None


def probe_video(path: str | Path, ffprobe: str | None) -> dict[str, Any] | None:
    if not ffprobe or not Path(path).exists():
        return None
    payload = _run_json(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height,avg_frame_rate,codec_name:format=duration",
            "-of",
            "json",
            str(path),
        ]
    )
    if not payload:
        return None
    streams = payload.get("streams") or []
    if not streams:
        return None
    stream = streams[0]
    try:
        duration = float((payload.get("format") or {}).get("duration"))
    except (TypeError, ValueError):
        return None
    fps = 24.0
    frame_rate = stream.get("avg_frame_rate") or "24/1"
    try:
        numerator, denominator = frame_rate.split("/")
        if float(denominator) != 0:
            fps = float(numerator) / float(denominator)
    except (ValueError, AttributeError):
        pass
    return {
        "duration_s": duration,
        "width": int(stream.get("width") or 0),
        "height": int(stream.get("height") or 0),
        "fps": round(fps) if fps > 0 else 24,
        "codec": stream.get("codec_name"),
    }


def _decoded_audio_duration(ffmpeg: str | None, path: str | Path) -> float:
    """Длительность по факту декодирования.

    MediaRecorder в Chrome пишет WebM без Duration в контейнере, поэтому ffprobe
    показывает 0.0 с. ffmpeg при декодировании всё равно проходит все пакеты и
    сообщает фактическое время в -progress.
    """
    if not ffmpeg:
        return 0.0
    try:
        completed = subprocess.run(
            [
                ffmpeg,
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostats",
                "-progress",
                "pipe:1",
                "-i",
                str(path),
                "-map",
                "0:a:0",
                "-vn",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            timeout=45,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return 0.0
    if completed.returncode != 0:
        return 0.0
    duration = 0.0
    for line in completed.stdout.decode("utf-8", errors="replace").splitlines():
        key, separator, value = line.partition("=")
        if not separator or key not in {"out_time_us", "out_time_ms"}:
            continue
        try:
            duration = max(duration, int(value.strip()) / 1_000_000)
        except ValueError:
            continue
    return duration


def probe_audio(path: str | Path, ffprobe: str | None, ffmpeg: str | None = None) -> dict[str, Any]:
    """Проверяет, что файл читается ffprobe и содержит непустую аудиодорожку."""
    if not ffprobe:
        raise MixError(
            "На сервере не найден ffprobe. Установите ffmpeg и перезапустите сервер.",
            "ffprobe not found",
        )
    payload = _run_json(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,duration:format=duration,format_name",
            "-of",
            "json",
            str(path),
        ]
    )
    if not payload:
        raise MixError(
            "Файл записи повреждён или не является аудио. Попробуй записать реплику ещё раз.",
            f"ffprobe failed for {path}",
        )
    streams = payload.get("streams") or []
    audio_streams = [stream for stream in streams if stream.get("codec_type") == "audio"]
    if not audio_streams:
        raise MixError(
            "В отправленном файле нет звука. Попробуй записать реплику ещё раз.",
            f"no audio stream in {path}",
        )
    duration = 0.0
    for candidate in [(payload.get("format") or {}).get("duration"), audio_streams[0].get("duration")]:
        try:
            if candidate is not None and float(candidate) > duration:
                duration = float(candidate)
        except (TypeError, ValueError):
            continue
    if duration <= 0.05:
        duration = _decoded_audio_duration(ffmpeg, path)
    if duration <= 0.05:
        raise MixError(
            "Запись получилась слишком короткой. Попробуй записать реплику ещё раз.",
            f"audio too short ({duration}) in {path}",
        )
    return {
        "duration_s": round(duration, 3),
        "codec": audio_streams[0].get("codec_name") or "unknown",
        "format": (payload.get("format") or {}).get("format_name") or "unknown",
    }


def _ass_time(seconds: float) -> str:
    centiseconds = max(0, round(seconds * 100))
    hours, remainder = divmod(centiseconds, 360000)
    minutes, remainder = divmod(remainder, 6000)
    secs, cs = divmod(remainder, 100)
    return f"{hours}:{minutes:02d}:{secs:02d}.{cs:02d}"


def _ass_escape(text: str) -> str:
    escaped = text.replace("\\", "\\\\").replace("{", "(").replace("}", ")")
    return escaped.replace("\r\n", "\\N").replace("\n", "\\N").replace("\r", "\\N")


def build_ass(tracks: list[dict[str, Any]], width: int, height: int) -> str:
    """Генерирует ASS-субтитры с крупным шрифтом и контрастной подложкой.

    Размер шрифта ~5.5% ширины кадра: на телефоне 360 px это не меньше 19.8 px.
    """
    font_size = max(36, round(width * 0.055))
    margin_lr = max(24, round(width * 0.028))
    # Субтитры ставим в нижнюю часть сцены, над карточкой роли и таймлайном клипа,
    # чтобы сцена и подписи не перекрывались.
    margin_v = max(44, round(height * (0.21 if height > width else 0.30)))
    outline = max(8, round(font_size * 0.17))
    style = (
        f"Style: Default,Arial,{font_size},&H00FFFFFF,&H00FFFFFF,&H73000000,&H99000000,"
        f"-1,0,0,0,100,100,0,0,3,{outline},0,2,{margin_lr},{margin_lr},{margin_v},1"
    )
    lines = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {width}",
        f"PlayResY: {height}",
        "WrapStyle: 0",
        "ScaledBorderAndShadow: yes",
        "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        style,
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    subtitle_events: list[dict[str, Any]] = []
    for track in tracks:
        cues = track.get("lines") or [
            {"start_s": track["start_s"], "end_s": track["end_s"], "text": track["text"]}
        ]
        for cue in cues:
            if cue.get("text"):
                subtitle_events.append(cue)
    for cue in sorted(subtitle_events, key=lambda item: (item["start_s"], item["end_s"])):
        lines.append(
            "Dialogue: 0,{start},{end},Default,,0,0,0,,{text}".format(
                start=_ass_time(cue["start_s"]),
                end=_ass_time(cue["end_s"]),
                text=_ass_escape(cue["text"]),
            )
        )
    return "\ufeff" + "\n".join(lines) + "\n"


def _output_canvas(clip: dict[str, Any]) -> tuple[int, int]:
    if clip.get("native_canvas") and int(clip.get("width") or 0) > 0 and int(clip.get("height") or 0) > 0:
        # Сцены из кинотеки вырезаны с исходным разрешением (обычно 640×480):
        # без субтитров видео копируется потоком, без перекодирования на Render.
        return int(clip["width"]), int(clip["height"])
    if clip["height"] > clip["width"]:
        return 720, 1280
    return 1280, 720


def _track_role_groups(tracks: list[dict[str, Any]]) -> list[list[tuple[int, dict[str, Any]]]]:
    """Группирует входные дорожки по ролям, сохраняя порядок первого появления."""
    grouped: dict[str, list[tuple[int, dict[str, Any]]]] = {}
    for input_index, track in enumerate(tracks, start=1):
        key = str(track.get("group", track.get("index", input_index)))
        grouped.setdefault(key, []).append((input_index, track))
    return list(grouped.values())


def build_ffmpeg_command(
    settings: Settings,
    clip: dict[str, Any],
    tracks: list[dict[str, Any]],
    subtitles: bool,
    subtitle_name: str | None,
    output_name: str,
) -> tuple[list[str], str, str, int, int]:
    ffmpeg = settings.resolve_tool("ffmpeg")
    if not ffmpeg:
        raise MixError(
            "На сервере не найден ffmpeg. Установите ffmpeg и перезапустите сервер.",
            "ffmpeg not found",
        )
    out_width, out_height = _output_canvas(clip)
    duration = float(clip["duration_s"])
    # Если субтитры не сжигаются и клип уже нужного размера, видео можно
    # скопировать потоком без перекодирования: на медленном CPU (Render Free,
    # 0.1 ядра) это в разы быстрее, а качество картинки не меняется.
    copy_video = (
        not subtitles
        and int(clip.get("width") or 0) == out_width
        and int(clip.get("height") or 0) == out_height
    )
    filters: list[str] = []
    if not copy_video:
        filters.append(
            f"[0:v]scale={out_width}:{out_height}:force_original_aspect_ratio=decrease,"
            f"pad={out_width}:{out_height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1"
            + (f",subtitles=filename={subtitle_name}" if subtitles and subtitle_name else "")
            + "[vout]"
        )
    role_groups = _track_role_groups(tracks)
    role_names = [pairs[0][1]["role"] for pairs in role_groups]
    for input_index, track in enumerate(tracks, start=1):
        base = (
            f"[{input_index}:a]aresample=48000,"
            "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,"
            "asetpts=PTS-STARTPTS"
        )
        voice_effect = effect_filter(track.get("effect"))
        if voice_effect:
            base += f",{voice_effect}"
        reel = track.get("reel")
        segments = sorted(reel.get("segments", []), key=lambda item: item["reel_start_s"]) if reel else []
        if segments:
            # Запись сделана по короткому куску видео для реплики. Добиваем
            # запись тишиной до длительности куска (apad), обрезаем по нему
            # (atrim), ставим короткие фейды и сдвигаем на исходное время сцены.
            reel_duration = max(float(reel["duration_s"]), 0.01)
            count = len(segments)
            if count == 1:
                filters.append(f"{base},apad=whole_dur={reel_duration:.4f}[rin{input_index}_0]")
            else:
                filters.append(
                    f"{base},apad=whole_dur={reel_duration:.4f},asplit={count}"
                    + "".join(f"[rin{input_index}_{seg_index}]" for seg_index in range(count))
                )
            parts: list[str] = []
            for seg_index, segment in enumerate(segments):
                start = float(segment["reel_start_s"])
                end = float(segment["reel_end_s"])
                length = max(0.01, end - start)
                delay_ms = max(0, round(float(segment["video_start_s"]) * 1000))
                filters.append(
                    f"[rin{input_index}_{seg_index}]atrim=start={start:.4f}:end={end:.4f},asetpts=PTS-STARTPTS,"
                    f"afade=t=in:st=0:d=0.008,afade=t=out:st={max(0.0, length - 0.012):.4f}:d=0.012,"
                    f"adelay={delay_ms}|{delay_ms}[seg{input_index}_{seg_index}]"
                )
                parts.append(f"[seg{input_index}_{seg_index}]")
            if count == 1:
                filters.append(f"[seg{input_index}_0]anull[norm{input_index}]")
            else:
                filters.append(
                    f"{''.join(parts)}amix=inputs={count}:duration=longest:dropout_transition=0:normalize=0,"
                    f"anull[norm{input_index}]"
                )
        else:
            delay_ms = max(0, round(float(track["start_s"]) * 1000))
            filters.append(f"{base},adelay={delay_ms}|{delay_ms}[norm{input_index}]")
    # Несколько реплик одной роли сначала складываются в одну дорожку роли:
    # она идёт и в общий микс, и отдельным AAC-потоком «Роль: …» в MP4.
    for role_seq, pairs in enumerate(role_groups, start=1):
        signals = "".join(f"[norm{input_index}]" for input_index, _ in pairs)
        if len(pairs) == 1:
            filters.append(f"{signals}asplit=2[mix{role_seq}][stem{role_seq}]")
        else:
            filters.append(
                f"{signals}amix=inputs={len(pairs)}:duration=longest:dropout_transition=0:normalize=0,"
                f"asplit=2[mix{role_seq}][stem{role_seq}]"
            )
    mix_inputs = "".join(f"[mix{index}]" for index in range(1, len(role_groups) + 1))
    filters.append(
        f"{mix_inputs}amix=inputs={len(role_groups)}:duration=longest:dropout_transition=0:normalize=0,"
        f"alimiter=limit=0.95,atrim=0:{duration:.3f},asetpts=PTS-STARTPTS[aout]"
    )
    command: list[str] = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        clip["video_path"],
    ]
    for track in tracks:
        command += ["-i", track["file_path"]]
    command += ["-filter_complex", ";".join(filters)]
    command += ["-map", "0:v:0"] if copy_video else ["-map", "[vout]"]
    command += ["-map", "[aout]"]
    for index in range(1, len(role_groups) + 1):
        command += ["-map", f"[stem{index}]"]
    if copy_video:
        command += ["-c:v", "copy"]
    else:
        command += [
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
        ]
    command += [
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-metadata",
        "title=Дубляж Пати",
        "-metadata:s:a:0",
        "title=Общий микс",
        "-disposition:a:0",
        "default",
    ]
    for index, role_name in enumerate(role_names, start=1):
        command += [
            f"-metadata:s:a:{index}",
            f"title=Роль: {role_name}",
            f"-disposition:a:{index}",
            "0",
        ]
    command += ["-t", f"{duration:.3f}", "-movflags", "+faststart", "-f", "mp4", output_name]
    return command, ";".join(filters), output_name, out_width, out_height


def run_mix(
    settings: Settings,
    code: str,
    round_no: int,
    clip: dict[str, Any],
    tracks: list[dict[str, Any]],
    burn_subtitles: bool,
) -> dict[str, Any]:
    """Собирает микс. Запускается из отдельного потока (asyncio.to_thread)."""
    if not tracks:
        raise MixError("Некому озвучивать: нет ни одной загруженной дорожки.", "no tracks")
    clip_path = Path(clip["video_path"])
    if not clip_path.exists():
        raise MixError("Видео клипа не найдено. Выберите другой клип или восстановите файл.", f"clip missing: {clip_path}")
    for track in tracks:
        if not Path(track["file_path"]).exists():
            raise MixError(
                f"Не найдена запись роли «{track['role']}». Попросите игрока записать реплику ещё раз.",
                f"recording missing: {track['file_path']}",
            )
    ffprobe = settings.resolve_tool("ffprobe")
    if not ffprobe:
        raise MixError(
            "На сервере не найден ffprobe. Установите ffmpeg и перезапустите сервер.",
            "ffprobe not found",
        )
    for track in tracks:
        try:
            probe_audio(track["file_path"], ffprobe, settings.resolve_tool("ffmpeg"))
        except MixError as exc:
            raise MixError(
                f"Запись роли «{track['role']}» повреждена. Попросите игрока записать её заново.",
                f"{exc.technical}; role={track['role']}",
            ) from exc

    work_dir = settings.mixes_dir / code
    work_dir.mkdir(parents=True, exist_ok=True)
    output_path = work_dir / f"{round_no}.mp4"
    token = uuid.uuid4().hex[:12]
    temp_output = work_dir / f".{round_no}.{token}.tmp.mp4"
    subtitle_name: str | None = None
    use_subtitles = bool(burn_subtitles and tracks)
    if use_subtitles:
        subtitle_name = f".{round_no}.{token}.ass"
        (work_dir / subtitle_name).write_text(
            build_ass(tracks, *(_output_canvas(clip))),
            encoding="utf-8",
        )
    command, filters, _, out_width, out_height = build_ffmpeg_command(
        settings,
        clip,
        tracks,
        use_subtitles,
        subtitle_name,
        temp_output.name,
    )
    logger.info(
        "Сборка микса room=%s round=%s tracks=%s subtitles=%s canvas=%sx%s filters=%s",
        code,
        round_no,
        len(tracks),
        use_subtitles,
        out_width,
        out_height,
        filters,
    )
    try:
        completed = subprocess.run(
            command,
            cwd=str(work_dir),
            capture_output=True,
            timeout=settings.mix_timeout_seconds,
            check=False,
        )
        stderr = completed.stderr.decode("utf-8", errors="replace").strip()
        if completed.returncode != 0:
            technical = f"ffmpeg exit {completed.returncode}: {stderr[-3000:]}"
            logger.error("Ошибка ffmpeg при сборке микса room=%s round=%s: %s", code, round_no, technical)
            raise MixError(
                "Не удалось собрать микс. Проверьте, что ffmpeg установлен и файлы записей не повреждены, затем попробуйте ещё раз.",
                technical,
            )
        if not temp_output.exists() or temp_output.stat().st_size < 1024:
            raise MixError(
                "Не удалось собрать микс: итоговый файл не создан. Попробуйте ещё раз.",
                "output missing or empty",
            )
        os.replace(temp_output, output_path)
    except subprocess.TimeoutExpired as exc:
        logger.error("ffmpeg не уложился в таймаут room=%s round=%s", code, round_no)
        raise MixError(
            "Сборка микса заняла слишком много времени. Попробуйте ещё раз.",
            f"ffmpeg timeout after {settings.mix_timeout_seconds} s",
        ) from exc
    finally:
        for temporary in (temp_output, work_dir / subtitle_name if subtitle_name else None):
            if temporary and temporary.exists():
                try:
                    temporary.unlink()
                except OSError:
                    logger.warning("Не удалось удалить временный файл %s", temporary)

    stat = output_path.stat()
    audio_streams = len(_track_role_groups(tracks)) + 1
    return {
        "path": str(output_path),
        "size_bytes": stat.st_size,
        "mtime_ms": int(stat.st_mtime * 1000),
        "width": out_width,
        "height": out_height,
        "duration_s": round(float(clip["duration_s"]), 3),
        "audio_streams": audio_streams,
        "subtitles_burned": use_subtitles,
    }
