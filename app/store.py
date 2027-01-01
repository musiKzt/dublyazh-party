from __future__ import annotations

import hmac
import json
import logging
import secrets
import shutil
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any, Callable
from urllib.parse import quote

from .clips import ClipCatalog
from .config import Settings
from .db import Database
from .effects import normalize_effect

logger = logging.getLogger("dublyazh.store")

ROOM_NOT_FOUND = "Комната не найдена или срок её действия истёк."
AUTH_REQUIRED = "Нужна авторизация игрока. Обнови страницу и войди в комнату заново."
AUTH_INVALID = "Сессия игрока недействительна. Войди в комнату заново."
HOST_ONLY = "Это действие доступно только хосту комнаты."
INTERRUPTED_MIX_ERROR = "Сервер перезапускался во время сборки микса. Хост может собрать микс заново."


def now_ms() -> int:
    return int(time.time() * 1000)


def cues_from_role_row(role: Any) -> list[dict[str, Any]]:
    """Возвращает реплики роли из lines_json; для старых записей — одну реплику из полей."""
    raw = None
    try:
        if hasattr(role, "keys") and "lines_json" in role.keys():
            raw = role["lines_json"]
    except (KeyError, IndexError, TypeError):
        raw = None
    if raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list) and parsed:
                cues: list[dict[str, Any]] = []
                for index, item in enumerate(parsed):
                    if not isinstance(item, dict):
                        raise ValueError("реплика не объект")
                    cues.append(
                        {
                            "index": index,
                            "start_s": float(item["start_s"]),
                            "end_s": float(item["end_s"]),
                            "text": str(item["text"]),
                        }
                    )
                if cues:
                    return cues
        except (ValueError, TypeError, KeyError):
            logger.warning("Повреждён lines_json у роли %s — использую одиночную реплику", role["id"] if "id" in role.keys() else "?")
    return [
        {
            "index": 0,
            "start_s": float(role["start_s"]),
            "end_s": float(role["end_s"]),
            "text": str(role["line_text"]),
        }
    ]


class GameError(Exception):
    def __init__(self, status_code: int, detail: str, code: str = "game_error"):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail
        self.code = code


