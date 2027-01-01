from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.cors import CORSMiddleware

from . import __version__
from .cinema_dub import CinemaDubError, prepare_cinema_clip
from .cinema import load_cinema
from .clips import ClipCatalog
from .config import Settings
from .custom_clips import CustomClipError, create_custom_clip
from .db import Database
from .effects import EffectError, normalize_effect
from .mixer import MixError, probe_audio, probe_video, run_mix
from .realtime import Realtime
from .reels import ReelError, ensure_cue_clips
from .store import AUTH_REQUIRED, GameError, GameStore, now_ms

logger = logging.getLogger("dublyazh")

ALLOWED_UPLOADS: dict[str, str] = {
    "audio/webm": ".webm",
    "video/webm": ".webm",
    "audio/ogg": ".ogg",
    "application/ogg": ".ogg",
    "audio/mp4": ".m4a",
    "video/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
}
# Какие сигнатуры контейнера допустимы для заявленного MIME-типа записи.
ALLOWED_UPLOAD_CONTAINERS: dict[str, set[str]] = {
    "audio/webm": {"webm"},
    "video/webm": {"webm"},
    "audio/ogg": {"ogg"},
    "application/ogg": {"ogg"},
    "audio/mp4": {"mp4"},
    "video/mp4": {"mp4"},
    "audio/x-m4a": {"mp4"},
}
MAX_UPLOAD_CHUNK = 1024 * 1024
MAX_MULTIPART_OVERHEAD = 1024 * 1024

# Белые списки для публичной раздачи медиа: никаких JSON, временных .ass и скрытых файлов.
CLIP_MEDIA_RE = re.compile(r"^[^/\\\x00]+\.(?:mp4|jpe?g|png|webp)$", re.IGNORECASE)
MIX_MEDIA_RE = re.compile(r"^\d{4}/\d+\.mp4$")
REEL_MEDIA_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]*/\d+/\d+\.mp4$")


def _sniff_upload_container(path: Path) -> str | None:
    """Определяет контейнер записи по первым байтам, не доверяя Content-Type клиента."""
    try:
        with path.open("rb") as handle:
            head = handle.read(16)
    except OSError:
        return None
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return "webm"
    if head.startswith(b"OggS"):
        return "ogg"
    if len(head) >= 12 and head[4:8] == b"ftyp":
        return "mp4"
    return None


class TokenRedactingFilter(logging.Filter):
    """Убирает значения token/player/secret из строк логов (в т.ч. access-лога Uvicorn)."""

    _RE = re.compile(r"((?:token|player|password|secret)=)[^&\s\"']+", re.IGNORECASE)

    @classmethod
    def _redact(cls, value: Any) -> Any:
        if isinstance(value, str):
            return cls._RE.sub(r"\1***", value)
        return value

    def filter(self, record: logging.LogRecord) -> bool:
        if record.args:
            # Uvicorn'овский AccessFormatter распаковывает args как кортеж из 5 полей,
            # поэтому чистим значения, сохраняя структуру и форматную строку.
            if isinstance(record.args, dict):
                record.args = {key: self._redact(value) for key, value in record.args.items()}
            else:
                record.args = tuple(self._redact(value) for value in record.args)
        else:
            record.msg = self._redact(record.msg)
        return True


def _install_token_filter() -> None:
    for name in ("uvicorn.access", "uvicorn.error", "dublyazh"):
        target = logging.getLogger(name)
        if not any(isinstance(item, TokenRedactingFilter) for item in target.filters):
            target.addFilter(TokenRedactingFilter())


def _safe_media_path(root: Path, relative: str) -> Path | None:
    """Путь внутри root по относительному имени или None (выход за каталог запрещён)."""
    if not relative or "\x00" in relative:
        return None
    base = root.resolve()
    candidate = (base / relative).resolve()
    try:
        candidate.relative_to(base)
    except ValueError:
        return None
    if not candidate.is_file():
        return None
    return candidate


# --------------------------------------------------------------------- Pydantic-схемы
class CreateRoomBody(BaseModel):
    name: str
    clip_id: str | None = None


class JoinRoomBody(BaseModel):
    name: str


class SettingsBody(BaseModel):
    clip_id: str | None = None
    subtitles: bool | None = None
    improv: bool | None = None


class AssignmentItem(BaseModel):
    role_index: int
    player_id: str | None = None


class AssignBody(BaseModel):
    mode: str = "auto"
    assignments: list[AssignmentItem] = Field(default_factory=list)


class PlaybackStartBody(BaseModel):
    force: bool = False


class VoteBody(BaseModel):
    target_player_id: str


