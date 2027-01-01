from __future__ import annotations

import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

try:  # python-dotenv есть в requirements.txt; без него работает и без .env
    from dotenv import load_dotenv as _load_dotenv
except ImportError:  # pragma: no cover - на случай запуска без зависимостей
    _load_dotenv = None

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def load_environment(base_dir: Path | None = None) -> None:
    """Подхватить .env из корня проекта. Реальные переменные окружения важнее файла."""
    if _load_dotenv is None:
        return
    root = Path(base_dir) if base_dir is not None else PROJECT_ROOT
    _load_dotenv(root / ".env", override=False)


def _env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None or raw == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on", "да"}


def origin_from_url(url: str) -> str:
    """Возвращает origin (схема://хост[:порт]) из адреса; пустая строка, если адрес некорректен."""
    try:
        parts = urlsplit(str(url).strip())
    except ValueError:
        return ""
    if parts.scheme not in {"http", "https"} or not parts.netloc:
        return ""
    return f"{parts.scheme}://{parts.netloc}"


def _normalize_public_url(raw: Any) -> str:
    value = str(raw or "").strip().rstrip("/")
    if not value:
        return ""
    parts = urlsplit(value)
    if parts.scheme not in {"http", "https"} or not parts.netloc:
        raise ValueError("PUBLIC_URL должен быть полным адресом вида https://ваш-домен")
    if parts.query or parts.fragment:
        raise ValueError("PUBLIC_URL не должен содержать параметры (?...) или якорь (#...)")
    return f"{parts.scheme}://{parts.netloc}{parts.path}".rstrip("/")


def _normalize_origins(raw: Any) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, str):
        chunks = raw.replace(";", ",").split(",")
    elif isinstance(raw, (list, tuple, set)):
        chunks = [str(item) for item in raw]
    else:
        chunks = [str(raw)]
    origins: list[str] = []
    for chunk in chunks:
        value = chunk.strip().rstrip("/")
        if not value:
            continue
        if value == "*":
            if "*" not in origins:
                origins.append("*")
            continue
        origin = origin_from_url(value)
        if not origin:
            raise ValueError(f"ALLOWED_ORIGINS: некорректный origin «{value}» (нужен вид https://домен)")
        if origin not in origins:
            origins.append(origin)
    return origins


