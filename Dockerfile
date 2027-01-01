# «Дубляж Пати» — образ приложения: Python 3.12 + ffmpeg/ffprobe + шрифты для субтитров.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    DATA_DIR=/data \
    CLIPS_DIR=/data/clips \
    PORT=8000

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core util-linux \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
COPY clips ./clips
COPY run.py ./
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Заранее нарезаем куски реплик для полных сцен (recording_mode == "cue").
# На бесплатном Render с 0.1 CPU нарезка «на лету» занимает минуты; готовые
# куски лежат в образе, entrypoint копирует их в каталог данных.
RUN python -m app.prebuild_reels /app/reels

# Непривилегированный пользователь, от которого работает сам сервер (uid 10001).
# Entrypoint запускается от root только чтобы подготовить права на /data,
# затем через setpriv понижает права до appuser.
RUN useradd --system --uid 10001 --user-group --home-dir /app --shell /usr/sbin/nologin appuser \
    && mkdir -p /data/uploads /data/mixes /data/reels /data/cinema-clips /data/custom-clips /data/logs /data/clips \
    && chown -R appuser:appuser /data /app \
    && chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.getenv('PORT', '8000') + '/healthz', timeout=3)"

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