def _configure_file_logging(settings: Settings) -> None:
    settings.logs_dir.mkdir(parents=True, exist_ok=True)
    log_path = (settings.logs_dir / "server.log").resolve()
    log = logging.getLogger("dublyazh")
    log.setLevel(logging.INFO)
    for handler in log.handlers:
        if isinstance(handler, logging.FileHandler) and Path(handler.baseFilename).resolve() == log_path:
            return
    handler = logging.FileHandler(log_path, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    log.addHandler(handler)


def _client_auth(request: Request) -> tuple[str, str]:
    player_id = request.query_params.get("player")
    token = request.headers.get("x-player-token")
    if not player_id or not token:
        raise GameError(401, AUTH_REQUIRED, "auth_required")
    return player_id, token


def _is_secure_request(request: Request) -> bool:
    return request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    _configure_file_logging(settings)
    _install_token_filter()
    catalog = ClipCatalog(
        settings.clips_dir,
        probe=lambda path: probe_video(path, settings.resolve_tool("ffprobe")),
        runtime_dir=settings.cinema_clips_dir,
        custom_dir=settings.custom_clips_dir,
    )
    cinema = load_cinema()
    database = Database(settings.db_path)
    store = GameStore(database, settings, catalog)
    realtime = Realtime(store)
    runtime: dict[str, Any] = {"mix_tasks": {}, "vote_tasks": {}, "cleanup_task": None}

    # ------------------------------------------------------- фоновые задачи и события
    async def run_mix_task(code: str, round_no: int) -> None:
        try:
            job = await asyncio.to_thread(store.get_mix_job, code, round_no)
            result = await asyncio.to_thread(
                run_mix,
                settings,
                code,
                round_no,
                job["clip"],
                job["tracks"],
                job["burn_subtitles"],
            )
            if store.complete_mix(code, round_no):
                state = store.get_state(code)
                url = state["mix"]["url"]
                logger.info("Микс готов room=%s round=%s url=%s", code, round_no, url)
                await realtime.broadcast(
                    code,
                    "mix_ready",
                    round=round_no,
                    mix_url=url,
                    audio_streams=result["audio_streams"],
                    subtitles_burned=result["subtitles_burned"],
                )
        except asyncio.CancelledError:
            raise
        except MixError as exc:
            logger.error(
                "Сборка микса не удалась room=%s round=%s: %s | %s",
                code,
                round_no,
                exc.user_message,
                exc.technical,
            )
            message = exc.user_message
            if store.fail_mix(code, round_no, message):
                await realtime.broadcast(code, "mix_failed", round=round_no, error=message)
        except GameError as exc:
            logger.error("Сборка микса отменена room=%s round=%s: %s", code, round_no, exc.detail)
            if store.fail_mix(code, round_no, exc.detail):
                await realtime.broadcast(code, "mix_failed", round=round_no, error=exc.detail)
        except Exception:  # noqa: BLE001 - фоновая задача не должна ронять сервер
            logger.exception("Неожиданная ошибка сборки микса room=%s round=%s", code, round_no)
            message = "Не удалось собрать микс из-за внутренней ошибки. Хост может попробовать ещё раз."
            if store.fail_mix(code, round_no, message):
                await realtime.broadcast(code, "mix_failed", round=round_no, error=message)

    def schedule_mix(code: str, round_no: int) -> None:
        mix_tasks: dict[tuple[str, int], asyncio.Task[Any]] = runtime["mix_tasks"]
        key = (code, round_no)
        existing = mix_tasks.get(key)
        if existing is not None and not existing.done():
            return
        task = asyncio.create_task(run_mix_task(code, round_no), name=f"mix-{code}-{round_no}")
        mix_tasks[key] = task

        def _cleanup(done_task: asyncio.Task[Any], task_key: tuple[str, int] = key) -> None:
            if mix_tasks.get(task_key) is done_task:
                mix_tasks.pop(task_key, None)

        task.add_done_callback(_cleanup)

    async def open_voting_after(code: str, round_no: int, target_ms: int) -> None:
        delay = max(0.0, (target_ms - now_ms()) / 1000.0)
        try:
            if delay > 0:
                await asyncio.sleep(delay)
        except asyncio.CancelledError:
            return
        try:
            if store.open_voting(code, round_no):
                logger.info("Голосование открыто room=%s round=%s", code, round_no)
                await realtime.broadcast(code, "vote_open", round=round_no)
        except Exception:  # noqa: BLE001
            logger.exception("Не удалось открыть голосование room=%s round=%s", code, round_no)

    def schedule_voting(code: str, round_no: int, target_ms: int) -> None:
        vote_tasks: dict[str, asyncio.Task[Any]] = runtime["vote_tasks"]
        existing = vote_tasks.get(code)
        if existing is not None and not existing.done():
            existing.cancel()
        task = asyncio.create_task(open_voting_after(code, round_no, target_ms), name=f"voting-{code}-{round_no}")
        vote_tasks[code] = task

        def _cleanup(done_task: asyncio.Task[Any], room_code: str = code) -> None:
            if vote_tasks.get(room_code) is done_task:
                vote_tasks.pop(room_code, None)

        task.add_done_callback(_cleanup)

    def cancel_voting_timer(code: str) -> None:
        vote_tasks: dict[str, asyncio.Task[Any]] = runtime["vote_tasks"]
        task = vote_tasks.pop(code, None)
        if task is not None and not task.done():
            task.cancel()

    async def cleanup_loop() -> None:
        while True:
            try:
                await asyncio.sleep(max(1, settings.cleanup_interval_seconds))
                codes = await asyncio.to_thread(store.cleanup_expired)
                for expired_code in codes:
                    await realtime.close_room(expired_code, 4404, "Срок действия комнаты истёк.")
            except asyncio.CancelledError:
                return
            except Exception:  # noqa: BLE001
                logger.exception("Ошибка фоновой очистки комнат")

    async def startup_recovery() -> None:
        try:
            store.reset_interrupted()
            expired_codes = await asyncio.to_thread(store.cleanup_expired)
            for expired_code in expired_codes:
                await realtime.close_room(expired_code, 4404, "Срок действия комнаты истёк.")
            for room in store.playing_rooms():
                clip = catalog.get(room["clip_id"])
                round_no = int(room["current_round"])
                if clip is None:
                    if store.open_voting(room["code"], round_no):
                        logger.warning("Клип комнаты %s не найден; голосование открыто сразу.", room["code"])
                    continue
                target_ms = int(room["playback_start_ms"]) + round(float(clip["duration_s"]) * 1000) + settings.vote_advance_delay_ms
                schedule_voting(room["code"], round_no, target_ms)
        except Exception:  # noqa: BLE001
            logger.exception("Ошибка восстановления состояния при запуске")

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        await startup_recovery()
        cleanup_task = asyncio.create_task(cleanup_loop(), name="cleanup-expired-rooms")
        runtime["cleanup_task"] = cleanup_task
        application.state.cleanup_task = cleanup_task
        try:
            yield
        finally:
            cleanup_task.cancel()
            pending: list[asyncio.Task[Any]] = [cleanup_task]
            pending.extend(runtime["vote_tasks"].values())
            for task in list(pending):
                if not task.done():
                    task.cancel()
            pending.extend(runtime["mix_tasks"].values())
            for task in list(runtime["mix_tasks"].values()):
                if not task.done():
                    task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            await realtime.close_all(1001, "Сервер остановлен.")

    app = FastAPI(
        title="Дубляж Пати",
        description="MVP онлайн-игры для озвучки немых клипов компанией до 8 человек.",
        version=__version__,
        lifespan=lifespan,
        docs_url="/api/docs",
        redoc_url=None,
        openapi_url="/api/openapi.json",
    )
    app.state.settings = settings
    app.state.store = store
    app.state.catalog = catalog
    app.state.realtime = realtime
    app.state.runtime = runtime

    # CORS только для явно разрешённых origin (по умолчанию — origin из PUBLIC_URL).
    if settings.allowed_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(settings.allowed_origins),
            allow_credentials=False,
            allow_methods=["GET", "HEAD", "POST", "PATCH", "DELETE", "OPTIONS"],
            allow_headers=["Content-Type", "X-Player-Token"],
            expose_headers=["X-Server-Time"],
            max_age=600,
        )

    # --------------------------------------------------------------- обработчики ошибок
    @app.exception_handler(GameError)
    async def game_error_handler(request: Request, exc: GameError) -> JSONResponse:
        if exc.status_code >= 500:
            logger.error("Ошибка запроса %s %s: %s", request.method, request.url.path, exc.detail)
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": exc.detail, "code": exc.code},
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
        detail = "Проверьте введённые данные: заполните обязательные поля."
        for error in exc.errors():
            message = str(error.get("msg") or "")
            if message.startswith("Value error, "):
                detail = message[len("Value error, ") :]
                break
        return JSONResponse(status_code=422, content={"detail": detail, "code": "validation_error"})

    @app.exception_handler(StarletteHTTPException)
    async def http_error_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        detail: Any = exc.detail
        if exc.status_code == 404:
            detail = "Такой адрес не найден. Проверьте ссылку."
        elif exc.status_code == 405:
            detail = "Этот метод не поддерживается для данного адреса."
        return JSONResponse(
            status_code=exc.status_code,
            content={"detail": detail, "code": "http_error"},
            headers=getattr(exc, "headers", None),
        )

    @app.exception_handler(Exception)
    async def unhandled_error_handler(request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Необработанная ошибка %s %s", request.method, request.url.path)
        return JSONResponse(
            status_code=500,
            content={"detail": "Внутренняя ошибка сервера. Попробуйте ещё раз.", "code": "internal_error"},
        )

    @app.middleware("http")
    async def server_time_middleware(request: Request, call_next):
        response = await call_next(request)
        response.headers["X-Server-Time"] = str(now_ms())
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("Referrer-Policy", "same-origin")
        response.headers.setdefault("Permissions-Policy", "microphone=(self), camera=(), geolocation=()")
        if _is_secure_request(request):
            response.headers.setdefault("Strict-Transport-Security", "max-age=86400")
        return response

    def ok(state: dict[str, Any], **extra: Any) -> dict[str, Any]:
        return {"ok": True, "state": state, **extra}

    # ------------------------------------------------------------------ служебные API
    @app.get("/healthz", include_in_schema=False)
    async def healthz() -> JSONResponse:
        """Лёгкая проверка для Docker/Caddy: процесс жив и база отвечает."""
        try:
            await asyncio.to_thread(store.room_stats)
        except Exception:  # noqa: BLE001 - healthcheck должен вернуть 503, а не упасть
            logger.exception("healthz: база данных недоступна")
            return JSONResponse(
                status_code=503,
                content={"status": "error", "detail": "База данных недоступна."},
                headers={"Cache-Control": "no-store"},
            )
        return JSONResponse(
            {"status": "ok", "version": __version__, "server_time_ms": now_ms()},
            headers={"Cache-Control": "no-store"},
        )

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "version": __version__,
            "server_time_ms": now_ms(),
            "clips": len(catalog),
            "cinema_scenes": cinema["total"],
            "ffmpeg_available": settings.resolve_tool("ffmpeg") is not None,
            "ffprobe_available": settings.resolve_tool("ffprobe") is not None,
        }

    @app.get("/api/clips")
    async def list_clips() -> dict[str, Any]:
        return {"clips": catalog.list_public(), "server_time_ms": now_ms()}

    @app.post("/api/custom-clips", status_code=201)
    async def upload_custom_clip(
        request: Request,
        file: UploadFile = File(...),
        title: str = Form(default=""),
    ) -> dict[str, Any]:
        declared_length = request.headers.get("content-length")
        if declared_length:
            try:
                declared_bytes = int(declared_length)
            except ValueError:
                declared_bytes = 0
            if declared_bytes > settings.max_video_upload_bytes + MAX_MULTIPART_OVERHEAD:
                raise GameError(
                    413,
                    f"Видео слишком большое: максимум {settings.max_video_upload_mb} МБ.",
                    "video_too_large",
                )
        directory = settings.custom_clips_dir
        directory.mkdir(parents=True, exist_ok=True)
        temp_path = directory / f".upload-{uuid.uuid4().hex}.bin"
        size_bytes = 0
        try:
            try:
                with temp_path.open("wb") as output:
                    while True:
                        chunk = await file.read(MAX_UPLOAD_CHUNK)
                        if not chunk:
                            break
                        size_bytes += len(chunk)
                        if size_bytes > settings.max_video_upload_bytes:
                            raise GameError(
                                413,
                                f"Видео слишком большое: максимум {settings.max_video_upload_mb} МБ.",
                                "video_too_large",
                            )
                        output.write(chunk)
            finally:
                await file.close()
            if size_bytes == 0:
                raise GameError(400, "Файл пуст. Выбери видео и попробуй снова.", "empty_video")
            try:
                info = await asyncio.to_thread(create_custom_clip, settings, temp_path, title, file.filename or "")
            except CustomClipError as exc:
                logger.warning("Своё видео отклонено: %s | %s", exc.user_message, exc.technical)
                raise GameError(exc.status_code, exc.user_message, exc.code) from exc
            clip = await asyncio.to_thread(catalog.get, info["id"])
            if clip is None:
                raise GameError(500, "Видео обработано, но не появилось в каталоге. Обнови страницу.", "custom_clip_missing")
            return {
                "ok": True,
                "clip": catalog.public(clip),
                "trimmed": bool(info.get("trimmed")),
                "max_seconds": int(info.get("max_seconds") or settings.max_custom_video_seconds),
            }
        finally:
            if temp_path.exists():
                try:
                    temp_path.unlink()
                except OSError:
                    logger.warning("Не удалось удалить временный файл загрузки видео %s", temp_path)

    @app.get("/api/cinema")
    async def list_cinema() -> dict[str, Any]:
        """Онлайн-кинотека: фрагменты открытых фильмов, видео грузится с archive.org."""
        return cinema

    @app.post("/api/cinema/{scene_id}/dub")
    async def prepare_cinema_dubbing(scene_id: str) -> dict[str, Any]:
        """Готовит выбранный фрагмент кинотеки как сцену для свободного дубляжа."""
        if not any(scene.get("id") == scene_id for scene in cinema.get("scenes", [])):
            raise GameError(404, "Сцена из кинотеки не найдена. Обнови страницу.", "scene_not_found")
        try:
            prepared = await asyncio.to_thread(prepare_cinema_clip, settings, cinema, scene_id)
        except CinemaDubError as exc:
            logger.error("Не удалось подготовить сцену кинотеки %s: %s", scene_id, exc.technical)
            raise GameError(502, exc.user_message, "cinema_dub_failed") from exc
        return {"ok": True, **prepared}

    @app.get("/api/stats")
    async def catalog_stats() -> dict[str, Any]:
        stats = await asyncio.to_thread(store.room_stats)
        return {**stats, "clips": len(catalog), "cinema_scenes": cinema["total"], "server_time_ms": now_ms()}

    # -------------------------------------------------------------------- комнаты
    @app.post("/api/rooms", status_code=201)
    async def create_room(body: CreateRoomBody) -> dict[str, Any]:
        created = store.create_room(body.name, body.clip_id)
        state = await asyncio.to_thread(
            store.get_state,
            created["code"],
            viewer_id=created["player_id"],
            token=created["token"],
        )
        return {"ok": True, **created, "state": state}

    @app.post("/api/rooms/{code}/join")
    async def join_room(code: str, body: JoinRoomBody) -> dict[str, Any]:
        joined = store.join_room(code, body.name)
        state = await asyncio.to_thread(
            store.get_state,
            joined["code"],
            viewer_id=joined["player_id"],
            token=joined["token"],
        )
        await realtime.broadcast(
            code,
            "player_joined",
            player_id=joined["player_id"],
            name=joined["name"],
            state_after_join=True,
        )
        return {"ok": True, **joined, "state": state}

    @app.get("/api/rooms/{code}")
    async def get_room(code: str, request: Request, player: str | None = Query(default=None)) -> dict[str, Any]:
        token = request.headers.get("x-player-token")
        if player is not None or token is not None:
            return await asyncio.to_thread(store.get_state, code, viewer_id=player, token=token)
        return await asyncio.to_thread(store.get_state, code)

    @app.patch("/api/rooms/{code}/settings")
    async def update_settings(code: str, request: Request, body: SettingsBody) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        changes = {field: getattr(body, field) for field in body.model_fields_set}
        if "clip_id" in changes and changes["clip_id"] is None:
            raise GameError(400, "Выберите клип из библиотеки.", "bad_clip")
        state = await asyncio.to_thread(store.update_settings, code, player_id, token, changes)
        await realtime.broadcast(code, "room_state")
        return ok(state)

    @app.post("/api/rooms/{code}/assign")
    async def assign_roles(code: str, request: Request, body: AssignBody) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        assignments = [item.model_dump() for item in body.assignments]
        state = await asyncio.to_thread(store.assign_roles, code, player_id, token, body.mode, assignments)
        await realtime.broadcast(code, "roles_assigned", round=state["current_round"])
        return ok(state)

    @app.post("/api/rooms/{code}/start")
    async def start_recording(code: str, request: Request) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        clip = await asyncio.to_thread(store.recording_clip_for_start, code, player_id, token)
        if clip.get("recording_mode") == "cue":
            try:
                await asyncio.to_thread(ensure_cue_clips, settings, clip)
            except ReelError as exc:
                logger.error(
                    "Не удалось подготовить куски видео для реплик room=%s clip=%s: %s | %s",
                    code,
                    clip["id"],
                    exc.user_message,
                    exc.technical,
                )
                raise GameError(500, exc.user_message, "cue_prepare_failed") from exc
        state = await asyncio.to_thread(store.start_recording, code, player_id, token)
        await realtime.broadcast(code, "record_start", round=state["current_round"], started_at_ms=now_ms())
        return ok(state)

    @app.post("/api/rooms/{code}/upload")
    async def upload_recording(
        code: str,
        request: Request,
        role_id: str = Form(...),
        file: UploadFile = File(...),
        cue_index: int | None = Form(default=None),
        effect: str = Form(default="none"),
    ) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        try:
            effect_id = normalize_effect(effect)
        except EffectError as exc:
            raise GameError(400, "Неизвестный эффект голоса. Выбери один из предложенных.", "bad_effect") from exc
        mime_raw = (file.content_type or "").split(";")[0].strip().lower()
        extension = ALLOWED_UPLOADS.get(mime_raw)
        if extension is None:
            raise GameError(
                415,
                "Формат записи не поддерживается. Нужен webm/opus (или mp4/ogg), который создаёт браузер.",
                "unsupported_media",
            )
        declared_length = request.headers.get("content-length")
        if declared_length:
            try:
                declared_bytes = int(declared_length)
            except ValueError:
                declared_bytes = 0
            if declared_bytes > settings.max_upload_bytes + MAX_MULTIPART_OVERHEAD:
                raise GameError(
                    413,
                    f"Файл слишком большой: максимум {settings.max_upload_mb} МБ.",
                    "file_too_large",
                )
        upload_info = await asyncio.to_thread(store.prepare_upload, code, player_id, token, role_id, cue_index)
        round_no = int(upload_info["round_no"])
        mode = upload_info["mode"]
        stored_cue_index: int | None = upload_info["cue_index"]
        folder = settings.uploads_dir / code / str(round_no)
        folder.mkdir(parents=True, exist_ok=True)
        cue_suffix = f"-c{stored_cue_index}" if mode == "cue" and stored_cue_index is not None else ""
        temp_path = folder / f".{role_id}{cue_suffix}.{uuid.uuid4().hex}.upload{extension}"
        final_path = folder / f"{role_id}{cue_suffix}{extension}"
        relative_path = f"{code}/{round_no}/{final_path.name}"
        size_bytes = 0
        try:
            try:
                with temp_path.open("wb") as output:
                    while True:
                        chunk = await file.read(MAX_UPLOAD_CHUNK)
                        if not chunk:
                            break
                        size_bytes += len(chunk)
                        if size_bytes > settings.max_upload_bytes:
                            raise GameError(
                                413,
                                f"Файл слишком большой: максимум {settings.max_upload_mb} МБ.",
                                "file_too_large",
                            )
                        output.write(chunk)
            finally:
                await file.close()
            if size_bytes == 0:
                raise GameError(400, "Файл записи пуст. Попробуй записать реплику ещё раз.", "empty_upload")
            container = await asyncio.to_thread(_sniff_upload_container, temp_path)
            if container is None:
                logger.warning(
                    "Отклонена повреждённая запись room=%s role=%s player=%s size=%s: не удалось определить контейнер файла",
                    code,
                    role_id,
                    player_id,
                    size_bytes,
                )
                raise GameError(
                    400,
                    "Файл записи повреждён или это не медиаконтейнер. Попробуй записать реплику ещё раз.",
                    "broken_recording",
                )
            if container not in ALLOWED_UPLOAD_CONTAINERS.get(mime_raw, set()):
                logger.warning(
                    "Отклонена загрузка неверного типа room=%s role=%s player=%s mime=%s container=%s",
                    code,
                    role_id,
                    player_id,
                    mime_raw,
                    container,
                )
                raise GameError(
                    415,
                    "Содержимое файла не похоже на запись голоса (ожидается webm, ogg или mp4/m4a).",
                    "bad_file_type",
                )
            try:
                probe = await asyncio.to_thread(
                    probe_audio,
                    temp_path,
                    settings.resolve_tool("ffprobe"),
                    settings.resolve_tool("ffmpeg"),
                )
            except MixError as exc:
                logger.warning(
                    "Отклонена повреждённая запись room=%s role=%s player=%s size=%s: %s",
                    code,
                    role_id,
                    player_id,
                    size_bytes,
                    exc.technical,
                )
                raise GameError(400, exc.user_message, "broken_recording") from exc
            await asyncio.to_thread(os.replace, temp_path, final_path)
            if mode == "cue":
                assert stored_cue_index is not None
                saved = await asyncio.to_thread(
                    store.save_cue_recording,
                    code,
                    player_id,
                    token,
                    role_id,
                    stored_cue_index,
                    relative_path,
                    mime_raw,
                    probe["duration_s"],
                    size_bytes,
                    settings.auto_mix,
                    effect_id,
                )
            else:
                saved = await asyncio.to_thread(
                    store.save_recording,
                    code,
                    player_id,
                    token,
                    role_id,
                    relative_path,
                    mime_raw,
                    probe["duration_s"],
                    size_bytes,
                    settings.auto_mix,
                    effect_id,
                )
            old_file = saved["old_file_path"]
            if old_file and old_file != relative_path:
                try:
                    (settings.uploads_dir / old_file).unlink(missing_ok=True)
                except OSError:
                    logger.warning("Не удалось удалить старую запись %s", old_file)
            await realtime.broadcast(
                code,
                "upload_done",
                role_id=role_id,
                player_id=player_id,
                round=round_no,
                cue_index=stored_cue_index,
            )
            if saved["should_mix"] and settings.auto_mix:
                schedule_mix(code, round_no)
            return ok(saved["state"], role_id=role_id, uploaded=True, size_bytes=size_bytes)
        finally:
            if temp_path.exists():
                try:
                    temp_path.unlink()
                except OSError:
                    logger.warning("Не удалось удалить временный файл загрузки %s", temp_path)

    @app.post("/api/rooms/{code}/mix", status_code=202)
    async def build_mix(code: str, request: Request) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        outcome = await asyncio.to_thread(store.retry_mix, code, player_id, token)
        if outcome["should_mix"]:
            await realtime.broadcast(code, "room_state")
            schedule_mix(code, outcome["state"]["current_round"])
        return ok(outcome["state"], already_mixing=outcome["already_mixing"])

    @app.post("/api/rooms/{code}/ready")
    async def mark_ready(code: str, request: Request) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        state = await asyncio.to_thread(store.mark_ready, code, player_id, token)
        await realtime.broadcast(code, "player_ready", player_id=player_id, round=state["current_round"])
        return ok(state)

    @app.post("/api/rooms/{code}/playback/start")
    async def start_playback(code: str, request: Request, body: PlaybackStartBody | None = None) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        force = bool(body.force) if body is not None else False
        outcome = await asyncio.to_thread(store.start_playback, code, player_id, token, force)
        state = outcome["state"]
        round_no = state["current_round"]
        start_at_ms = outcome["start_at_ms"]
        clip = catalog.get(state["clip_id"])
        duration_ms = round(float(clip["duration_s"]) * 1000) if clip else 0
        cancel_voting_timer(code)
        schedule_voting(code, round_no, start_at_ms + duration_ms + settings.vote_advance_delay_ms)
        await realtime.broadcast(
            code,
            "playback_start",
            round=round_no,
            start_at_ms=start_at_ms,
            playback_start_ms=start_at_ms,
            duration_s=float(clip["duration_s"]) if clip else 0.0,
        )
        return ok(state, start_at_ms=start_at_ms)

    @app.post("/api/rooms/{code}/voting/open")
    async def open_voting(code: str, request: Request) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        state, transitioned = await asyncio.to_thread(store.open_voting_now, code, player_id, token)
        if transitioned:
            cancel_voting_timer(code)
            await realtime.broadcast(code, "vote_open", round=state["current_round"])
        return ok(state)

    @app.post("/api/rooms/{code}/vote")
    async def vote(code: str, request: Request, body: VoteBody) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        outcome = await asyncio.to_thread(store.vote, code, player_id, token, body.target_player_id)
        if outcome["finalized"]:
            await realtime.broadcast(
                code,
                "vote_result",
                round=outcome["state"]["current_round"],
                results=outcome["results"],
            )
        else:
            await realtime.broadcast(
                code,
                "vote_cast",
                round=outcome["state"]["current_round"],
                voter_id=player_id,
                voted_count=outcome["state"]["voting"]["voted_count"],
                players_count=outcome["state"]["voting"]["players_count"],
            )
        return ok(outcome["state"], finalized=outcome["finalized"])

    @app.post("/api/rooms/{code}/voting/finish")
    async def finish_voting(code: str, request: Request) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        outcome = await asyncio.to_thread(store.finish_voting, code, player_id, token)
        await realtime.broadcast(
            code,
            "vote_result",
            round=outcome["state"]["current_round"],
            results=outcome["results"],
        )
        return ok(outcome["state"], results=outcome["results"])

    @app.post("/api/rooms/{code}/next-round")
    async def next_round(code: str, request: Request) -> dict[str, Any]:
        player_id, token = _client_auth(request)
        state = await asyncio.to_thread(store.next_round, code, player_id, token)
        cancel_voting_timer(code)
        await realtime.broadcast(code, "room_state", round=state["current_round"])
        return ok(state)

    @app.get("/api/rooms/{code}/result")
    async def get_result(code: str, request: Request, player: str | None = Query(default=None)) -> dict[str, Any]:
        token = request.headers.get("x-player-token")
        viewer_id: str | None = None
        if player is not None or token is not None:
            viewer_id = player
        return await asyncio.to_thread(store.result_summary, code, viewer_id, token)

    # ------------------------------------------------------------------- WebSocket
    @app.websocket("/ws/{code}")
    async def websocket_endpoint(
        websocket: WebSocket,
        code: str,
        player: str | None = Query(default=None),
        token: str | None = Query(default=None),
    ) -> None:
        try:
            await asyncio.to_thread(store.authenticate, code, player, token)
        except GameError as exc:
            await websocket.accept()
            close_code = 4404 if exc.status_code == 404 else 4401
            reason = "Комната не найдена или истекла." if close_code == 4404 else "Сессия недействительна."
            await websocket.close(code=close_code, reason=reason)
            return
        await websocket.accept()
        assert player is not None
        client = await realtime.add(code, player, websocket)
        try:
            await realtime.send_state_to(code, client, "room_state")
            while True:
                raw = await websocket.receive_text()
                try:
                    message = json.loads(raw)
                except (ValueError, TypeError):
                    continue
                if isinstance(message, dict) and message.get("type") == "ping":
                    await realtime.send_pong(client, message.get("client_time_ms"))
        except WebSocketDisconnect:
            pass
        except Exception:  # noqa: BLE001 - клиент мог отвалиться без корректного закрытия
            logger.debug("WebSocket комнаты %s закрылся нештатно", code)
        finally:
            await realtime.remove(code, client)

    # ------------------------------------------------------------- статика и PWA
    static_dir = settings.static_dir
    if static_dir.exists():
        app.mount("/static", StaticFiles(directory=str(static_dir)), name="static")
        icons_dir = static_dir / "icons"
        if icons_dir.exists():
            app.mount("/icons", StaticFiles(directory=str(icons_dir)), name="icons")

        @app.get("/", include_in_schema=False)
        async def index_page() -> FileResponse:
            return FileResponse(
                static_dir / "index.html",
                media_type="text/html; charset=utf-8",
                headers={"Cache-Control": "no-cache"},
            )

        @app.get("/sw.js", include_in_schema=False)
        async def service_worker() -> FileResponse:
            return FileResponse(
                static_dir / "sw.js",
                media_type="application/javascript; charset=utf-8",
                headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"},
            )

        @app.get("/manifest.webmanifest", include_in_schema=False)
        async def web_manifest() -> FileResponse:
            return FileResponse(
                static_dir / "manifest.webmanifest",
                media_type="application/manifest+json; charset=utf-8",
                headers={"Cache-Control": "no-cache"},
            )

        @app.get("/favicon.ico", include_in_schema=False)
        async def favicon() -> FileResponse:
            icon = static_dir / "icons" / "favicon-32.png"
            return FileResponse(icon, media_type="image/png", headers={"Cache-Control": "public, max-age=3600"})

    # ---------------------------------------------------- медиа с белыми списками
    # Каталоги данных не монтируются целиком: отдаём только видео/превью по строгому шаблону.
    # FileResponse (Starlette) поддерживает Range-запросы для <video>.
    @app.get("/media/clips/{filename:path}", include_in_schema=False)
    async def media_clip(filename: str) -> FileResponse:
        if not CLIP_MEDIA_RE.fullmatch(filename):
            raise StarletteHTTPException(status_code=404)
        path = _safe_media_path(settings.clips_dir, filename)
        if path is None:
            raise StarletteHTTPException(status_code=404)
        return FileResponse(path)

    @app.get("/media/cinema-clips/{filename:path}", include_in_schema=False)
    async def media_cinema_clip(filename: str) -> FileResponse:
        if not CLIP_MEDIA_RE.fullmatch(filename):
            raise StarletteHTTPException(status_code=404)
        path = _safe_media_path(settings.cinema_clips_dir, filename)
        if path is None:
            raise StarletteHTTPException(status_code=404)
        return FileResponse(path)

    @app.get("/media/custom-clips/{filename:path}", include_in_schema=False)
    async def media_custom_clip(filename: str) -> FileResponse:
        if not CLIP_MEDIA_RE.fullmatch(filename):
            raise StarletteHTTPException(status_code=404)
        path = _safe_media_path(settings.custom_clips_dir, filename)
        if path is None:
            raise StarletteHTTPException(status_code=404)
        return FileResponse(path)

    @app.get("/media/mixes/{relative_path:path}", include_in_schema=False)
    async def media_mix(relative_path: str) -> FileResponse:
        if not MIX_MEDIA_RE.fullmatch(relative_path):
            raise StarletteHTTPException(status_code=404)
        path = _safe_media_path(settings.mixes_dir, relative_path)
        if path is None:
            raise StarletteHTTPException(status_code=404)
        return FileResponse(path, media_type="video/mp4")

    @app.get("/media/reels/{relative_path:path}", include_in_schema=False)
    async def media_reel(relative_path: str) -> FileResponse:
        if not REEL_MEDIA_RE.fullmatch(relative_path):
            raise StarletteHTTPException(status_code=404)
        path = _safe_media_path(settings.reels_dir, relative_path)
        if path is None:
            raise StarletteHTTPException(status_code=404)
        return FileResponse(path, media_type="video/mp4")

    return app


app = create_app()