@dataclass
class Settings:
    base_dir: Path
    data_dir: Path
    clips_dir: Path
    static_dir: Path
    db_path: Path
    uploads_dir: Path
    mixes_dir: Path
    reels_dir: Path
    logs_dir: Path
    room_ttl_seconds: int = 7200
    cleanup_interval_seconds: int = 60
    max_players: int = 8
    max_upload_bytes: int = 25 * 1024 * 1024
    max_name_length: int = 24
    playback_lead_ms: int = 3000
    vote_advance_delay_ms: int = 400
    mix_timeout_seconds: int = 180
    ffmpeg_bin: str | None = None
    ffprobe_bin: str | None = None
    auto_mix: bool = True
    public_url: str = ""
    allowed_origins: list[str] = field(default_factory=list)
    cinema_clips_dir: Path | None = None
    custom_clips_dir: Path | None = None
    max_video_upload_bytes: int = 100 * 1024 * 1024
    max_custom_video_seconds: int = 180

    def __post_init__(self) -> None:
        self.public_url = _normalize_public_url(self.public_url)
        self.allowed_origins = _normalize_origins(self.allowed_origins)
        if not self.allowed_origins and self.public_url:
            origin = origin_from_url(self.public_url)
            if origin:
                self.allowed_origins = [origin]
        if self.cinema_clips_dir is None:
            self.cinema_clips_dir = self.data_dir / "cinema-clips"
        if self.custom_clips_dir is None:
            self.custom_clips_dir = self.data_dir / "custom-clips"
        for field_name in ("data_dir", "clips_dir", "static_dir", "uploads_dir", "mixes_dir", "reels_dir", "cinema_clips_dir", "custom_clips_dir", "logs_dir"):
            path = Path(getattr(self, field_name))
            setattr(self, field_name, path if path.is_absolute() else self.base_dir / path)
        self.db_path = self.db_path if self.db_path.is_absolute() else self.base_dir / self.db_path
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self.mixes_dir.mkdir(parents=True, exist_ok=True)
        self.reels_dir.mkdir(parents=True, exist_ok=True)
        self.cinema_clips_dir.mkdir(parents=True, exist_ok=True)
        self.custom_clips_dir.mkdir(parents=True, exist_ok=True)
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)

    @property
    def max_upload_mb(self) -> int:
        return max(1, self.max_upload_bytes // (1024 * 1024))

    @property
    def max_video_upload_mb(self) -> int:
        return max(1, self.max_video_upload_bytes // (1024 * 1024))

    @classmethod
    def from_env(cls, **overrides: Any) -> "Settings":
        # .env читается один раз перед вычислением путей, чтобы BASE_DIR/DATA_DIR из файла тоже работали.
        env_base = os.getenv("BASE_DIR")
        load_environment(Path(env_base).resolve() if env_base else PROJECT_ROOT)
        project_root = PROJECT_ROOT
        base_dir = Path(overrides.pop("base_dir", os.getenv("BASE_DIR", str(project_root)))).resolve()
        data_dir = Path(overrides.pop("data_dir", os.getenv("DATA_DIR", str(base_dir / "data"))))
        data_root = data_dir if data_dir.is_absolute() else base_dir / data_dir
        raw_clips = overrides.pop("clips_dir", None)
        if raw_clips is not None:
            clips_dir = Path(raw_clips)
        elif os.getenv("CLIPS_DIR"):
            clips_dir = Path(os.getenv("CLIPS_DIR", ""))
        elif (data_root / "clips").exists():
            clips_dir = data_root / "clips"
        else:
            clips_dir = base_dir / "clips"
        static_dir = Path(overrides.pop("static_dir", os.getenv("STATIC_DIR", str(base_dir / "app" / "static"))))

        # Лимит загрузки: новый MAX_UPLOAD_MB (по умолчанию 25 МиБ); старый MAX_UPLOAD_BYTES поддержан.
        if os.getenv("MAX_UPLOAD_MB") not in (None, ""):
            max_upload_bytes = max(1, _env_int("MAX_UPLOAD_MB", 25)) * 1024 * 1024
        elif os.getenv("MAX_UPLOAD_BYTES") not in (None, ""):
            max_upload_bytes = max(1, _env_int("MAX_UPLOAD_BYTES", 25 * 1024 * 1024))
        else:
            max_upload_bytes = 25 * 1024 * 1024

        if os.getenv("MAX_VIDEO_UPLOAD_MB") not in (None, ""):
            max_video_upload_bytes = max(1, _env_int("MAX_VIDEO_UPLOAD_MB", 100)) * 1024 * 1024
        else:
            max_video_upload_bytes = 100 * 1024 * 1024

        max_players = _env_int("MAX_ROOM_PLAYERS", _env_int("MAX_PLAYERS", 8))
        public_url = overrides.pop("public_url", os.getenv("PUBLIC_URL", ""))
        raw_origins = overrides.pop("allowed_origins", os.getenv("ALLOWED_ORIGINS", ""))

        values: dict[str, Any] = {
            "base_dir": base_dir,
            "data_dir": data_dir,
            "clips_dir": clips_dir,
            "static_dir": static_dir,
            "db_path": data_root / "dublyazh.db",
            "uploads_dir": data_root / "uploads",
            "mixes_dir": data_root / "mixes",
            "reels_dir": data_root / "reels",
            "cinema_clips_dir": data_root / "cinema-clips",
            "custom_clips_dir": data_root / "custom-clips",
            "max_video_upload_bytes": max_video_upload_bytes,
            "max_custom_video_seconds": _env_int("MAX_CUSTOM_VIDEO_SECONDS", 180),
            "logs_dir": data_root / "logs",
            "room_ttl_seconds": _env_int("ROOM_TTL_SECONDS", 2 * 60 * 60),
            "cleanup_interval_seconds": _env_int("CLEANUP_INTERVAL_SECONDS", 60),
            "max_players": max_players,
            "max_upload_bytes": max_upload_bytes,
            "max_name_length": _env_int("MAX_NAME_LENGTH", 24),
            "playback_lead_ms": _env_int("PLAYBACK_LEAD_MS", 3000),
            "vote_advance_delay_ms": _env_int("VOTE_ADVANCE_DELAY_MS", 400),
            "mix_timeout_seconds": _env_int("MIX_TIMEOUT_SECONDS", 180),
            "ffmpeg_bin": os.getenv("FFMPEG_BIN") or None,
            "ffprobe_bin": os.getenv("FFPROBE_BIN") or None,
            "auto_mix": _env_bool("AUTO_MIX", True),
            "public_url": public_url,
            "allowed_origins": raw_origins,
        }
        values.update(overrides)
        return cls(**values)

    def resolve_tool(self, name: str) -> str | None:
        if name not in {"ffmpeg", "ffprobe"}:
            raise ValueError(f"Неизвестный инструмент: {name}")
        explicit = self.ffmpeg_bin if name == "ffmpeg" else self.ffprobe_bin
        executable = f"{name}.exe" if os.name == "nt" else name
        candidates = [
            explicit,
            shutil.which(name),
            str(self.base_dir / ".tools" / "ffmpeg" / "bin" / executable),
            str(self.base_dir / ".tools" / "ffmpeg" / "bin" / name),
        ]
        for candidate in candidates:
            if candidate and Path(candidate).exists():
                return str(candidate)
        return None
