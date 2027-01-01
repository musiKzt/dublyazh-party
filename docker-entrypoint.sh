#!/bin/sh
# Подготовка постоянного тома /data и запуск сервера от непривилегированного пользователя (uid 10001).
# На площадках, где контейнер уже запущен непривилегированным пользователем (например,
# Hugging Face Spaces запускает контейнеры от uid 1000), каталог /data может быть недоступен
# для записи. В этом случае данные уходят во временный каталог TMPDIR/dublyazh-data
# (на бесплатных тарифах файловая система всё равно эфемерна, комнаты живут 2 часа).
set -eu

DATA_DIR="${DATA_DIR:-/data}"
PORT="${PORT:-8000}"

prepare_data() {
    mkdir -p "$1/uploads" "$1/mixes" "$1/reels" "$1/cinema-clips" "$1/custom-clips" "$1/logs" 2>/dev/null
}

if ! prepare_data "$DATA_DIR"; then
    fallback="${TMPDIR:-/tmp}/dublyazh-data"
    echo "entrypoint: каталог $DATA_DIR недоступен для записи, использую $fallback" >&2
    DATA_DIR="$fallback"
    prepare_data "$DATA_DIR"
    if [ -z "${CLIPS_DIR:-}" ] || [ "${CLIPS_DIR:-}" = "/data/clips" ]; then
        CLIPS_DIR="$DATA_DIR/clips"
    fi
fi
CLIPS_DIR="${CLIPS_DIR:-$DATA_DIR/clips}"
mkdir -p "$CLIPS_DIR"
export DATA_DIR CLIPS_DIR

# Встроенные клипы образа докладываются в том, только если их там ещё нет.
# Пользовательские файлы с теми же именами не перезаписываются.
if [ -d /app/clips ] && [ "$CLIPS_DIR" != "/app/clips" ]; then
    # -p сохраняет mtime: версия кусков реплик зависит от mtime исходного видео.
    cp -rpn /app/clips/. "$CLIPS_DIR/" 2>/dev/null || true
fi

# Готовые куски реплик, нарезанные при сборке образа, докладываются в каталог данных.
if [ -d /app/reels ]; then
    cp -rpn /app/reels/. "$DATA_DIR/reels/" 2>/dev/null || true
fi

if [ "$(id -u)" = "0" ]; then
    # Том может быть создан Docker как root — отдаём его appuser (uid/gid 10001),
    # затем сразу понижаем права для процесса Uvicorn.
    chown -R 10001:10001 "$DATA_DIR" 2>/dev/null || true
    exec setpriv --reuid=10001 --regid=10001 --clear-groups -- \
        uvicorn app.main:app \
        --host 0.0.0.0 \
        --port "$PORT" \
        --workers 1 \
        --proxy-headers \
        --forwarded-allow-ips='*' \
        --no-access-log
fi

exec uvicorn app.main:app \
    --host 0.0.0.0 \
    --port "$PORT" \
    --workers 1 \
    --proxy-headers \
    --forwarded-allow-ips='*' \
    --no-access-log
