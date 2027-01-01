from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote, urlsplit

from .clips import ClipCatalog

CINEMA_PATH = Path(__file__).with_name("cinema.json")
ALLOWED_PROVIDER_HOSTS = {"archive.org", "www.archive.org"}
ALLOWED_LICENSE_PREFIXES = (
    "https://creativecommons.org/publicdomain/",
    "https://creativecommons.org/licenses/publicdomain/",
    "https://creativecommons.org/licenses/by/",
    "https://creativecommons.org/licenses/by-sa/",
    "https://creativecommons.org/licenses/by-nc-sa/",
)


class CinemaCatalogError(ValueError):
    """Каталог онлайн-кинотеки повреждён или содержит недопустимую ссылку."""


def _text(payload: dict[str, Any], key: str, *, limit: int = 300) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise CinemaCatalogError(f"поле {key!r} должно быть непустой строкой")
    return value.strip()[:limit]


def _https_url(payload: dict[str, Any], key: str) -> str:
    value = _text(payload, key, limit=2000)
    parts = urlsplit(value)
    if parts.scheme != "https" or not parts.netloc:
        raise CinemaCatalogError(f"поле {key!r} должно быть абсолютным https-адресом")
    if parts.username or parts.password:
        raise CinemaCatalogError(f"поле {key!r} не должно содержать учётные данные")
    return value


def _archive_url(value: str, *, field: str) -> Any:
    parts = urlsplit(value)
    if parts.scheme != "https" or parts.hostname not in ALLOWED_PROVIDER_HOSTS:
        raise CinemaCatalogError(f"{field}: ссылка должна вести на archive.org")
    if parts.port is not None:
        raise CinemaCatalogError(f"{field}: недопустимый порт")
    return parts


def _positive_number(payload: dict[str, Any], key: str) -> float:
    value = payload.get(key)
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise CinemaCatalogError(f"поле {key!r} должно быть числом")
    number = float(value)
    if number < 0:
        raise CinemaCatalogError(f"поле {key!r} не может быть отрицательным")
    return number


