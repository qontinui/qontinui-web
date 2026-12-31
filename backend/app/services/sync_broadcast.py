"""Tell a project's open editors about its sync lock and its new versions.

The connections live in this process. That is right for the deployment, which runs
one process and one replica. With a second replica, or while two versions overlap in
a deploy, an event reaches only the sockets of the process that made it. No data is
lost: the first frame of a connection carries the current version and lock, the
client compares both on every connect and when a lock's time runs out, and a stale
save is refused by its version. A second replica needs a Redis channel;
``websocket_manager`` is the prior art.
"""

import asyncio
from collections import defaultdict
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

import structlog
from fastapi import WebSocket

logger = structlog.get_logger(__name__)

PING_INTERVAL_SECONDS = 25.0
#: A client that has not taken a frame by then is dropped.
SEND_TIMEOUT_SECONDS = 10.0

#: What saved the new version.
VersionSource = Literal[
    "save", "restore", "import", "import_states", "discovery", "embeddings", "rag"
]


class SyncConnection:
    """One editor's socket, and the events it has not been sent yet.

    Publishing only queues, so a slow client delays neither the request that made
    the event nor the other clients. :meth:`deliver` sends.
    """

    def __init__(self, websocket: WebSocket) -> None:
        self._websocket = websocket
        self._events: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

    def publish(self, event: dict[str, Any]) -> None:
        self._events.put_nowait(event)

    async def deliver(self, first: dict[str, Any]) -> None:
        """Send ``first``, then every event in order, and a ``PING`` every 25 s.

        Never returns.

        Raises:
            TimeoutError: If the client does not take a frame in time.
        """
        await self._send(first)
        clock = asyncio.get_running_loop().time
        next_ping = clock() + PING_INTERVAL_SECONDS
        while True:
            try:
                async with asyncio.timeout_at(next_ping):
                    event = await self._events.get()
            except TimeoutError:
                event = {"type": "PING"}
                next_ping = clock() + PING_INTERVAL_SECONDS
            await self._send(event)

    async def _send(self, event: dict[str, Any]) -> None:
        async with asyncio.timeout(SEND_TIMEOUT_SECONDS):
            await self._websocket.send_json(event)


class SyncBroadcastService:
    """The open connections of every project, and the events they are sent."""

    def __init__(self) -> None:
        self._connections: dict[str, set[SyncConnection]] = defaultdict(set)

    def join(self, project_id: UUID, websocket: WebSocket) -> SyncConnection:
        """Queue the project's events for this socket from now on."""
        connection = SyncConnection(websocket)
        self._connections[str(project_id)].add(connection)
        return connection

    def leave(self, project_id: UUID, connection: SyncConnection) -> None:
        key = str(project_id)
        self._connections[key].discard(connection)
        if not self._connections[key]:
            del self._connections[key]

    def get_connection_count(self, project_id: UUID) -> int:
        """Get the number of active connections for a project."""
        return len(self._connections.get(str(project_id), ()))

    def broadcast(self, project_id: UUID, event: dict[str, Any]) -> None:
        """Queue ``event`` for every socket connected to the project."""
        connections = self._connections.get(str(project_id), ())
        for connection in connections:
            connection.publish(event)
        logger.debug(
            "sync_event_published",
            project_id=str(project_id),
            event_type=event["type"],
            recipient_count=len(connections),
        )

    def lock_acquired(
        self,
        project_id: UUID,
        *,
        lock_id: UUID,
        operation: str,
        user_id: UUID,
        expires_at: datetime,
    ) -> None:
        self.broadcast(
            project_id,
            {
                "type": "LOCK_ACQUIRED",
                "lockId": str(lock_id),
                "operation": operation,
                "userId": str(user_id),
                "expiresAt": expires_at.astimezone(UTC).isoformat(),
            },
        )

    def lock_released(
        self, project_id: UUID, *, lock_id: UUID, new_version: int
    ) -> None:
        self.broadcast(
            project_id,
            {
                "type": "LOCK_RELEASED",
                "lockId": str(lock_id),
                "newVersion": new_version,
            },
        )

    def version_updated(
        self, project_id: UUID, *, version: int, source: VersionSource
    ) -> None:
        self.broadcast(
            project_id,
            {"type": "VERSION_UPDATED", "version": version, "source": source},
        )


# Global singleton instance
sync_broadcast = SyncBroadcastService()
