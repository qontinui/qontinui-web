"""The project-sync socket: what it sends first, in which order, and how it closes.

Close codes and texts are literals: they are what the client acts on.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.websockets import WebSocket, WebSocketDisconnect

from app.api.v1.endpoints import project_sync
from app.models.user import User
from app.services import sync_broadcast as broadcast_module
from app.services import sync_lock_service
from app.services.sync_broadcast import SyncConnection, sync_broadcast
from tests._project_api import ProjectApi, project_api

HEADERS = {"Authorization": "Bearer a-token"}


@pytest_asyncio.fixture
async def api(test_engine: Any) -> AsyncIterator[ProjectApi]:
    async with project_api(test_engine) as running:
        yield running


class _Sessions:
    """``AsyncSessionLocal`` that counts the sessions still open."""

    def __init__(self, api: ProjectApi) -> None:
        self._api = api
        self.opened = 0
        self.open = 0

    def __call__(self) -> _Sessions._Counted:
        return self._Counted(self)

    class _Counted:
        def __init__(self, counter: _Sessions) -> None:
            self._counter = counter
            self._session = counter._api.sessions()

        async def __aenter__(self) -> AsyncSession:
            self._counter.opened += 1
            self._counter.open += 1
            return await self._session.__aenter__()

        async def __aexit__(self, *exc: Any) -> None:
            await self._session.__aexit__(*exc)
            self._counter.open -= 1


@pytest.fixture
def sessions(api: ProjectApi, monkeypatch: pytest.MonkeyPatch) -> _Sessions:
    counting = _Sessions(api)
    monkeypatch.setattr(project_sync, "AsyncSessionLocal", counting)
    return counting


@pytest.fixture
def client(
    api: ProjectApi, sessions: _Sessions, monkeypatch: pytest.MonkeyPatch
) -> Iterator[TestClient]:
    """Signed in as the owner. One event loop for every request and socket."""

    async def owner(_token: str) -> User:
        return api.user

    monkeypatch.setattr(project_sync, "get_current_user_from_ws", owner)
    with TestClient(api.app) as running:
        yield running


def _path(project_id: UUID | str) -> str:
    return f"/ws/projects/{project_id}/sync"


def _refusal(
    client: TestClient, path: str, headers: dict[str, str] | None = None
) -> tuple[dict[str, Any], int, str | None]:
    """The error frame, then the close frame."""
    with client.websocket_connect(
        path, headers=HEADERS if headers is None else headers
    ) as ws:
        frame = ws.receive_json()
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
    return frame, closed.value.code, closed.value.reason


# ---------------------------------------------------------------------------
# The first frame
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_connected_carries_the_version_and_no_lock(
    api: ProjectApi, client: TestClient
) -> None:
    with client.websocket_connect(_path(api.project_id), headers=HEADERS) as ws:
        frame = ws.receive_json()
    sent_at = datetime.fromisoformat(frame.pop("timestamp"))
    assert abs((datetime.now(UTC) - sent_at).total_seconds()) < 60
    assert frame == {
        "type": "CONNECTED",
        "projectId": str(api.project_id),
        "version": 1,
        "activeLock": None,
    }


@pytest.mark.asyncio
async def test_connected_carries_the_active_lock(
    api: ProjectApi, client: TestClient
) -> None:
    lock = client.post(
        f"/projects/{api.project_id}/sync-lock", json={"operation": "bulk_update"}
    ).json()
    with client.websocket_connect(_path(api.project_id), headers=HEADERS) as ws:
        active = ws.receive_json()["activeLock"]
    expires_at = active.pop("expiresAt")
    assert active == {"lockId": lock["lock_id"], "operation": "bulk_update"}
    assert datetime.fromisoformat(expires_at) == datetime.fromisoformat(
        lock["expires_at"]
    )


@pytest.mark.asyncio
async def test_an_event_between_the_join_and_the_read_follows_connected(
    api: ProjectApi, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    read_lock = sync_lock_service.get_active_sync_lock
    lock_id = uuid4()

    async def events_while_reading(db: AsyncSession, project_id: UUID) -> Any:
        sync_broadcast.version_updated(project_id, version=2, source="save")
        sync_broadcast.lock_released(project_id, lock_id=lock_id, new_version=2)
        return await read_lock(db, project_id)

    monkeypatch.setattr(sync_lock_service, "get_active_sync_lock", events_while_reading)
    with client.websocket_connect(_path(api.project_id), headers=HEADERS) as ws:
        frames = [ws.receive_json() for _ in range(3)]
    assert frames[0]["type"] == "CONNECTED"
    assert frames[1:] == [
        {"type": "VERSION_UPDATED", "version": 2, "source": "save"},
        {"type": "LOCK_RELEASED", "lockId": str(lock_id), "newVersion": 2},
    ]


@pytest.mark.asyncio
async def test_an_open_editor_is_told_of_a_save_and_a_lock(
    api: ProjectApi, client: TestClient
) -> None:
    with client.websocket_connect(_path(api.project_id), headers=HEADERS) as ws:
        ws.receive_json()
        ws.send_json({"type": "PONG"})
        ws.send_bytes(b"not json")  # what the client says never ends the socket
        client.put(f"/projects/{api.project_id}", json={"configuration": {"a": 1}})
        assert ws.receive_json() == {
            "type": "VERSION_UPDATED",
            "version": 2,
            "source": "save",
        }
        client.post(f"/projects/{api.project_id}/sync-lock", json={"operation": "o"})
        assert ws.receive_json()["type"] == "LOCK_ACQUIRED"
    assert sync_broadcast.get_connection_count(api.project_id) == 0


@pytest.mark.asyncio
async def test_an_idle_socket_holds_no_database_session(
    api: ProjectApi, client: TestClient, sessions: _Sessions
) -> None:
    with client.websocket_connect(_path(api.project_id), headers=HEADERS) as ws:
        ws.receive_json()
        assert sync_broadcast.get_connection_count(api.project_id) == 1
        assert (sessions.opened, sessions.open) == (1, 0)


# ---------------------------------------------------------------------------
# Keep-alive, and a client that stops reading
# ---------------------------------------------------------------------------


def test_the_ping_interval_is_what_the_client_expects() -> None:
    """The client closes after 60 s of silence: two pings must fit in it."""
    assert broadcast_module.PING_INTERVAL_SECONDS == 25


@pytest.mark.asyncio
async def test_the_server_pings(
    api: ProjectApi, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(broadcast_module, "PING_INTERVAL_SECONDS", 0.05)
    with client.websocket_connect(_path(api.project_id), headers=HEADERS) as ws:
        assert ws.receive_json()["type"] == "CONNECTED"
        assert [ws.receive_json() for _ in range(3)] == [{"type": "PING"}] * 3


@pytest.mark.asyncio
async def test_a_client_that_does_not_take_a_ping_is_dropped(
    api: ProjectApi, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    send_json = WebSocket.send_json

    async def stuck_on_ping(ws: WebSocket, data: Any, mode: str = "text") -> None:
        if data["type"] == "PING":
            await asyncio.Event().wait()
        await send_json(ws, data, mode)

    monkeypatch.setattr(WebSocket, "send_json", stuck_on_ping)
    monkeypatch.setattr(broadcast_module, "PING_INTERVAL_SECONDS", 0.05)
    monkeypatch.setattr(broadcast_module, "SEND_TIMEOUT_SECONDS", 0.05)
    with client.websocket_connect(_path(api.project_id), headers=HEADERS) as ws:
        ws.receive_json()
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
    assert closed.value.code == 1013
    assert closed.value.reason == (
        "client_too_slow: The client did not take an event in time"
    )
    assert sync_broadcast.get_connection_count(api.project_id) == 0


class _Client:
    """A socket that takes frames, or stops taking them after the first."""

    def __init__(self, *, stuck: bool = False) -> None:
        self.taken: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._stuck = stuck

    async def send_json(self, data: dict[str, Any]) -> None:
        if self._stuck and not self.taken.empty():
            await asyncio.Event().wait()
        self.taken.put_nowait(data)


@pytest.mark.asyncio
async def test_a_slow_client_delays_nobody() -> None:
    project_id = uuid4()
    service = broadcast_module.SyncBroadcastService()
    clients = [_Client(stuck=True), _Client(), _Client()]
    sending = [
        asyncio.create_task(
            service.join(project_id, client).deliver({"type": "CONNECTED"})  # type: ignore[arg-type]
        )
        for client in clients
    ]
    # Returns at once, however slow a client is.
    service.version_updated(project_id, version=2, source="save")
    service.version_updated(project_id, version=3, source="save")
    stuck, *healthy = clients
    for client in healthy:
        taken = [await client.taken.get() for _ in range(3)]
        assert [frame.get("version") for frame in taken] == [None, 2, 3]
    assert not sending[0].done()  # still waiting for the stuck client
    assert stuck.taken.qsize() == 1
    for task in sending:
        task.cancel()
    await asyncio.gather(*sending, return_exceptions=True)


@pytest.mark.asyncio
async def test_a_slow_client_is_given_up_after_the_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(broadcast_module, "SEND_TIMEOUT_SECONDS", 0.05)
    connection = SyncConnection(_Client(stuck=True))  # type: ignore[arg-type]
    connection.publish({"type": "VERSION_UPDATED", "version": 2, "source": "save"})
    sending = asyncio.create_task(connection.deliver({"type": "CONNECTED"}))
    done, _ = await asyncio.wait([sending], timeout=10)
    sending.cancel()
    assert done == {sending}
    assert isinstance(sending.exception(), TimeoutError)


# ---------------------------------------------------------------------------
# Refusals
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_no_token_closes_as_authentication_required(
    api: ProjectApi, client: TestClient
) -> None:
    assert _refusal(client, _path(api.project_id), headers={}) == (
        {"type": "ERROR", "message": "Authentication required"},
        1008,
        "authentication_required: Authentication required",
    )


@pytest.mark.asyncio
async def test_a_malformed_project_id_closes_as_invalid(client: TestClient) -> None:
    assert _refusal(client, _path("p-1")) == (
        {"type": "ERROR", "message": "Invalid project ID format"},
        1008,
        "invalid_project_id: Invalid project ID format",
    )


@pytest.mark.asyncio
async def test_an_unknown_project_and_no_access_look_the_same(
    api: ProjectApi, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    unavailable = (
        {"type": "ERROR", "message": "Project not found or not accessible"},
        1008,
        "project_unavailable: Project not found or not accessible",
    )
    assert _refusal(client, _path(uuid4())) == unavailable

    async def stranger(_token: str) -> Any:
        return SimpleNamespace(id=uuid4())

    monkeypatch.setattr(project_sync, "get_current_user_from_ws", stranger)
    assert _refusal(client, _path(api.project_id)) == unavailable
    assert sync_broadcast.get_connection_count(api.project_id) == 0


@pytest.mark.asyncio
async def test_a_database_failure_asks_the_client_to_try_again(
    api: ProjectApi, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fail(*_: Any) -> None:
        raise ConnectionError("db password=hunter2 refused")

    monkeypatch.setattr(sync_lock_service, "get_active_sync_lock", fail)
    text = "Temporary server failure, please try again"
    assert _refusal(client, _path(api.project_id)) == (
        {"type": "ERROR", "message": text},
        1013,
        f"service_unavailable: {text}",
    )
    assert sync_broadcast.get_connection_count(api.project_id) == 0