class GameStore:
    def __init__(
        self,
        db: Database,
        settings: Settings,
        catalog: ClipCatalog,
        clock: Callable[[], int] = now_ms,
    ):
        self.db = db
        self.settings = settings
        self.catalog = catalog
        self.clock = clock

    # ------------------------------------------------------------------ утилиты
    def _now(self) -> int:
        return int(self.clock())

    def _normalize_name(self, raw: Any) -> str:
        if not isinstance(raw, str):
            raise GameError(400, "Имя должно быть текстом.", "bad_name")
        name = " ".join(raw.split())
        if not name or len(name) > self.settings.max_name_length:
            raise GameError(400, f"Имя должно быть от 1 до {self.settings.max_name_length} символов.", "bad_name")
        if any(ord(char) < 32 for char in name):
            raise GameError(400, "В имени есть недопустимые символы.", "bad_name")
        return name

    def _require_room(self, conn: sqlite3.Connection, code: str) -> sqlite3.Row:
        row = conn.execute("SELECT * FROM rooms WHERE code = ?", (code,)).fetchone()
        if row is None or int(row["expires_at_ms"]) <= self._now():
            raise GameError(404, ROOM_NOT_FOUND, "room_not_found")
        return row

    def _auth(self, conn: sqlite3.Connection, code: str, player_id: str | None, token: str | None) -> tuple[sqlite3.Row, sqlite3.Row]:
        room = self._require_room(conn, code)
        if not player_id or not token:
            raise GameError(401, AUTH_REQUIRED, "auth_required")
        player = conn.execute(
            "SELECT * FROM players WHERE id = ? AND room_code = ?",
            (player_id, code),
        ).fetchone()
        if player is None or not hmac.compare_digest(str(player["token"]), str(token)):
            raise GameError(401, AUTH_INVALID, "auth_invalid")
        return room, player

    def _require_host(self, player: sqlite3.Row) -> None:
        if not player["is_host"]:
            raise GameError(403, HOST_ONLY, "host_only")

    def _players(self, conn: sqlite3.Connection, code: str) -> list[sqlite3.Row]:
        return list(
            conn.execute(
                "SELECT * FROM players WHERE room_code = ? ORDER BY joined_at_ms ASC, id ASC",
                (code,),
            ).fetchall()
        )

    # ------------------------------------------------------------- вход и комнаты
    def create_room(self, raw_name: Any, clip_id: Any = None) -> dict[str, Any]:
        name = self._normalize_name(raw_name)
        now = self._now()
        player_id = uuid.uuid4().hex
        token = secrets.token_urlsafe(32)
        selected_clip_id: str | None = None
        selected_clip: dict[str, Any] | None = None
        if clip_id not in (None, ""):
            selected_clip = self.catalog.get(str(clip_id))
            if selected_clip is None:
                raise GameError(400, "Выбранная сцена не найдена в библиотеке. Выбери другую.", "bad_clip")
            selected_clip_id = selected_clip["id"]
        improv_default = 1 if selected_clip and selected_clip.get("improv_only") else 0
        with self.db.transaction() as conn:
            code: str | None = None
            for _ in range(60):
                candidate = f"{secrets.randbelow(9000) + 1000}"
                try:
                    conn.execute(
                        """
                        INSERT INTO rooms (code, host_player_id, state, clip_id, improv, created_at_ms, expires_at_ms)
                        VALUES (?, ?, 'lobby', ?, ?, ?, ?)
                        """,
                        (candidate, player_id, selected_clip_id, improv_default, now, now + self.settings.room_ttl_seconds * 1000),
                    )
                    code = candidate
                    break
                except sqlite3.IntegrityError:
                    continue
            if code is None:
                raise GameError(503, "Не удалось создать комнату. Попробуйте ещё раз.", "code_exhausted")
            conn.execute(
                """
                INSERT INTO players (id, room_code, name, token, is_host, ready, joined_at_ms)
                VALUES (?, ?, ?, ?, 1, 0, ?)
                """,
                (player_id, code, name, token, now),
            )
        logger.info("Создана комната %s, хост %s", code, name)
        return {"code": code, "player_id": player_id, "token": token, "name": name}

    def room_stats(self, now: int | None = None) -> dict[str, int]:
        """Короткая статистика для главной: сколько живых комнат и сколько сейчас в игре."""
        moment = self._now() if now is None else int(now)
        rows = self.db.fetch_all(
            "SELECT state, COUNT(*) AS total FROM rooms WHERE expires_at_ms > ? GROUP BY state",
            (moment,),
        )
        by_state = {row["state"]: int(row["total"] or 0) for row in rows}
        return {
            "active_rooms": sum(by_state.values()),
            "recording_rooms": sum(by_state.get(state, 0) for state in ("recording", "mixing", "playback", "playing", "voting")),
        }

    def join_room(self, code: str, raw_name: Any) -> dict[str, Any]:
        name = self._normalize_name(raw_name)
        now = self._now()
        player_id = uuid.uuid4().hex
        token = secrets.token_urlsafe(32)
        with self.db.transaction() as conn:
            room = self._require_room(conn, code)
            if room["state"] != "lobby":
                raise GameError(
                    409,
                    "Игра уже началась. Попросите хоста создать новую комнату или подождите следующего раунда.",
                    "game_started",
                )
            players = self._players(conn, code)
            if len(players) >= self.settings.max_players:
                raise GameError(409, f"В комнате уже максимум {self.settings.max_players} игроков.", "room_full")
            duplicate = next((player for player in players if str(player["name"]).casefold() == name.casefold()), None)
            if duplicate is not None:
                raise GameError(409, "Это имя уже занято в комнате. Выбери другое.", "name_taken")
            conn.execute(
                """
                INSERT INTO players (id, room_code, name, token, is_host, ready, joined_at_ms)
                VALUES (?, ?, ?, ?, 0, 0, ?)
                """,
                (player_id, code, name, token, now),
            )
        logger.info("Игрок %s вошёл в комнату %s", name, code)
        return {"code": code, "player_id": player_id, "token": token, "name": name}

    def authenticate(self, code: str, player_id: str | None, token: str | None) -> dict[str, Any]:
        with self.db.transaction(immediate=False) as conn:
            _, player = self._auth(conn, code, player_id, token)
            return {"id": player["id"], "name": player["name"], "is_host": bool(player["is_host"]), "room_code": code}

    def get_state(
        self,
        code: str,
        viewer_id: str | None = None,
        token: str | None = None,
    ) -> dict[str, Any]:
        with self.db.transaction(immediate=False) as conn:
            room = self._require_room(conn, code)
            viewer: sqlite3.Row | None = None
            if viewer_id is not None or token is not None:
                _, viewer = self._auth(conn, code, viewer_id, token)
            return self._build_state(conn, room, viewer)

    def get_state_for_player(self, code: str, player_id: str) -> dict[str, Any]:
        """Состояние для уже аутентифицированного получателя WebSocket-события."""
        with self.db.transaction(immediate=False) as conn:
            room = self._require_room(conn, code)
            viewer = conn.execute(
                "SELECT * FROM players WHERE id = ? AND room_code = ?",
                (player_id, code),
            ).fetchone()
            if viewer is None:
                raise GameError(401, AUTH_INVALID, "auth_invalid")
            return self._build_state(conn, room, viewer)

    def _recording_progress(
        self,
        conn: sqlite3.Connection,
        code: str,
        round_no: int,
        role_rows: list[sqlite3.Row],
        mode: str,
    ) -> dict[str, Any]:
        """Сколько ролей и реплик уже записано. В cue-режиме роль готова, когда записаны все её реплики."""
        if mode == "cue":
            cue_rows = list(
                conn.execute(
                    "SELECT role_id, cue_index, duration_s FROM cue_recordings WHERE room_code = ? AND round = ?",
                    (code, round_no),
                ).fetchall()
            )
            takes_by_role: dict[str, dict[int, sqlite3.Row]] = {}
            for row in cue_rows:
                takes_by_role.setdefault(row["role_id"], {})[int(row["cue_index"])] = row
            role_recorded: dict[str, bool] = {}
            role_durations: dict[str, float] = {}
            cues_total = 0
            cues_recorded = 0
            for role in role_rows:
                total = len(cues_from_role_row(role))
                takes = takes_by_role.get(role["id"], {})
                done = sum(1 for index in range(total) if index in takes)
                cues_total += total
                cues_recorded += done
                role_recorded[role["id"]] = bool(total) and done == total
                role_durations[role["id"]] = round(
                    sum(float(takes[index]["duration_s"]) for index in range(total) if index in takes), 3
                )
            roles_recorded = sum(1 for value in role_recorded.values() if value)
            return {
                "mode": "cue",
                "roles_total": len(role_rows),
                "roles_recorded": roles_recorded,
                "cues_total": cues_total,
                "cues_recorded": cues_recorded,
                "role_recorded": role_recorded,
                "role_durations": role_durations,
            }
        recording_rows = list(
            conn.execute(
                "SELECT role_id, duration_s FROM recordings WHERE room_code = ? AND round = ?",
                (code, round_no),
            ).fetchall()
        )
        durations = {row["role_id"]: float(row["duration_s"]) for row in recording_rows}
        role_recorded = {role["id"]: role["id"] in durations for role in role_rows}
        roles_recorded = sum(1 for value in role_recorded.values() if value)
        return {
            "mode": "classic",
            "roles_total": len(role_rows),
            "roles_recorded": roles_recorded,
            "cues_total": len(role_rows),
            "cues_recorded": roles_recorded,
            "role_recorded": role_recorded,
            "role_durations": durations,
        }

    def _build_state(
        self,
        conn: sqlite3.Connection,
        room: sqlite3.Row,
        viewer: sqlite3.Row | None,
    ) -> dict[str, Any]:
        code = room["code"]
        state = room["state"]
        round_no = int(room["current_round"])
        viewer_id = viewer["id"] if viewer is not None else None
        player_rows = self._players(conn, code)
        players_by_id = {row["id"]: row for row in player_rows}
        role_rows = list(
            conn.execute(
                "SELECT * FROM roles WHERE room_code = ? AND round = ? ORDER BY idx ASC",
                (code, round_no),
            ).fetchall()
        )
        recording_rows = list(
            conn.execute(
                "SELECT * FROM recordings WHERE room_code = ? AND round = ?",
                (code, round_no),
            ).fetchall()
        )
        recordings_by_role = {row["role_id"]: row for row in recording_rows}
        vote_rows = list(
            conn.execute(
                "SELECT voter_id, target_id FROM votes WHERE room_code = ? AND round = ?",
                (code, round_no),
            ).fetchall()
        )

        # Клип и тексты ролей. В импровизации реплики не отдаются даже в лобби.
        clip_raw = self.catalog.get(room["clip_id"])
        clip_public: dict[str, Any] | None = None
        if clip_raw is not None:
            clip_public = self.catalog.public(clip_raw)
            own_indices = {
                int(role["idx"])
                for role in role_rows
                if viewer_id is not None and role["player_id"] == viewer_id
            }
            for clip_role in clip_public["roles"]:
                hide_clip_text = bool(room["improv"]) or (state != "lobby" and int(clip_role["index"]) not in own_indices)
                clip_role["text_hidden"] = bool(hide_clip_text)
                if hide_clip_text:
                    clip_role["text"] = None
                for cue in clip_role.get("lines", []):
                    if hide_clip_text:
                        cue["text"] = None
                    cue["text_hidden"] = bool(hide_clip_text)

        mode = clip_raw.get("recording_mode", "classic") if clip_raw is not None else "classic"
        clip_roles_by_index = (
            {int(clip_role["index"]): clip_role for clip_role in clip_public["roles"]}
            if clip_public is not None
            else {}
        )
        cue_rows: list[sqlite3.Row] = []
        cue_by_role: dict[str, dict[int, sqlite3.Row]] = {}
        if mode == "cue":
            cue_rows = list(
                conn.execute(
                    "SELECT role_id, cue_index, player_id, duration_s, file_path, effect FROM cue_recordings WHERE room_code = ? AND round = ?",
                    (code, round_no),
                ).fetchall()
            )
            for cue_row in cue_rows:
                cue_by_role.setdefault(cue_row["role_id"], {})[int(cue_row["cue_index"])] = cue_row
        progress = self._recording_progress(conn, code, round_no, role_rows, mode)

        roles_out: list[dict[str, Any]] = []
        for role in role_rows:
            recording = recordings_by_role.get(role["id"])
            is_mine = viewer_id is not None and role["player_id"] == viewer_id
            hide_text = bool(room["improv"]) or (state != "lobby" and not is_mine)
            owner = players_by_id.get(role["player_id"]) if role["player_id"] else None
            cues = cues_from_role_row(role)
            clip_role = clip_roles_by_index.get(int(role["idx"]))
            timeline = clip_role.get("timeline") if clip_role is not None else None
            timeline_segments = timeline.get("segments", []) if timeline else []
            takes_for_role = cue_by_role.get(role["id"], {}) if mode == "cue" else {}
            role_lines_out: list[dict[str, Any]] = []
            for cue in cues:
                cue_index = int(cue["index"])
                line_out: dict[str, Any] = {
                    "index": cue_index,
                    "start_s": cue["start_s"],
                    "end_s": cue["end_s"],
                    "text": None if hide_text else cue["text"],
                    "text_hidden": bool(hide_text),
                }
                if mode == "cue":
                    take = takes_for_role.get(cue_index)
                    segment = timeline_segments[cue_index] if cue_index < len(timeline_segments) else None
                    line_out.update(
                        {
                            "clip_url": (
                                f"/media/reels/{quote(clip_public['id'])}/{int(role['idx'])}/{cue_index}.mp4"
                                f"?v={timeline.get('version', '')}-{cue_index}"
                                if timeline is not None and segment is not None and clip_public is not None
                                else None
                            ),
                            "clip_duration_s": segment.get("duration_s") if segment else None,
                            "clip_line_start_s": segment.get("line_start_s") if segment else None,
                            "clip_line_end_s": segment.get("line_end_s") if segment else None,
                            "recorded": take is not None,
                            "take_duration_s": float(take["duration_s"]) if take is not None else None,
                            "effect": take["effect"] if take is not None else None,
                        }
                    )
                role_lines_out.append(line_out)
            public_text = None if hide_text else " ".join(cue["text"] for cue in cues)
            role_recorded = bool(progress["role_recorded"].get(role["id"])) if mode == "cue" else recording is not None
            role_duration = (
                progress["role_durations"].get(role["id"])
                if mode == "cue"
                else (float(recording["duration_s"]) if recording is not None else None)
            )
            role_payload: dict[str, Any] = {
                "id": role["id"],
                "index": int(role["idx"]),
                "role": role["role"],
                "text": public_text,
                "text_hidden": bool(hide_text),
                "start_s": cues[0]["start_s"],
                "end_s": cues[-1]["end_s"],
                "lines": role_lines_out,
                "lines_count": len(role_lines_out),
                "player_id": role["player_id"],
                "player_name": owner["name"] if owner is not None else None,
                "is_mine": bool(is_mine),
                "recorded": role_recorded,
                "recording_duration_s": role_duration,
                "effect": recording["effect"] if recording is not None else None,
            }
            if mode == "cue":
                role_payload["cues_total"] = len(role_lines_out)
                role_payload["cues_recorded"] = sum(1 for line in role_lines_out if line.get("recorded"))
            roles_out.append(role_payload)

        roles_by_player: dict[str, list[dict[str, Any]]] = {}
        for role in roles_out:
            if role["player_id"]:
                roles_by_player.setdefault(role["player_id"], []).append(role)

        players_out: list[dict[str, Any]] = []
        for player in player_rows:
            own_roles = roles_by_player.get(player["id"], [])
            players_out.append(
                {
                    "id": player["id"],
                    "name": player["name"],
                    "is_host": bool(player["is_host"]),
                    "ready": bool(player["ready"]),
                    "is_me": player["id"] == viewer_id,
                    "role_ids": [role["id"] for role in own_roles],
                    "roles_count": len(own_roles),
                    "recorded_count": sum(1 for role in own_roles if role["recorded"]),
                    "has_recorded": any(role["recorded"] for role in own_roles),
                    "joined_at_ms": int(player["joined_at_ms"]),
                }
            )

        total_roles = len(roles_out)
        recorded_roles = sum(1 for role in roles_out if role["recorded"])
        total_cues = int(progress.get("cues_total", total_roles))
        recorded_cues = int(progress.get("cues_recorded", recorded_roles))
        all_assigned = total_roles > 0 and all(role["player_id"] for role in roles_out)
        all_recorded = total_roles > 0 and recorded_roles == total_roles
        all_ready = bool(players_out) and all(player["ready"] for player in players_out)

        # Участники — те, кто загрузил хотя бы одну реплику в этом раунде.
        participant_ids_set = {recording["player_id"] for recording in recording_rows}
        participant_ids_set.update(cue_row["player_id"] for cue_row in cue_rows)
        participant_ids = [player["id"] for player in player_rows if player["id"] in participant_ids_set]
        roles_by_player_names = {
            player_id: [role["role"] for role in roles_by_player.get(player_id, [])]
            for player_id in participant_ids
        }
        vote_counts: dict[str, int] = {}
        vote_by_voter: dict[str, str] = {}
        for vote in vote_rows:
            vote_counts[vote["target_id"]] = vote_counts.get(vote["target_id"], 0) + 1
            vote_by_voter[vote["voter_id"]] = vote["target_id"]

        if len(participant_ids) == 1:
            target_ids = list(participant_ids)
        elif viewer_id is not None:
            target_ids = [player_id for player_id in participant_ids if player_id != viewer_id]
        else:
            target_ids = list(participant_ids)
        targets = [
            {
                "player_id": player_id,
                "name": players_by_id[player_id]["name"],
                "role_names": roles_by_player_names.get(player_id, []),
                "is_self": player_id == viewer_id,
            }
            for player_id in target_ids
        ]

        results_payload: dict[str, Any] | None = None
        if state == "results":
            results_payload = self._results(conn, room, participant_ids, role_rows, player_rows, vote_rows)

        voting: dict[str, Any] = {
            "targets": targets,
            "my_vote": vote_by_voter.get(viewer_id) if viewer_id is not None else None,
            "voted_count": len(vote_rows),
            "players_count": len(players_out),
            "participant_ids": participant_ids,
            "can_vote": state == "voting" and viewer is not None,
            "results": results_payload["results"] if results_payload else None,
            "winners": results_payload["winners"] if results_payload else [],
            "total_votes": results_payload["total_votes"] if results_payload else None,
            "is_tie": bool(results_payload["is_tie"]) if results_payload else False,
        }

        # Готовый микс.
        mix_status = room["mix_status"]
        mix_info: dict[str, Any] = {
            "status": mix_status,
            "ready": False,
            "url": None,
            "error": room["mix_error"],
            "round": round_no,
            "version": None,
            "audio_streams": None,
        }
        if mix_status == "ready":
            mix_path = self.settings.mixes_dir / code / f"{round_no}.mp4"
            if mix_path.exists():
                version = mix_path.stat().st_mtime_ns // 1_000_000
                mix_info.update(
                    ready=True,
                    url=f"/media/mixes/{code}/{round_no}.mp4?v={version}",
                    version=version,
                )
            else:
                mix_info.update(
                    status="failed",
                    error="Файл микса не найден на диске. Хост может собрать микс заново.",
                )
        if mix_status == "failed" and not mix_info["error"]:
            mix_info["error"] = "Не удалось собрать микс. Хост может попробовать ещё раз."

        return {
            "code": code,
            "state": state,
            "host_player_id": room["host_player_id"],
            "current_round": round_no,
            "clip_id": room["clip_id"],
            "clip": clip_public,
            "clip_unavailable": bool(room["clip_id"]) and clip_public is None,
            "subtitles": bool(room["subtitles"]),
            "improv": bool(room["improv"]),
            "playback_start_ms": int(room["playback_start_ms"]) if room["playback_start_ms"] is not None else None,
            "created_at_ms": int(room["created_at_ms"]),
            "expires_at_ms": int(room["expires_at_ms"]),
            "players": players_out,
            "roles": roles_out,
            "mix": mix_info,
            "voting": voting,
            "all_assigned": all_assigned,
            "all_recorded": all_recorded,
            "all_ready": all_ready,
            "roles_total": total_roles,
            "roles_recorded": recorded_roles,
            "recording_mode": mode,
            "cues_total": total_cues,
            "cues_recorded": recorded_cues,
            "viewer": (
                {"id": viewer["id"], "name": viewer["name"], "is_host": bool(viewer["is_host"])}
                if viewer is not None
                else None
            ),
            "server_time_ms": self._now(),
        }

    def _results(
        self,
        conn: sqlite3.Connection,
        room: sqlite3.Row,
        participant_ids: list[str] | None = None,
        role_rows: list[sqlite3.Row] | None = None,
        player_rows: list[sqlite3.Row] | None = None,
        vote_rows: list[sqlite3.Row] | None = None,
    ) -> dict[str, Any]:
        code = room["code"]
        round_no = int(room["current_round"])
        if player_rows is None:
            player_rows = self._players(conn, code)
        if role_rows is None:
            role_rows = list(
                conn.execute(
                    "SELECT * FROM roles WHERE room_code = ? AND round = ? ORDER BY idx ASC",
                    (code, round_no),
                ).fetchall()
            )
        if vote_rows is None:
            vote_rows = list(
                conn.execute(
                    "SELECT voter_id, target_id FROM votes WHERE room_code = ? AND round = ?",
                    (code, round_no),
                ).fetchall()
            )
        recording_rows = list(
            conn.execute(
                """
                SELECT DISTINCT player_id FROM recordings WHERE room_code = ? AND round = ?
                UNION
                SELECT DISTINCT player_id FROM cue_recordings WHERE room_code = ? AND round = ?
                """,
                (code, round_no, code, round_no),
            ).fetchall()
        )
        if participant_ids is None:
            participant_set = {row["player_id"] for row in recording_rows}
            participant_ids = [player["id"] for player in player_rows if player["id"] in participant_set]
        players_by_id = {player["id"]: player for player in player_rows}
        role_names: dict[str, list[str]] = {}
        for role in role_rows:
            if role["player_id"]:
                role_names.setdefault(role["player_id"], []).append(role["role"])
        counts: dict[str, int] = {}
        for vote in vote_rows:
            counts[vote["target_id"]] = counts.get(vote["target_id"], 0) + 1
        results = [
            {
                "player_id": player_id,
                "name": players_by_id[player_id]["name"],
                "votes": counts.get(player_id, 0),
                "role_names": role_names.get(player_id, []),
                "is_self": False,
            }
            for player_id in participant_ids
            if player_id in players_by_id
        ]
        order = {player["id"]: index for index, player in enumerate(player_rows)}
        results.sort(key=lambda item: (-item["votes"], order.get(item["player_id"], 10_000)))
        total_votes = sum(item["votes"] for item in results)
        max_votes = max((item["votes"] for item in results), default=0)
        winners = [item for item in results if total_votes > 0 and item["votes"] == max_votes]
        return {
            "round": round_no,
            "results": results,
            "winners": winners,
            "total_votes": total_votes,
            "is_tie": len(winners) > 1,
        }

    # ----------------------------------------------------------- настройки и роли
    def update_settings(
        self,
        code: str,
        actor_id: str,
        token: str,
        changes: dict[str, Any],
    ) -> dict[str, Any]:
        if not changes:
            raise GameError(400, "Передайте хотя бы одну настройку комнаты.", "empty_settings")
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            self._require_host(actor)
            if room["state"] != "lobby":
                raise GameError(409, "Клип и режим игры можно менять только в лобби перед записью.", "not_lobby")
            updates: dict[str, Any] = {}
            current_clip = self.catalog.get(room["clip_id"]) if room["clip_id"] else None
            if "clip_id" in changes:
                clip_id = changes["clip_id"]
                if not isinstance(clip_id, str) or not clip_id:
                    raise GameError(400, "Выберите клип из библиотеки.", "bad_clip")
                if self.catalog.get(clip_id) is None:
                    raise GameError(404, "Клип не найден в библиотеке. Обнови список клипов.", "clip_not_found")
                if clip_id != room["clip_id"]:
                    conn.execute(
                        "DELETE FROM roles WHERE room_code = ? AND round = ?",
                        (code, room["current_round"]),
                    )
                    updates["clip_id"] = clip_id
            if "subtitles" in changes:
                updates["subtitles"] = 1 if changes["subtitles"] else 0
            if "improv" in changes:
                updates["improv"] = 1 if changes["improv"] else 0
            target_clip = self.catalog.get(updates.get("clip_id", room["clip_id"])) if updates.get("clip_id", room["clip_id"]) else None
            if target_clip and target_clip.get("improv_only"):
                # Для сцены из кинотеки у ролей нет готового текста — это всегда импровизация.
                updates["improv"] = 1
            elif "clip_id" in updates and "improv" not in changes and current_clip and current_clip.get("improv_only"):
                updates["improv"] = 0
            if not updates:
                # Например, хост повторно выбрал тот же клип — это не ошибка.
                return self._build_state(conn, room, actor)
            assignments_sql = ", ".join(f"{column} = ?" for column in updates)
            conn.execute(
                f"UPDATE rooms SET {assignments_sql} WHERE code = ?",
                (*updates.values(), code),
            )
            room = self._require_room(conn, code)
            return self._build_state(conn, room, actor)

    def assign_roles(
        self,
        code: str,
        actor_id: str,
        token: str,
        mode: str,
        assignments: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            self._require_host(actor)
            if room["state"] != "lobby":
                raise GameError(409, "Роли можно раздавать только в лобби перед началом записи.", "not_lobby")
            clip = self.catalog.get(room["clip_id"])
            if clip is None:
                raise GameError(409, "Сначала выберите клип, затем раздавайте роли.", "clip_required")
            players = self._players(conn, code)
            if not players:
                raise GameError(409, "В комнате нет игроков.", "no_players")
            player_ids = {player["id"] for player in players}
            assigned_by_index: dict[int, str | None] = {}
            if mode == "auto":
                for index in range(len(clip["roles"])):
                    assigned_by_index[index] = players[index % len(players)]["id"]
            elif mode == "manual":
                for item in assignments or []:
                    try:
                        index = int(item.get("role_index"))
                    except (TypeError, ValueError) as exc:
                        raise GameError(400, "Некорректный номер роли в распределении.", "bad_assignment") from exc
                    if index < 0 or index >= len(clip["roles"]):
                        raise GameError(400, "В распределении указана несуществующая роль.", "bad_assignment")
                    player_id = item.get("player_id")
                    if player_id is not None and player_id not in player_ids:
                        raise GameError(400, "Нельзя назначить роль игроку, которого нет в комнате.", "bad_assignment")
                    if index in assigned_by_index:
                        raise GameError(400, "Одна и та же роль указана в распределении несколько раз.", "bad_assignment")
                    assigned_by_index[index] = player_id
                for index in range(len(clip["roles"])):
                    assigned_by_index.setdefault(index, None)
            else:
                raise GameError(400, "Неизвестный режим распределения ролей. Используйте auto или manual.", "bad_mode")

            conn.execute(
                "DELETE FROM roles WHERE room_code = ? AND round = ?",
                (code, room["current_round"]),
            )
            for index, clip_role in enumerate(clip["roles"]):
                conn.execute(
                    """
                    INSERT INTO roles (id, room_code, round, idx, role, line_text, start_s, end_s, lines_json, player_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        uuid.uuid4().hex,
                        code,
                        room["current_round"],
                        index,
                        clip_role["role"],
                        clip_role["text"],
                        clip_role["start_s"],
                        clip_role["end_s"],
                        json.dumps(clip_role.get("lines") or [], ensure_ascii=False),
                        assigned_by_index.get(index),
                    ),
                )
            room = self._require_room(conn, code)
            return self._build_state(conn, room, actor)

    # --------------------------------------------------------- запись и микширование
    def _check_start_ready(self, conn: sqlite3.Connection, room: sqlite3.Row, actor: sqlite3.Row) -> dict[str, Any]:
        """Проверки перед стартом записи; возвращает клип. Не меняет состояние."""
        self._require_host(actor)
        if room["state"] != "lobby":
            raise GameError(409, "Запись уже идёт или раунд находится на другом этапе.", "not_lobby")
        clip = self.catalog.get(room["clip_id"])
        if clip is None:
            raise GameError(409, "Сначала выберите клип из библиотеки.", "clip_required")
        roles = list(
            conn.execute(
                "SELECT * FROM roles WHERE room_code = ? AND round = ?",
                (room["code"], room["current_round"]),
            ).fetchall()
        )
        if not roles:
            raise GameError(409, "Сначала раздайте роли: без них игрокам нечего записывать.", "roles_required")
        unassigned = [role["role"] for role in roles if not role["player_id"]]
        if unassigned:
            raise GameError(
                409,
                "Назначьте игроков на все роли. Пока без игрока: " + ", ".join(unassigned) + ".",
                "roles_unassigned",
            )
        return clip

    def recording_clip_for_start(self, code: str, actor_id: str, token: str) -> dict[str, Any]:
        """Клип для подготовки нарезок перед стартом (только чтение, без смены состояния)."""
        with self.db.transaction(immediate=False) as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            return self._check_start_ready(conn, room, actor)

    def start_recording(self, code: str, actor_id: str, token: str) -> dict[str, Any]:
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            self._check_start_ready(conn, room, actor)
            conn.execute(
                "UPDATE rooms SET state = 'recording', mix_status = 'none', mix_error = NULL, playback_start_ms = NULL WHERE code = ?",
                (code,),
            )
            conn.execute("UPDATE players SET ready = 0 WHERE room_code = ?", (code,))
            room = self._require_room(conn, code)
            return self._build_state(conn, room, actor)

    def save_recording(
        self,
        code: str,
        actor_id: str,
        token: str,
        role_id: str,
        relative_path: str,
        mime: str,
        duration_s: float,
        size_bytes: int,
        auto_mix: bool = True,
        effect: str = "none",
    ) -> dict[str, Any]:
        now = self._now()
        effect_id = normalize_effect(effect)
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            if room["state"] != "recording":
                raise GameError(409, "Сейчас нельзя отправлять записи: раунд уже собирается или завершён.", "not_recording")
            clip = self.catalog.get(room["clip_id"])
            if clip is not None and clip.get("recording_mode") == "cue":
                raise GameError(409, "В этой сцене запись отправляется по репликам.", "cue_required")
            role = conn.execute(
                "SELECT * FROM roles WHERE id = ? AND room_code = ? AND round = ?",
                (role_id, code, room["current_round"]),
            ).fetchone()
            if role is None:
                raise GameError(404, "Роль не найдена в текущем раунде. Обнови страницу.", "role_not_found")
            if role["player_id"] != actor["id"]:
                raise GameError(403, "Эта роль назначена другому игроку. Записать её может только он.", "role_foreign")
            existing = conn.execute("SELECT * FROM recordings WHERE role_id = ?", (role_id,)).fetchone()
            old_file = existing["file_path"] if existing is not None else None
            recording_id = existing["id"] if existing is not None else uuid.uuid4().hex
            conn.execute(
                """
                INSERT INTO recordings (id, room_code, round, role_id, player_id, file_path, mime, duration_s, size_bytes, effect, created_at_ms)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(role_id) DO UPDATE SET
                    player_id = excluded.player_id,
                    file_path = excluded.file_path,
                    mime = excluded.mime,
                    duration_s = excluded.duration_s,
                    size_bytes = excluded.size_bytes,
                    effect = excluded.effect,
                    created_at_ms = excluded.created_at_ms
                """,
                (
                    recording_id,
                    code,
                    room["current_round"],
                    role_id,
                    actor["id"],
                    relative_path,
                    mime,
                    round(float(duration_s), 3),
                    int(size_bytes),
                    effect_id,
                    now,
                ),
            )
            counts = conn.execute(
                """
                SELECT COUNT(*) AS total,
                       SUM(CASE WHEN r.id IS NOT NULL THEN 1 ELSE 0 END) AS recorded
                FROM roles ro
                LEFT JOIN recordings r ON r.role_id = ro.id
                WHERE ro.room_code = ? AND ro.round = ?
                """,
                (code, room["current_round"]),
            ).fetchone()
            total_roles = int(counts["total"] or 0)
            recorded_roles = int(counts["recorded"] or 0)
            should_mix = False
            updated_room = room
            if total_roles > 0 and recorded_roles == total_roles and auto_mix:
                conn.execute(
                    "UPDATE rooms SET state = 'mixing', mix_status = 'mixing', mix_error = NULL WHERE code = ? AND state = 'recording'",
                    (code,),
                )
                conn.execute("UPDATE players SET ready = 0 WHERE room_code = ?", (code,))
                should_mix = True
                updated_room = self._require_room(conn, code)
            return {
                "state": self._build_state(conn, updated_room, actor),
                "should_mix": should_mix,
                "old_file_path": old_file,
                "relative_path": relative_path,
                "recorded_roles": recorded_roles,
                "total_roles": total_roles,
            }

    def save_cue_recording(
        self,
        code: str,
        actor_id: str,
        token: str,
        role_id: str,
        cue_index: int,
        relative_path: str,
        mime: str,
        duration_s: float,
        size_bytes: int,
        auto_mix: bool = True,
        effect: str = "none",
    ) -> dict[str, Any]:
        """Сохраняет дубль одной реплики; роль готова, когда записаны все её реплики."""
        now = self._now()
        effect_id = normalize_effect(effect)
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            if room["state"] != "recording":
                raise GameError(409, "Сейчас нельзя отправлять записи: раунд уже собирается или завершён.", "not_recording")
            clip = self.catalog.get(room["clip_id"])
            if clip is None or clip.get("recording_mode") != "cue":
                raise GameError(409, "В этом клипе запись идёт по роли целиком, без номера реплики.", "cue_not_supported")
            role = conn.execute(
                "SELECT * FROM roles WHERE id = ? AND room_code = ? AND round = ?",
                (role_id, code, room["current_round"]),
            ).fetchone()
            if role is None:
                raise GameError(404, "Роль не найдена в текущем раунде. Обнови страницу.", "role_not_found")
            if role["player_id"] != actor["id"]:
                raise GameError(403, "Эта роль назначена другому игроку. Записать её может только он.", "role_foreign")
            cues = cues_from_role_row(role)
            if cue_index < 0 or cue_index >= len(cues):
                raise GameError(404, "Реплика не найдена в текущем раунде. Обнови страницу.", "cue_not_found")
            existing = conn.execute(
                "SELECT * FROM cue_recordings WHERE role_id = ? AND cue_index = ?",
                (role_id, cue_index),
            ).fetchone()
            old_file = existing["file_path"] if existing is not None else None
            recording_id = existing["id"] if existing is not None else uuid.uuid4().hex
            conn.execute(
                """
                INSERT INTO cue_recordings
                    (id, room_code, round, role_id, cue_index, player_id, file_path, mime, duration_s, size_bytes, effect, created_at_ms)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(role_id, cue_index) DO UPDATE SET
                    player_id = excluded.player_id,
                    file_path = excluded.file_path,
                    mime = excluded.mime,
                    duration_s = excluded.duration_s,
                    size_bytes = excluded.size_bytes,
                    effect = excluded.effect,
                    created_at_ms = excluded.created_at_ms
                """,
                (
                    recording_id,
                    code,
                    room["current_round"],
                    role_id,
                    int(cue_index),
                    actor["id"],
                    relative_path,
                    mime,
                    round(float(duration_s), 3),
                    int(size_bytes),
                    effect_id,
                    now,
                ),
            )
            role_rows = list(
                conn.execute(
                    "SELECT * FROM roles WHERE room_code = ? AND round = ?",
                    (code, room["current_round"]),
                ).fetchall()
            )
            progress = self._recording_progress(conn, code, room["current_round"], role_rows, "cue")
            total_roles = int(progress["roles_total"])
            recorded_roles = int(progress["roles_recorded"])
            should_mix = False
            updated_room = room
            if total_roles > 0 and recorded_roles == total_roles and auto_mix:
                conn.execute(
                    "UPDATE rooms SET state = 'mixing', mix_status = 'mixing', mix_error = NULL WHERE code = ? AND state = 'recording'",
                    (code,),
                )
                conn.execute("UPDATE players SET ready = 0 WHERE room_code = ?", (code,))
                should_mix = True
                updated_room = self._require_room(conn, code)
            return {
                "state": self._build_state(conn, updated_room, actor),
                "should_mix": should_mix,
                "old_file_path": old_file,
                "relative_path": relative_path,
                "recorded_roles": recorded_roles,
                "total_roles": total_roles,
                "cues_recorded": int(progress["cues_recorded"]),
                "cues_total": int(progress["cues_total"]),
            }

    def prepare_upload(
        self,
        code: str,
        actor_id: str,
        token: str,
        role_id: str,
        cue_index: int | None = None,
    ) -> dict[str, Any]:
        """Ранняя проверка перед чтением файла: раунд, состояние, роль, владелец и номер реплики."""
        with self.db.transaction(immediate=False) as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            if room["state"] != "recording":
                raise GameError(409, "Сейчас нельзя отправлять записи: раунд уже собирается или завершён.", "not_recording")
            role = conn.execute(
                "SELECT * FROM roles WHERE id = ? AND room_code = ? AND round = ?",
                (role_id, code, room["current_round"]),
            ).fetchone()
            if role is None:
                raise GameError(404, "Роль не найдена в текущем раунде. Обнови страницу.", "role_not_found")
            if role["player_id"] != actor["id"]:
                raise GameError(403, "Эта роль назначена другому игроку. Записать её может только он.", "role_foreign")
            clip = self.catalog.get(room["clip_id"])
            mode = clip.get("recording_mode", "classic") if clip is not None else "classic"
            if mode == "cue":
                if cue_index is None:
                    raise GameError(400, "Для этой сцены укажите номер реплики.", "cue_required")
                total_cues = len(cues_from_role_row(role))
                if cue_index < 0 or cue_index >= total_cues:
                    raise GameError(404, "Реплика не найдена в текущем раунде. Обнови страницу.", "cue_not_found")
            elif cue_index is not None:
                raise GameError(400, "В этом клипе запись идёт по роли целиком, без номера реплики.", "cue_not_supported")
            return {"round_no": int(room["current_round"]), "mode": mode, "cue_index": cue_index if mode == "cue" else None}

    def retry_mix(self, code: str, actor_id: str, token: str) -> dict[str, Any]:
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            self._require_host(actor)
            if room["state"] == "mixing":
                return {"state": self._build_state(conn, room, actor), "should_mix": False, "already_mixing": True}
            if room["state"] != "recording":
                raise GameError(409, "Микс можно собирать только после того, как все записали реплики.", "cannot_mix")
            clip = self.catalog.get(room["clip_id"])
            mode = clip.get("recording_mode", "classic") if clip is not None else "classic"
            role_rows = list(
                conn.execute(
                    "SELECT * FROM roles WHERE room_code = ? AND round = ?",
                    (code, room["current_round"]),
                ).fetchall()
            )
            progress = self._recording_progress(conn, code, room["current_round"], role_rows, mode)
            total_roles = int(progress["roles_total"])
            recorded_roles = int(progress["roles_recorded"])
            if total_roles == 0 or recorded_roles < total_roles:
                raise GameError(
                    409,
                    f"Ещё не все записали реплики: готово {recorded_roles} из {total_roles}.",
                    "not_all_recorded",
                )
            conn.execute(
                "UPDATE rooms SET state = 'mixing', mix_status = 'mixing', mix_error = NULL WHERE code = ?",
                (code,),
            )
            conn.execute("UPDATE players SET ready = 0 WHERE room_code = ?", (code,))
            room = self._require_room(conn, code)
            return {"state": self._build_state(conn, room, actor), "should_mix": True, "already_mixing": False}

    def get_mix_job(self, code: str, round_no: int) -> dict[str, Any]:
        with self.db.transaction(immediate=False) as conn:
            room = self._require_room(conn, code)
            if int(room["current_round"]) != int(round_no):
                raise GameError(409, "Раунд уже сменился — старая сборка отменена.", "round_changed")
            clip = self.catalog.get(room["clip_id"])
            if clip is None:
                raise GameError(409, "Клип для микса не найден в библиотеке.", "clip_missing")
            tracks: list[dict[str, Any]] = []
            if clip.get("recording_mode") == "cue":
                rows = list(
                    conn.execute(
                        """
                        SELECT ro.idx, ro.role, ro.line_text, ro.start_s, ro.end_s, ro.lines_json, ro.id,
                               cr.cue_index, cr.file_path, cr.player_id, cr.effect
                        FROM roles ro
                        JOIN cue_recordings cr ON cr.role_id = ro.id
                        WHERE ro.room_code = ? AND ro.round = ?
                        ORDER BY ro.idx ASC, cr.cue_index ASC
                        """,
                        (code, round_no),
                    ).fetchall()
                )
                if not rows:
                    raise GameError(409, "В раунде нет загруженных реплик.", "no_recordings")
                clip_roles_by_index = {int(role["index"]): role for role in clip.get("roles", [])}
                for row in rows:
                    cues = cues_from_role_row(row)
                    cue_index = int(row["cue_index"])
                    if cue_index < 0 or cue_index >= len(cues):
                        continue
                    cue = cues[cue_index]
                    clip_role = clip_roles_by_index.get(int(row["idx"]))
                    timeline = clip_role.get("timeline") if clip_role is not None else None
                    segments = timeline.get("segments", []) if timeline else []
                    segment = segments[cue_index] if cue_index < len(segments) else None
                    if timeline is None or segment is None:
                        raise GameError(
                            409,
                            "Клип изменился: не удалось найти кусок видео для реплики. Хост может проверить клип и повторить сборку.",
                            "cue_timeline_missing",
                        )
                    duration = float(segment["duration_s"])
                    tracks.append(
                        {
                            "role_id": row["id"],
                            "group": int(row["idx"]),
                            "index": int(row["idx"]),
                            "cue_index": cue_index,
                            "role": row["role"],
                            "text": cue["text"],
                            "start_s": cue["start_s"],
                            "end_s": cue["end_s"],
                            "lines": [{"start_s": cue["start_s"], "end_s": cue["end_s"], "text": cue["text"]}],
                            "reel": {
                                "fps": timeline["fps"],
                                "duration_s": duration,
                                "segments": [
                                    {
                                        "line_index": cue_index,
                                        "reel_start_s": 0.0,
                                        "reel_end_s": duration,
                                        "video_start_s": float(segment["video_start_s"]),
                                        "video_end_s": float(segment["video_end_s"]),
                                        "source_start_frame": int(segment["source_start_frame"]),
                                        "frame_count": int(segment["frame_count"]),
                                    }
                                ],
                            },
                            "file_path": str(self.settings.uploads_dir / row["file_path"]),
                            "effect": row["effect"] or "none",
                        }
                    )
            else:
                rows = list(
                    conn.execute(
                        """
                        SELECT ro.idx, ro.role, ro.line_text, ro.start_s, ro.end_s, ro.lines_json, ro.id, rec.file_path, rec.player_id, rec.effect
                        FROM roles ro
                        JOIN recordings rec ON rec.role_id = ro.id
                        WHERE ro.room_code = ? AND ro.round = ?
                        ORDER BY ro.idx ASC
                        """,
                        (code, round_no),
                    ).fetchall()
                )
                for row in rows:
                    cues = cues_from_role_row(row)
                    tracks.append(
                        {
                            "role_id": row["id"],
                            "index": int(row["idx"]),
                            "role": row["role"],
                            "text": row["line_text"],
                            "start_s": cues[0]["start_s"],
                            "end_s": cues[-1]["end_s"],
                            "lines": [{"start_s": cue["start_s"], "end_s": cue["end_s"], "text": cue["text"]} for cue in cues],
                            "file_path": str(self.settings.uploads_dir / row["file_path"]),
                            "effect": row["effect"] or "none",
                        }
                    )
                if not tracks:
                    raise GameError(409, "В раунде нет загруженных дорожек.", "no_recordings")
            return {
                "code": code,
                "round_no": int(round_no),
                "clip": clip,
                "tracks": tracks,
                "burn_subtitles": bool(room["subtitles"]) and not bool(room["improv"]),
            }

    def complete_mix(self, code: str, round_no: int) -> bool:
        with self.db.transaction() as conn:
            cursor = conn.execute(
                """
                UPDATE rooms
                SET state = 'playback', mix_status = 'ready', mix_error = NULL, playback_start_ms = NULL
                WHERE code = ? AND current_round = ? AND state = 'mixing' AND mix_status = 'mixing'
                """,
                (code, round_no),
            )
            if cursor.rowcount == 0:
                return False
            conn.execute("UPDATE players SET ready = 0 WHERE room_code = ?", (code,))
            return True

    def fail_mix(self, code: str, round_no: int, message: str) -> bool:
        with self.db.transaction() as conn:
            cursor = conn.execute(
                """
                UPDATE rooms
                SET state = 'recording', mix_status = 'failed', mix_error = ?
                WHERE code = ? AND current_round = ? AND state = 'mixing' AND mix_status = 'mixing'
                """,
                (message, code, round_no),
            )
            return cursor.rowcount > 0

    # ------------------------------------------------------------- просмотр и голоса
    def mark_ready(self, code: str, actor_id: str, token: str) -> dict[str, Any]:
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            if room["state"] != "playback" or room["mix_status"] != "ready":
                raise GameError(409, "Отметиться можно только когда микс готов и ещё не начался общий просмотр.", "not_playback")
            conn.execute("UPDATE players SET ready = 1 WHERE id = ?", (actor["id"],))
            room = self._require_room(conn, code)
            return self._build_state(conn, room, actor)

    def start_playback(self, code: str, actor_id: str, token: str, force: bool = False) -> dict[str, Any]:
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            self._require_host(actor)
            if room["state"] == "playing" or room["state"] == "voting":
                raise GameError(409, "Общий просмотр уже запущен.", "already_started")
            if room["state"] != "playback" or room["mix_status"] != "ready":
                raise GameError(409, "Микс ещё не готов — запускать нечего.", "mix_not_ready")
            players = self._players(conn, code)
            not_ready = [player["name"] for player in players if not player["ready"]]
            if not_ready and not force:
                raise GameError(
                    409,
                    "Ещё не все готовы смотреть: " + ", ".join(not_ready) + ". Подождите их или запустите без ожидания.",
                    "not_all_ready",
                )
            start_at = self._now() + self.settings.playback_lead_ms
            conn.execute(
                "UPDATE rooms SET state = 'playing', playback_start_ms = ? WHERE code = ?",
                (start_at, code),
            )
            room = self._require_room(conn, code)
            return {"state": self._build_state(conn, room, actor), "start_at_ms": start_at}

    def open_voting(self, code: str, round_no: int) -> bool:
        with self.db.transaction() as conn:
            cursor = conn.execute(
                "UPDATE rooms SET state = 'voting' WHERE code = ? AND current_round = ? AND state = 'playing'",
                (code, round_no),
            )
            return cursor.rowcount > 0

    def open_voting_now(self, code: str, actor_id: str, token: str) -> tuple[dict[str, Any], bool]:
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            self._require_host(actor)
            if room["state"] == "voting":
                return self._build_state(conn, room, actor), False
            if room["state"] != "playing":
                raise GameError(409, "Голосование можно открыть только во время общего просмотра.", "not_playing")
            conn.execute("UPDATE rooms SET state = 'voting' WHERE code = ?", (code,))
            room = self._require_room(conn, code)
            return self._build_state(conn, room, actor), True

    def vote(self, code: str, actor_id: str, token: str, target_player_id: str) -> dict[str, Any]:
        now = self._now()
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            if room["state"] != "voting":
                raise GameError(409, "Голосование сейчас закрыто.", "voting_closed")
            round_no = int(room["current_round"])
            participant_rows = list(
                conn.execute(
                    """
                    SELECT DISTINCT player_id FROM recordings WHERE room_code = ? AND round = ?
                    UNION
                    SELECT DISTINCT player_id FROM cue_recordings WHERE room_code = ? AND round = ?
                    """,
                    (code, round_no, code, round_no),
                ).fetchall()
            )
            participant_ids = {row["player_id"] for row in participant_rows}
            if target_player_id not in participant_ids:
                raise GameError(400, "Можно голосовать только за игроков, которые записали реплику в этом раунде.", "bad_target")
            if target_player_id == actor["id"] and len(participant_ids) > 1:
                raise GameError(400, "Нельзя голосовать за самого себя. Выбери другого игрока.", "self_vote")
            conn.execute(
                """
                INSERT INTO votes (room_code, round, voter_id, target_id, created_at_ms)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(room_code, round, voter_id) DO UPDATE SET
                    target_id = excluded.target_id,
                    created_at_ms = excluded.created_at_ms
                """,
                (code, round_no, actor["id"], target_player_id, now),
            )
            voted_count = int(
                conn.execute(
                    "SELECT COUNT(*) AS count FROM votes WHERE room_code = ? AND round = ?",
                    (code, round_no),
                ).fetchone()["count"]
            )
            players_count = len(self._players(conn, code))
            finalized = voted_count >= players_count
            if finalized:
                conn.execute("UPDATE rooms SET state = 'results' WHERE code = ?", (code,))
            room = self._require_room(conn, code)
            state = self._build_state(conn, room, actor)
            results_payload = self._results(conn, room) if finalized else None
            return {"state": state, "finalized": finalized, "results": results_payload}

    def finish_voting(self, code: str, actor_id: str, token: str) -> dict[str, Any]:
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            self._require_host(actor)
            if room["state"] != "voting":
                raise GameError(409, "Голосование сейчас не идёт.", "voting_closed")
            voted_count = int(
                conn.execute(
                    "SELECT COUNT(*) AS count FROM votes WHERE room_code = ? AND round = ?",
                    (code, room["current_round"]),
                ).fetchone()["count"]
            )
            if voted_count == 0:
                raise GameError(409, "Пока никто не проголосовал — подводить итоги рано.", "no_votes")
            conn.execute("UPDATE rooms SET state = 'results' WHERE code = ?", (code,))
            room = self._require_room(conn, code)
            results_payload = self._results(conn, room)
            return {"state": self._build_state(conn, room, actor), "results": results_payload}

    def next_round(self, code: str, actor_id: str, token: str) -> dict[str, Any]:
        with self.db.transaction() as conn:
            room, actor = self._auth(conn, code, actor_id, token)
            self._require_host(actor)
            if room["state"] != "results":
                raise GameError(409, "Следующий раунд можно начать только после подведения итогов.", "not_results")
            conn.execute(
                """
                UPDATE rooms
                SET current_round = current_round + 1, state = 'lobby', mix_status = 'none', mix_error = NULL, playback_start_ms = NULL
                WHERE code = ?
                """,
                (code,),
            )
            conn.execute("UPDATE players SET ready = 0 WHERE room_code = ?", (code,))
            room = self._require_room(conn, code)
            return self._build_state(conn, room, actor)

    def result_summary(self, code: str, viewer_id: str | None = None, token: str | None = None) -> dict[str, Any]:
        state = self.get_state(code, viewer_id, token)
        round_no = state["current_round"]
        clip = state["clip"]
        results_payload: dict[str, Any] | None = None
        if state["voting"]["results"] is not None:
            results_payload = {
                "results": state["voting"]["results"],
                "winners": state["voting"]["winners"],
                "total_votes": state["voting"]["total_votes"],
                "is_tie": state["voting"]["is_tie"],
            }
        return {
            "code": code,
            "round": round_no,
            "state": state["state"],
            "ready": state["mix"]["ready"],
            "mix_url": state["mix"]["url"],
            "mix_status": state["mix"]["status"],
            "mix_error": state["mix"]["error"],
            "clip": clip,
            "duration_s": clip["duration_s"] if clip else None,
            "playback_start_ms": state["playback_start_ms"],
            "results": results_payload,
            "server_time_ms": state["server_time_ms"],
        }

    # --------------------------------------------------------- обслуживание комнат
    def reset_interrupted(self) -> int:
        with self.db.transaction() as conn:
            cursor = conn.execute(
                """
                UPDATE rooms
                SET state = 'recording', mix_status = 'failed', mix_error = ?, playback_start_ms = NULL
                WHERE state = 'mixing' OR mix_status = 'mixing'
                """,
                (INTERRUPTED_MIX_ERROR,),
            )
            count = cursor.rowcount
        if count:
            logger.warning("Восстановлено прерванных сборок микса: %s", count)
        return count

    def playing_rooms(self) -> list[dict[str, Any]]:
        rows = self.db.fetch_all(
            "SELECT code, current_round, playback_start_ms, clip_id FROM rooms WHERE state = 'playing' AND playback_start_ms IS NOT NULL"
        )
        return [dict(row) for row in rows]

    def expired_rooms(self, now: int | None = None) -> list[str]:
        moment = self._now() if now is None else int(now)
        return [row["code"] for row in self.db.fetch_all("SELECT code FROM rooms WHERE expires_at_ms <= ?", (moment,))]

    def cleanup_expired(self, now: int | None = None) -> list[str]:
        moment = self._now() if now is None else int(now)
        with self.db.transaction() as conn:
            rows = list(conn.execute("SELECT code FROM rooms WHERE expires_at_ms <= ?", (moment,)).fetchall())
            codes = [row["code"] for row in rows]
            for expired_code in codes:
                conn.execute("DELETE FROM rooms WHERE code = ?", (expired_code,))
        for expired_code in codes:
            for directory in (self.settings.uploads_dir / expired_code, self.settings.mixes_dir / expired_code):
                try:
                    if directory.exists():
                        shutil.rmtree(directory)
                except OSError:
                    logger.exception("Не удалось удалить файлы истёкшей комнаты %s в %s", expired_code, directory)
        if codes:
            logger.info("Очищены истёкшие комнаты: %s", ", ".join(codes))
        return codes
