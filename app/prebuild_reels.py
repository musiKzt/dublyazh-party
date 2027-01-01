"""Предварительная нарезка кусков реплик на этапе сборки Docker-образа.

Зачем: на бесплатном Render (0.1 CPU) нарезка 22 кусков ffmpeg «на лету» при первом
старте полной сцены занимает минуты. Если куски уже лежат в образе, entrypoint
копирует их в каталог данных, и старт студии мгновенный.

Запуск (в Dockerfile):  python -m app.prebuild_reels /app/reels
"""

from __future__ import annotations

import os
import sys
import time
from pathlib import Path

from .clips import ClipCatalog
from .config import Settings
from .mixer import probe_video
from .reels import ensure_cue_clips


def main() -> int:
    target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/app/reels")
    project_root = Path(__file__).resolve().parent.parent
    scratch = Path(os.environ.get("PREBUILD_SCRATCH", "/tmp/dublyazh-prebuild"))
    settings = Settings(
        base_dir=project_root,
        data_dir=scratch,
        clips_dir=project_root / "clips",
        static_dir=project_root / "app" / "static",
        db_path=scratch / "dublyazh.db",
        uploads_dir=scratch / "uploads",
        mixes_dir=scratch / "mixes",
        reels_dir=target,
        logs_dir=scratch / "logs",
    )
    catalog = ClipCatalog(settings.clips_dir, probe=lambda path: probe_video(path, settings.resolve_tool("ffprobe")))
    catalog.refresh()
    started = time.monotonic()
    total = 0
    for clip in catalog.list_raw():
        if clip.get("recording_mode") != "cue":
            continue
        result = ensure_cue_clips(settings, clip)
        total += len(result)
        print(f"prebuild reels: {clip['id']} — {len(result)} кусков", flush=True)
    print(f"prebuild reels: готово {total} кусков за {time.monotonic() - started:.1f} с -> {target}", flush=True)
    if total == 0:
        print("prebuild reels: предупреждение — ни одного клипа в режиме cue не найдено", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
