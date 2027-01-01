from __future__ import annotations

import hashlib
import json
import logging
import threading
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote

from .reels import build_reel_timeline, reel_version

logger = logging.getLogger("dublyazh.clips")

INVALID_CLIP_MESSAGE = "Клип «{name}» пропущен: {reason}"


def _asset_signature(path: Path) -> str:
    """Сигнатура исходного видео по содержимому (размер + SHA-1).

    Не зависит от mtime/имени файла: заранее нарезанные в образе куски реплик
    остаются валидными после копирования клипов в другой каталог.
    """
    digest = hashlib.sha1()
    try:
        with path.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        return f"{path.stat().st_size}:{digest.hexdigest()}"
    except OSError:
        return ""


class ClipCatalog:
    """Каталог локальных клипов: <id>.mp4 + <id>.json.

    JSON может быть объектом с полями roles/title/description/duration_s/width/height
    или просто списком ролей. Недостающие длительность и размеры берутся из ffprobe.
    """

    def __init__(
        self,
        clips_dir: Path,
        probe: Callable[[Path], dict[str, Any] | None] | None = None,
        runtime_dir: Path | None = None,
        custom_dir: Path | None = None,
    ):
        self.clips_dir = Path(clips_dir)
        self.runtime_dir = Path(runtime_dir) if runtime_dir is not None else None
        self.custom_dir = Path(custom_dir) if custom_dir is not None else None
        self._probe = probe
        self._lock = threading.RLock()
        self._items: dict[str, dict[str, Any]] = {}
        self._custom_items: dict[str, dict[str, Any]] = {}
        self._runtime_items: dict[str, dict[str, Any]] = {}
        self._signatures: dict[str, tuple[Any, ...]] = {}

    @staticmethod
    def _thumbnail_path(clips_dir: Path, clip_id: str) -> Path | None:
        for suffix in (".jpg", ".jpeg", ".png", ".webp"):
            candidate = clips_dir / f"{clip_id}{suffix}"
            if candidate.exists():
                return candidate
        return None

    def refresh(self) -> None:
        with self._lock:
            builtin_items, builtin_signatures = self._scan_dir(self.clips_dir, runtime=False)
            if self.custom_dir is not None:
                custom_items, custom_signatures = self._scan_dir(self.custom_dir, runtime=False, custom=True)
            else:
                custom_items, custom_signatures = {}, {}
            if self.runtime_dir is not None:
                runtime_items, runtime_signatures = self._scan_dir(self.runtime_dir, runtime=True)
            else:
                runtime_items, runtime_signatures = {}, {}
            self._items = builtin_items
            self._custom_items = custom_items
            self._runtime_items = runtime_items
            self._signatures = {**builtin_signatures, **custom_signatures, **runtime_signatures}

    def _scan_dir(self, directory: Path, *, runtime: bool, custom: bool = False) -> tuple[dict[str, dict[str, Any]], dict[str, tuple[Any, ...]]]:
        if not directory.exists():
            return {}, {}
        cache = self._runtime_items if runtime else (self._custom_items if custom else self._items)
        current: dict[str, dict[str, Any]] = {}
        signatures: dict[str, tuple[Any, ...]] = {}
        for json_path in sorted(directory.glob("*.json")):
            clip_id = json_path.stem
            if runtime and not clip_id.startswith("cinema-"):
                continue
            cache_key = ("runtime:" if runtime else ("custom:" if custom else "clip:")) + clip_id
            video_path = directory / f"{clip_id}.mp4"
            if not video_path.exists():
                logger.warning(INVALID_CLIP_MESSAGE.format(name=clip_id, reason="рядом нет MP4-файла с тем же именем"))
                continue
            try:
                json_stat = json_path.stat()
                video_stat = video_path.stat()
                thumbnail_path = self._thumbnail_path(directory, clip_id)
                thumbnail_stat = thumbnail_path.stat() if thumbnail_path is not None else None
                signature = (
                    (json_stat.st_mtime_ns, json_stat.st_size),
                    (video_stat.st_mtime_ns, video_stat.st_size),
                    (thumbnail_stat.st_mtime_ns, thumbnail_stat.st_size) if thumbnail_stat is not None else None,
                )
                if cache_key in self._signatures and self._signatures[cache_key] == signature and clip_id in cache:
                    current[clip_id] = cache[clip_id]
                    signatures[cache_key] = signature
                    continue
                payload = json.loads(json_path.read_text(encoding="utf-8-sig"))
                if isinstance(payload, list):
                    payload = {"roles": payload}
                if not isinstance(payload, dict):
                    raise ValueError("JSON должен быть объектом или списком ролей")
                probed = self._probe(video_path) if self._probe else None
                metadata = self._validate(clip_id, video_path, payload, probed)
                if runtime:
                    metadata["video_url"] = f"/media/cinema-clips/{quote(video_path.name)}"
                    if thumbnail_path is not None:
                        metadata["thumbnail_url"] = f"/media/cinema-clips/{quote(thumbnail_path.name)}"
                    metadata["runtime"] = True
                elif custom:
                    metadata["video_url"] = f"/media/custom-clips/{quote(video_path.name)}"
                    if thumbnail_path is not None:
                        metadata["thumbnail_url"] = f"/media/custom-clips/{quote(thumbnail_path.name)}"
                    metadata["custom"] = True
                current[clip_id] = metadata
                signatures[cache_key] = signature
            except Exception as exc:  # noqa: BLE001 - один плохой клип не должен ломать каталог
                logger.warning(INVALID_CLIP_MESSAGE.format(name=clip_id, reason=exc))
        return current, signatures

    @staticmethod
    def _normalize_cues(raw_role: dict[str, Any], role_name: str, duration: float) -> list[dict[str, Any]]:
        """Приводит роль к списку реплик.

        Поддерживаются оба формата:
        - старый: {role, start_s, end_s, text} — одна реплика;
        - полный сценарий: {role, lines: [{start_s, end_s, text}, ...]}.
        Реплики одной роли не должны пересекаться по времени.
        """
        raw_lines = raw_role.get("lines")
        if raw_lines is None:
            raw_lines = [
                {
                    "start_s": raw_role.get("start_s"),
                    "end_s": raw_role.get("end_s"),
                    "text": raw_role.get("text"),
                }
            ]
        if not isinstance(raw_lines, list) or not 1 <= len(raw_lines) <= 40:
            raise ValueError(f"у роли «{role_name}» должно быть от 1 до 40 реплик")
        cues: list[dict[str, Any]] = []
        for number, raw_line in enumerate(raw_lines, start=1):
            if not isinstance(raw_line, dict):
                raise ValueError(f"реплика №{number} роли «{role_name}» должна быть объектом")
            text = raw_line.get("text")
            start_s, end_s = raw_line.get("start_s"), raw_line.get("end_s")
            if not isinstance(text, str) or not text.strip():
                raise ValueError(f"у роли «{role_name}» пустая реплика №{number}")
            try:
                start_s, end_s = float(start_s), float(end_s)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"у роли «{role_name}» некорректный таймкод реплики №{number}") from exc
            if start_s < 0 or end_s <= start_s:
                raise ValueError(f"у роли «{role_name}» реплика №{number}: конец должен быть больше начала")
            if end_s > duration + 0.05:
                raise ValueError(
                    f"реплика №{number} роли «{role_name}» выходит за пределы клипа ({duration:.2f} с)"
                )
            cues.append(
                {
                    "start_s": round(start_s, 3),
                    "end_s": round(end_s, 3),
                    "text": text.strip()[:400],
                }
            )
        cues.sort(key=lambda item: (item["start_s"], item["end_s"]))
        for previous, current in zip(cues, cues[1:]):
            if current["start_s"] < previous["end_s"] - 0.001:
                raise ValueError(f"реплики роли «{role_name}» пересекаются по времени")
        if sum(len(cue["text"]) for cue in cues) > 8000:
            raise ValueError(f"у роли «{role_name}» слишком много текста")
        return [{"index": index, **cue} for index, cue in enumerate(cues)]

    @staticmethod
    def _validate(clip_id: str, video_path: Path, payload: dict[str, Any], probed: dict[str, Any] | None) -> dict[str, Any]:
        roles = payload.get("roles")
        if not isinstance(roles, list) or not 2 <= len(roles) <= 6:
            raise ValueError("нужно от 2 до 6 ролей")
        duration = payload.get("duration_s") or (probed or {}).get("duration_s")
        width = payload.get("width") or (probed or {}).get("width")
        height = payload.get("height") or (probed or {}).get("height")
        if not duration or float(duration) <= 0:
            raise ValueError("не удалось определить длительность видео")
        if not width or not height:
            raise ValueError("не удалось определить размеры видео")
        duration = round(float(duration), 3)
        width, height = int(width), int(height)
        clean_roles: list[dict[str, Any]] = []
        for index, role in enumerate(roles):
            if not isinstance(role, dict):
                raise ValueError(f"роль №{index + 1} должна быть объектом")
            name = role.get("role")
            if not isinstance(name, str) or not name.strip():
                raise ValueError(f"у роли №{index + 1} нет названия")
            clean_name = name.strip()[:60]
            cues = ClipCatalog._normalize_cues(role, clean_name, duration)
            clean_roles.append(
                {
                    "index": index,
                    "role": clean_name,
                    "text": " ".join(cue["text"] for cue in cues),
                    "start_s": cues[0]["start_s"],
                    "end_s": cues[-1]["end_s"],
                    "lines": cues,
                }
            )
        clean_roles.sort(key=lambda item: (item["start_s"], item["index"]))
        for index, role in enumerate(clean_roles):
            role["index"] = index
        fps = int(payload.get("fps") or (probed or {}).get("fps") or 24)
        raw_mode = payload.get("recording_mode")
        if raw_mode in (None, ""):
            # Полная сцена (есть роль с несколькими репликами) записывается
            # по репликам; короткие демо остаются на общем таймлайне.
            recording_mode = "cue" if any(len(role["lines"]) > 1 for role in clean_roles) else "classic"
        elif raw_mode in ("cue", "classic"):
            recording_mode = raw_mode
        else:
            raise ValueError("recording_mode должен быть «cue» или «classic»")
        if recording_mode == "cue":
            asset_signature = _asset_signature(video_path)
            for role in clean_roles:
                timeline = build_reel_timeline(role["lines"], duration, fps)
                timeline["version"] = reel_version(clip_id, fps, timeline, asset_signature)
                role["timeline"] = timeline
        credit: dict[str, str] | None = None
        raw_credit = payload.get("credit")
        if isinstance(raw_credit, dict):
            cleaned_credit = {
                key: str(raw_credit.get(key)).strip()[:600]
                for key in ("title", "author", "license", "license_url", "source_url", "changes")
                if raw_credit.get(key)
            }
            if cleaned_credit:
                credit = cleaned_credit
        raw_categories = payload.get("categories", payload.get("tags"))
        if isinstance(raw_categories, str):
            raw_categories = [raw_categories]
        categories: list[str] = []
        if isinstance(raw_categories, list):
            for item in raw_categories:
                label = str(item).strip()[:40]
                if label and label not in categories:
                    categories.append(label)
                if len(categories) >= 8:
                    break
        if not categories:
            categories = ["Открытое кино", "Новинки"] if credit else []
        language = str(payload.get("language") or "ru").strip()[:16] or "ru"
        is_new = bool(payload.get("is_new")) if "is_new" in payload else bool(credit)
        improv_only = bool(payload.get("improv_only"))
        native_canvas = bool(payload.get("native_canvas"))
        thumbnail = ClipCatalog._thumbnail_path(video_path.parent, clip_id)
        return {
            "id": clip_id,
            "title": str(payload.get("title") or clip_id)[:80],
            "description": str(payload.get("description") or "")[:300],
            "duration_s": duration,
            "width": width,
            "height": height,
            "fps": fps,
            "recording_mode": recording_mode,
            "roles": clean_roles,
            "credit": credit,
            "categories": categories,
            "language": language,
            "is_new": is_new,
            "improv_only": improv_only,
            "native_canvas": native_canvas,
            "video_path": str(video_path),
            "video_url": f"/media/clips/{quote(video_path.name)}",
            "thumbnail_url": f"/media/clips/{quote(thumbnail.name)}" if thumbnail is not None else None,
        }

    def list_raw(self) -> list[dict[str, Any]]:
        self.refresh()
        with self._lock:
            merged = {**self._items, **self._custom_items}
            return [dict(merged[key]) for key in sorted(merged)]

    def get(self, clip_id: str | None) -> dict[str, Any] | None:
        if not clip_id:
            return None
        self.refresh()
        with self._lock:
            item = self._items.get(clip_id)
            if item is None:
                item = self._custom_items.get(clip_id)
            if item is None:
                item = self._runtime_items.get(clip_id)
            return dict(item) if item else None

    @staticmethod
    def public(item: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": item["id"],
            "title": item["title"],
            "description": item["description"],
            "duration_s": item["duration_s"],
            "width": item["width"],
            "height": item["height"],
            "fps": item["fps"],
            "recording_mode": item.get("recording_mode", "classic"),
            "video_url": item["video_url"],
            "thumbnail_url": item.get("thumbnail_url"),
            "categories": list(item.get("categories", [])),
            "language": item.get("language", "ru"),
            "is_new": bool(item.get("is_new")),
            "improv_only": bool(item.get("improv_only")),
            "native_canvas": bool(item.get("native_canvas")),
            "custom": bool(item.get("custom")),
            "roles": [
                {
                    **role,
                    "lines": [dict(line) for line in role.get("lines", [])],
                    **(
                        {
                            "timeline": {
                                **role["timeline"],
                                "lines": [dict(line) for line in role["timeline"].get("lines", [])],
                                "segments": [dict(segment) for segment in role["timeline"].get("segments", [])],
                            }
                        }
                        if role.get("timeline")
                        else {}
                    ),
                }
                for role in item["roles"]
            ],
            "credit": dict(item["credit"]) if item.get("credit") else None,
        }

    def list_public(self) -> list[dict[str, Any]]:
        raw = self.list_raw()
        return [self.public(item) for item in raw]

    def __len__(self) -> int:
        self.refresh()
        with self._lock:
            return len(self._items) + len(self._custom_items)