def load_cinema(path: Path | None = None) -> dict[str, Any]:
    """Читает и строго проверяет статический каталог открытых фильмов.

    Видео в каталоге не хранятся: разрешены только прямые HTTPS-ссылки на
    archive.org. Это не даёт подменить каталог произвольным внешним плеером.
    """
    source = Path(path) if path is not None else CINEMA_PATH
    try:
        raw = json.loads(source.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError) as exc:
        raise CinemaCatalogError(f"не удалось прочитать каталог кинотеки: {exc}") from exc
    if not isinstance(raw, dict):
        raise CinemaCatalogError("каталог кинотеки должен быть JSON-объектом")

    provider = raw.get("provider")
    if not isinstance(provider, dict):
        raise CinemaCatalogError("в каталоге нет сведений о площадке")
    provider_payload = {
        "name": _text(provider, "name", limit=80),
        "url": _https_url(provider, "url"),
    }
    if _archive_url(provider_payload["url"], field="provider.url").hostname not in ALLOWED_PROVIDER_HOSTS:
        raise CinemaCatalogError("площадкой каталога может быть только Internet Archive")

    raw_categories = raw.get("categories")
    if not isinstance(raw_categories, list) or not 1 <= len(raw_categories) <= 20:
        raise CinemaCatalogError("нужно от 1 до 20 категорий кинотеки")
    categories: list[dict[str, Any]] = []
    category_labels: dict[str, str] = {}
    for index, category in enumerate(raw_categories, start=1):
        if not isinstance(category, dict):
            raise CinemaCatalogError(f"категория №{index} должна быть объектом")
        category_id = _text(category, "id", limit=40)
        if category_id in category_labels:
            raise CinemaCatalogError(f"категория {category_id!r} указана дважды")
        label = _text(category, "label", limit=80)
        category_labels[category_id] = label
        categories.append({"id": category_id, "label": label, "count": 0})

    raw_scenes = raw.get("scenes")
    if not isinstance(raw_scenes, list) or not raw_scenes:
        raise CinemaCatalogError("в каталоге кинотеки нет сцен")
    scenes: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    counts = {category["id"]: 0 for category in categories}
    for index, scene in enumerate(raw_scenes, start=1):
        if not isinstance(scene, dict):
            raise CinemaCatalogError(f"сцена №{index} должна быть объектом")
        scene_id = _text(scene, "id", limit=80)
        if scene_id in seen_ids:
            raise CinemaCatalogError(f"сцена {scene_id!r} указана дважды")
        seen_ids.add(scene_id)
        category_id = _text(scene, "category", limit=40)
        if category_id not in category_labels:
            raise CinemaCatalogError(f"сцена {scene_id!r} ссылается на неизвестную категорию")
        item_id = _text(scene, "item_id", limit=160)
        if not all(part and part not in {".", ".."} for part in item_id.split("/")):
            raise CinemaCatalogError(f"сцена {scene_id!r}: недопустимый item_id")
        video_url = _https_url(scene, "video_url")
        video_parts = _archive_url(video_url, field=f"{scene_id}.video_url")
        source_url = _https_url(scene, "source_url")
        source_parts = _archive_url(source_url, field=f"{scene_id}.source_url")
        poster_url = _https_url(scene, "poster_url")
        poster_parts = _archive_url(poster_url, field=f"{scene_id}.poster_url")
        path_prefix = "/download/" + quote(item_id, safe="") + "/"
        if not video_parts.path.startswith(path_prefix):
            raise CinemaCatalogError(f"сцена {scene_id!r}: video_url должен начинаться с /download/{item_id}/")
        if not unquote(video_parts.path[len(path_prefix):]).lower().endswith(".mp4"):
            raise CinemaCatalogError(f"сцена {scene_id!r}: video_url должен указывать на MP4-файл")
        if unquote(source_parts.path) != "/details/" + item_id:
            raise CinemaCatalogError(f"сцена {scene_id!r}: source_url не соответствует item_id")
        if unquote(poster_parts.path) != "/services/img/" + item_id:
            raise CinemaCatalogError(f"сцена {scene_id!r}: poster_url не соответствует item_id")
        license_label = _text(scene, "license", limit=80)
        license_url = _https_url(scene, "license_url")
        if not license_url.startswith(ALLOWED_LICENSE_PREFIXES):
            raise CinemaCatalogError(f"сцена {scene_id!r}: лицензия не входит в разрешённый список")
        start_s = _positive_number(scene, "start_s")
        end_s = _positive_number(scene, "end_s")
        if end_s <= start_s:
            raise CinemaCatalogError(f"сцена {scene_id!r}: конец фрагмента должен быть больше начала")
        start_s, end_s = round(start_s, 3), round(end_s, 3)
        year = scene.get("year")
        if isinstance(year, bool) or not isinstance(year, int) or not 1850 <= year <= 2100:
            raise CinemaCatalogError(f"сцена {scene_id!r}: некорректный год")
        language = _text(scene, "language", limit=16).lower()
        full_duration = scene.get("full_duration_s")
        if isinstance(full_duration, bool) or not isinstance(full_duration, (int, float)) or float(full_duration) <= 0:
            raise CinemaCatalogError(f"сцена {scene_id!r}: некорректная полная длительность")
        if end_s > float(full_duration) + 0.05:
            raise CinemaCatalogError(f"сцена {scene_id!r}: фрагмент выходит за пределы фильма")
        scene_payload: dict[str, Any] = {
            "id": scene_id,
            "category": category_id,
            "category_label": category_labels[category_id],
            "title": _text(scene, "title", limit=120),
            "original_title": _text(scene, "original_title", limit=160),
            "year": year,
            "country": _text(scene, "country", limit=80),
            "director": _text(scene, "director", limit=120),
            "language": language,
            "description": _text(scene, "description", limit=600),
            "start_s": start_s,
            "end_s": end_s,
            "duration_s": round(end_s - start_s, 3),
            "full_duration_s": round(float(full_duration), 2),
            "provider": _text(scene, "provider", limit=80),
            "item_id": item_id,
            "source_url": source_url,
            "video_url": video_url,
            "poster_url": poster_url,
            "license": license_label,
            "license_url": license_url,
        }
        raw_roles = scene.get("roles")
        if raw_roles is not None:
            if not isinstance(raw_roles, list) or not 2 <= len(raw_roles) <= 6:
                raise CinemaCatalogError(f"сцена {scene_id}: в сценарной сцене должно быть от 2 до 6 ролей")
            clean_roles: list[dict[str, Any]] = []
            duration = round(end_s - start_s, 3)
            for role_index, role in enumerate(raw_roles):
                if not isinstance(role, dict):
                    raise CinemaCatalogError(f"сцена {scene_id}: роль №{role_index + 1} должна быть объектом")
                role_name = role.get("role")
                if not isinstance(role_name, str) or not role_name.strip():
                    raise CinemaCatalogError(f"сцена {scene_id}: у роли №{role_index + 1} нет названия")
                try:
                    cues = ClipCatalog._normalize_cues(role, role_name.strip()[:60], duration)
                except ValueError as exc:
                    raise CinemaCatalogError(f"сцена {scene_id}: {exc}") from exc
                clean_roles.append(
                    {
                        "role": role_name.strip()[:60],
                        "lines": [
                            {"start_s": cue["start_s"], "end_s": cue["end_s"], "text": cue["text"]}
                            for cue in cues
                        ],
                    }
                )
            scene_payload["recording_mode"] = "cue"
            scene_payload["roles"] = clean_roles
            subtitle_file = scene.get("subtitle_file")
            if isinstance(subtitle_file, str) and subtitle_file.strip():
                scene_payload["subtitle_file"] = subtitle_file.strip()[:400]
            subtitle_url = scene.get("subtitle_url")
            if isinstance(subtitle_url, str) and subtitle_url.strip():
                subtitle_parts = _archive_url(subtitle_url.strip(), field=f"{scene_id}.subtitle_url")
                if subtitle_parts.scheme != "https" or subtitle_parts.hostname not in ALLOWED_PROVIDER_HOSTS:
                    raise CinemaCatalogError(f"сцена {scene_id}: subtitle_url должен вести на archive.org")
                scene_payload["subtitle_url"] = subtitle_url.strip()[:2000]
        else:
            raw_mode = scene.get("recording_mode")
            if raw_mode not in (None, "", "classic"):
                raise CinemaCatalogError(f"сцена {scene_id}: recording_mode без roles должен быть classic")
            scene_payload["recording_mode"] = "classic"
        scenes.append(scene_payload)
        counts[category_id] += 1
    for category in categories:
        category["count"] = counts[category["id"]]
        if category["count"] == 0:
            raise CinemaCatalogError(f"категория {category['id']!r} пуста")
    return {
        "version": int(raw.get("version") or 1),
        "provider": provider_payload,
        "categories": categories,
        "scenes": scenes,
        "total": len(scenes),
    }
