from __future__ import annotations

import argparse
import os
import shutil
import socket
import sys
from pathlib import Path

from app.config import load_environment

ROOT = Path(__file__).resolve().parent
LOCAL_TOOLS = ROOT / ".tools" / "ffmpeg" / "bin"


def _local_ip() -> str | None:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("8.8.8.8", 80))
            return probe.getsockname()[0]
    except OSError:
        return None


def _detect_ffmpeg() -> None:
    if LOCAL_TOOLS.exists():
        os.environ["PATH"] = f"{LOCAL_TOOLS}{os.pathsep}{os.environ.get('PATH', '')}"
        for name in ("ffmpeg", "ffprobe"):
            executable = LOCAL_TOOLS / (f"{name}.exe" if os.name == "nt" else name)
            env_name = f"{name.upper()}_BIN"
            if executable.exists() and not os.environ.get(env_name):
                os.environ[env_name] = str(executable)


def main() -> int:
    # .env из корня проекта подхватывается до разбора флагов: PORT, DATA_DIR, PUBLIC_URL и т. д.
    load_environment(ROOT)
    parser = argparse.ArgumentParser(description="Запуск сервера «Дубляж Пати»")
    parser.add_argument("--host", default=os.getenv("HOST", "0.0.0.0"))
    parser.add_argument("--port", type=int, default=int(os.getenv("PORT", "8000")))
    parser.add_argument("--https", action="store_true", help="запустить по HTTPS с сертификатами из certs/")
    parser.add_argument("--certfile", default=os.getenv("SSL_CERTFILE", str(ROOT / "certs" / "server.crt")))
    parser.add_argument("--keyfile", default=os.getenv("SSL_KEYFILE", str(ROOT / "certs" / "server.key")))
    parser.add_argument("--data-dir", default=os.getenv("DATA_DIR"))
    parser.add_argument("--reload", action="store_true", help="автоперезапуск при разработке")
    args = parser.parse_args()

    _detect_ffmpeg()
    if args.data_dir:
        os.environ["DATA_DIR"] = str(Path(args.data_dir).resolve())
    if not shutil.which("ffmpeg") and not os.getenv("FFMPEG_BIN"):
        print(
            "Внимание: ffmpeg не найден. Установите его (scripts/setup_ffmpeg.py или apt install ffmpeg), "
            "иначе записи не будут собираться в микс.",
            file=sys.stderr,
        )

    ssl_certfile: str | None = None
    ssl_keyfile: str | None = None
    scheme = "http"
    if args.https:
        certfile, keyfile = Path(args.certfile), Path(args.keyfile)
        if not certfile.exists() or not keyfile.exists():
            print(
                "Сертификаты не найдены. Сначала выполните: python scripts/make_certs.py",
                file=sys.stderr,
            )
            return 1
        ssl_certfile, ssl_keyfile = str(certfile), str(keyfile)
        scheme = "https"

    import uvicorn

    print("=" * 64)
    print("  ДУБЛЯЖ ПАТИ — сервер запускается")
    public_url = os.getenv("PUBLIC_URL", "").strip().rstrip("/")
    if public_url:
        print(f"  Публичный адрес:    {public_url}")
    print(f"  На этом компьютере: {scheme}://localhost:{args.port}")
    local_ip = _local_ip()
    if local_ip:
        suffix = ""
        if scheme == "http":
            suffix = "  (для микрофона и PWA на телефоне нужен HTTPS)"
        print(f"  В локальной сети:   {scheme}://{local_ip}:{args.port}{suffix}")
    if scheme == "http":
        print("  Подсказка: python scripts/make_certs.py && python run.py --https")
    print("=" * 64)
    uvicorn.run(
        "app.main:app",
        host=args.host,
        port=args.port,
        reload=args.reload,
        ssl_certfile=ssl_certfile,
        ssl_keyfile=ssl_keyfile,
        log_level="info",
        proxy_headers=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
