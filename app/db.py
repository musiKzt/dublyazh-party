from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

SCHEMA = """
CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY,
    host_player_id TEXT NOT NULL,
    clip_id TEXT,
    state TEXT NOT NULL DEFAULT 'lobby',
    current_round INTEGER NOT NULL DEFAULT 1,
    subtitles INTEGER NOT NULL DEFAULT 0,
    improv INTEGER NOT NULL DEFAULT 0,
    playback_start_ms INTEGER,
    mix_status TEXT NOT NULL DEFAULT 'none',
    mix_error TEXT,
    created_at_ms INTEGER NOT NULL,
    expires_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    token TEXT NOT NULL UNIQUE,
    is_host INTEGER NOT NULL DEFAULT 0,
    ready INTEGER NOT NULL DEFAULT 0,
    joined_at_ms INTEGER NOT NULL,
    UNIQUE(room_code, name)
);
CREATE INDEX IF NOT EXISTS idx_players_room ON players(room_code, joined_at_ms);

CREATE TABLE IF NOT EXISTS roles (
    id TEXT PRIMARY KEY,
    room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    round INTEGER NOT NULL,
    idx INTEGER NOT NULL,
    role TEXT NOT NULL,
    line_text TEXT NOT NULL,
    start_s REAL NOT NULL,
    end_s REAL NOT NULL,
    lines_json TEXT,
    player_id TEXT REFERENCES players(id) ON DELETE SET NULL,
    UNIQUE(room_code, round, idx)
);
CREATE INDEX IF NOT EXISTS idx_roles_room_round ON roles(room_code, round, idx);
CREATE INDEX IF NOT EXISTS idx_roles_player ON roles(room_code, player_id);

CREATE TABLE IF NOT EXISTS recordings (
    id TEXT PRIMARY KEY,
    room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    round INTEGER NOT NULL,
    role_id TEXT NOT NULL UNIQUE REFERENCES roles(id) ON DELETE CASCADE,
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL,
    mime TEXT NOT NULL,
    duration_s REAL NOT NULL,
    size_bytes INTEGER NOT NULL,
    effect TEXT NOT NULL DEFAULT 'none',
    created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_recordings_room_round ON recordings(room_code, round);
CREATE INDEX IF NOT EXISTS idx_recordings_player ON recordings(room_code, player_id);

CREATE TABLE IF NOT EXISTS cue_recordings (
    id TEXT PRIMARY KEY,
    room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    round INTEGER NOT NULL,
    role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    cue_index INTEGER NOT NULL,
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL,
    mime TEXT NOT NULL,
    duration_s REAL NOT NULL,
    size_bytes INTEGER NOT NULL,
    effect TEXT NOT NULL DEFAULT 'none',
    created_at_ms INTEGER NOT NULL,
    UNIQUE(role_id, cue_index)
);
CREATE INDEX IF NOT EXISTS idx_cue_recordings_room_round ON cue_recordings(room_code, round);
CREATE INDEX IF NOT EXISTS idx_cue_recordings_player ON cue_recordings(room_code, player_id);

CREATE TABLE IF NOT EXISTS votes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
    round INTEGER NOT NULL,
    voter_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    created_at_ms INTEGER NOT NULL,
    UNIQUE(room_code, round, voter_id)
);
CREATE INDEX IF NOT EXISTS idx_votes_room_round ON votes(room_code, round, target_id);
"""


class Database:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._initialize()

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(str(self.path), timeout=15.0)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 5000")
        return connection

    def _initialize(self) -> None:
        connection = self._connect()
        try:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.execute("PRAGMA synchronous = NORMAL")
            connection.executescript(SCHEMA)
            # Мягкая миграция баз, созданных до появления полноценных сценариев
            # с несколькими репликами на роль.
            role_columns = {row["name"] for row in connection.execute("PRAGMA table_info(roles)").fetchall()}
            if "lines_json" not in role_columns:
                connection.execute("ALTER TABLE roles ADD COLUMN lines_json TEXT")
            # Мягкая миграция баз, созданных до появления голосовых эффектов.
            for table in ("recordings", "cue_recordings"):
                columns = {row["name"] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()}
                if "effect" not in columns:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN effect TEXT NOT NULL DEFAULT 'none'")
            connection.commit()
        finally:
            connection.close()

    @contextmanager
    def transaction(self, immediate: bool = True) -> Iterator[sqlite3.Connection]:
        connection = self._connect()
        try:
            connection.execute("BEGIN IMMEDIATE" if immediate else "BEGIN")
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()

    def fetch_all(self, sql: str, params: tuple[Any, ...] = ()) -> list[sqlite3.Row]:
        connection = self._connect()
        try:
            return list(connection.execute(sql, params).fetchall())
        finally:
            connection.close()

    def fetch_one(self, sql: str, params: tuple[Any, ...] = ()) -> sqlite3.Row | None:
        connection = self._connect()
        try:
            return connection.execute(sql, params).fetchone()
        finally:
            connection.close()

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> int:
        with self.transaction() as connection:
            cursor = connection.execute(sql, params)
            return cursor.rowcount
