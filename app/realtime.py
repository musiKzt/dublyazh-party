from __future__ import annotations

import asyncio
import logging
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Callable

from fastapi import WebSocket

from .store import GameError, GameStore, now_ms

logger = logging.getLogger("dublyazh.realtime")


@dataclass(eq=False)
class Client:
    websocket: WebSocket
    player_id: str
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class Realtime:
    """Комнаты WebSocket. Каждое событие несёт персонализированное состояние для получателя."""

    def __init__(self, store: GameStore, clock: Callable[[], int] = now_ms):
        self.store = store
        self.clock = clock
        self._clients: dict[str, set[Client]] = defaultdict(set)
        self._lock = asyncio.Lock()

    def connection_count(self, code: str) -> int:
        return len(self._clients.get(code, set()))

    async def add(self, code: str, player_id: str, websocket: WebSocket) -> Client:
        client = Client(websocket=websocket, player_id=player_id)
        async with self._lock:
            self._clients[code].add(client)
        return client

    async def remove(self, code: str, client: Client) -> None:
        async with self._lock:
            clients = self._clients.get(code)
            if clients is not None:
                clients.discard(client)
                if not clients:
                    self._clients.pop(code, None)

    async def _send(self, client: Client, message: dict[str, Any]) -> bool:
        try:
            async with client.lock:
                await client.websocket.send_json(message)
            return True
        except Exception:  # noqa: BLE001 - соединение могло закрыться в любой момент
            return False

    async def send_pong(self, client: Client, client_time_ms: Any) -> None:
        await self._send(
            client,
            {
                "type": "pong",
                "client_time_ms": client_time_ms,
                "server_time_ms": self.clock(),
            },
        )

    async def send_state_to(self, code: str, client: Client, event_type: str = "room_state", **payload: Any) -> bool:
        now = self.clock()
        try:
            state = self.store.get_state_for_player(code, client.player_id)
        except GameError as exc:
            await self._drop(code, client, 4404, exc.detail if exc.status_code == 404 else "Комната недоступна.")
            return False
        state["server_time_ms"] = now
        message: dict[str, Any] = {"type": event_type, **payload, "server_time_ms": now, "state": state}
        sent = await self._send(client, message)
        if not sent:
            await self.remove(code, client)
        return sent

    async def broadcast(self, code: str, event_type: str, **payload: Any) -> int:
        clients = list(self._clients.get(code, ()))
        if not clients:
            return 0
        now = self.clock()
        delivered = 0
        for client in clients:
            try:
                state = self.store.get_state_for_player(code, client.player_id)
            except GameError as exc:
                await self._drop(code, client, 4404, exc.detail if exc.status_code == 404 else "Комната недоступна.")
                continue
            state["server_time_ms"] = now
            message: dict[str, Any] = {"type": event_type, **payload, "server_time_ms": now, "state": state}
            if await self._send(client, message):
                delivered += 1
            else:
                await self.remove(code, client)
        return delivered

    async def _drop(self, code: str, client: Client, close_code: int, reason: str) -> None:
        await self.remove(code, client)
        try:
            await client.websocket.close(code=close_code, reason=reason[:110])
        except Exception:  # noqa: BLE001
            pass

    async def close_room(self, code: str, close_code: int = 4404, reason: str = "Комната закрыта.") -> None:
        async with self._lock:
            clients = list(self._clients.pop(code, set()))
        for client in clients:
            try:
                await client.websocket.close(code=close_code, reason=reason[:110])
            except Exception:  # noqa: BLE001
                pass

    async def close_all(self, close_code: int = 1001, reason: str = "Сервер остановлен.") -> None:
        async with self._lock:
            codes = list(self._clients.keys())
        for code in codes:
            await self.close_room(code, close_code, reason)
