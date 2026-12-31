"""A connected runner stays present when Redis restarts without its keys.

The runner's presence keys were written only at registration. An empty restart
lost them under an open socket, and ``connection_cleanup`` then closed the row of
every connected runner.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
import pytest_asyncio
from qontinui_schemas.common import utc_now
from starlette.websockets import WebSocketState
from structlog.testing import capture_logs

from app.api.v1.endpoints import devices_ws
from app.config.redis_config import RedisConfig
from app.core.config import settings
from app.jobs import connection_cleanup
from app.models.device_connection import DeviceConnection
from app.services.runner.state_repository import REDIS_CONNECTION_TTL
from app.services.runner_websocket_manager import RunnerWebSocketManager
from tests._stand_in_redis import StandInRedis, stand_in_redis

pytestmark = pytest.mark.asyncio

RUNNER = uuid4()
USER = uuid4()
ACTIVE = f"runner:connection:{RUNNER}:active"
METADATA = f"runner:connection:{RUNNER}:metadata"
COMMANDS = f"runner:commands:{RUNNER}"


def runner_socket() -> Any:
    return SimpleNamespace(
        client_state=WebSocketState.CONNECTED,
        application_state=WebSocketState.CONNECTED,
        send_json=AsyncMock(),
        close=AsyncMock(),
    )


async def until(condition: Callable[[], bool], what: str) -> None:
    # The subscriber waits up to 5 s between its attempts to reconnect.
    try:
        async with asyncio.timeout(10):
            while not condition():
                await asyncio.sleep(0.01)
    except TimeoutError:
        pytest.fail(f"still not true after 10 s: {what}")


@pytest_asyncio.fixture
async def redis(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[StandInRedis]:
    async with stand_in_redis() as server:
        monkeypatch.setattr(settings, "REDIS_URL", server.url)
        await RedisConfig.close()
        try:
            yield server
        finally:
            await RedisConfig.close()


@pytest_asyncio.fixture
async def manager(redis: StandInRedis) -> AsyncIterator[RunnerWebSocketManager]:
    made = RunnerWebSocketManager(
        await RedisConfig.get_client(), await RedisConfig.get_subscriber_client()
    )
    yield made
    await made.unregister(RUNNER, USER)


async def register(
    redis: StandInRedis, manager: RunnerWebSocketManager, socket: Any
) -> None:
    await manager.register(
        RUNNER,
        socket,
        USER,
        runner_name="box",
        ip_address="10.0.0.1",
        connected_at="2026-12-31T00:00:00+00:00",
    )
    # Registering returns before Redis has confirmed the subscription.
    await until(lambda: redis.subscriber_count(COMMANDS) == 1, "runner subscribed")


async def restart_empty(redis: StandInRedis) -> None:
    redis.stop()
    assert ACTIVE not in redis.keys
    await redis.start()


# ---------------------------------------------------------------------------
# The inbound listener
# ---------------------------------------------------------------------------


async def test_presence_comes_back_after_an_empty_restart(
    redis: StandInRedis, manager: RunnerWebSocketManager
) -> None:
    socket = runner_socket()
    await register(redis, manager, socket)
    before = json.loads(redis.keys[METADATA])
    assert before["runner_name"] == "box"

    await restart_empty(redis)
    await until(lambda: bool(redis.sets), "presence was written again")

    assert await manager.is_connected_redis(RUNNER)
    assert await manager.is_user_online(USER) == str(RUNNER)
    assert json.loads(redis.keys[METADATA]) == before
    socket.close.assert_not_awaited()
    await until(lambda: redis.subscriber_count(COMMANDS) == 1, "subscribed again")
    await redis.publish(COMMANDS, '{"type": "ping"}')
    await until(lambda: socket.send_json.await_count == 1, "commands still arrive")


async def test_a_failed_restore_does_not_end_the_listener(
    redis: StandInRedis, manager: RunnerWebSocketManager
) -> None:
    socket = runner_socket()
    await register(redis, manager, socket)
    save = AsyncMock(side_effect=ConnectionError("redis is away again"))
    manager._state_repo.save_connection_state = save  # type: ignore[method-assign]

    with capture_logs() as logs:
        await restart_empty(redis)
        await until(lambda: save.await_count == 1, "a restore was tried")
        await until(lambda: redis.subscriber_count(COMMANDS) == 1, "subscribed again")
        await redis.publish(COMMANDS, '{"type": "ping"}')
        await until(lambda: socket.send_json.await_count == 1, "commands still arrive")

    assert "runner_presence_restore_failed" in [entry["event"] for entry in logs]


# ---------------------------------------------------------------------------
# Whose presence may be restored
# ---------------------------------------------------------------------------


async def test_a_runner_that_is_being_removed_is_not_brought_back(
    redis: StandInRedis, manager: RunnerWebSocketManager
) -> None:
    socket = runner_socket()
    await register(redis, manager, socket)
    removing, finish = asyncio.Event(), asyncio.Event()
    delete = manager._state_repo.delete_connection_state

    async def slow_delete(runner_id: str) -> None:
        await delete(runner_id)
        removing.set()
        await finish.wait()

    manager._state_repo.delete_connection_state = slow_delete  # type: ignore[method-assign]
    removal = asyncio.create_task(manager.unregister_if_current(RUNNER, socket, USER))
    await removing.wait()
    restore = asyncio.create_task(manager.restore_presence(RUNNER, socket))
    await asyncio.sleep(0.05)
    finish.set()

    assert await removal is True
    assert await restore is False
    assert ACTIVE not in redis.keys


async def test_a_replaced_socket_restores_nothing(
    redis: StandInRedis, manager: RunnerWebSocketManager
) -> None:
    old, new = runner_socket(), runner_socket()
    await register(redis, manager, old)
    await register(redis, manager, new)
    redis.keys.clear()

    assert await manager.restore_presence(RUNNER, old) is False
    assert ACTIVE not in redis.keys
    assert await manager.restore_presence(RUNNER, new) is True
    assert ACTIVE in redis.keys


# ---------------------------------------------------------------------------
# The heartbeat
# ---------------------------------------------------------------------------


@asynccontextmanager
async def no_database() -> AsyncIterator[AsyncMock]:
    yield AsyncMock()


async def test_a_heartbeat_restores_missing_presence(
    redis: StandInRedis,
    manager: RunnerWebSocketManager,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(devices_ws, "AsyncSessionLocal", no_database)
    monkeypatch.setattr(devices_ws.device_crud, "heartbeat_device", AsyncMock())
    socket = runner_socket()
    await register(redis, manager, socket)
    redis.keys.clear()

    await devices_ws._handle_heartbeat(
        {"type": "heartbeat"}, RUNNER, manager, None, socket
    )

    assert await manager.is_connected_redis(RUNNER)


async def test_a_heartbeat_keeps_the_owner_online(
    redis: StandInRedis,
    manager: RunnerWebSocketManager,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The user's runner set expires on its own, while the runner's keys are renewed."""
    monkeypatch.setattr(devices_ws, "AsyncSessionLocal", no_database)
    monkeypatch.setattr(devices_ws.device_crud, "heartbeat_device", AsyncMock())
    socket = runner_socket()
    await register(redis, manager, socket)
    redis.sets.clear()

    await devices_ws._handle_heartbeat(
        {"type": "heartbeat"}, RUNNER, manager, None, socket
    )

    assert await manager.is_user_online(USER) == str(RUNNER)


# ---------------------------------------------------------------------------
# The connection_cleanup sweep
# ---------------------------------------------------------------------------

RECENT = timedelta(seconds=30)
SILENT = timedelta(seconds=REDIS_CONNECTION_TTL + 30)


def open_row(
    pk: int, *, seen: timedelta | None, connected: timedelta = SILENT
) -> DeviceConnection:
    now = utc_now()
    return DeviceConnection(
        id=pk,
        device_id=RUNNER,
        user_id=USER,
        instance_role="primary",
        connected_at=now - connected,
        last_seen_at=None if seen is None else now - seen,
    )


@pytest.fixture
def sweep(
    redis: StandInRedis,
    manager: RunnerWebSocketManager,
    monkeypatch: pytest.MonkeyPatch,
) -> Callable[..., Any]:
    async def run(*rows: DeviceConnection) -> dict[str, int]:
        db = AsyncMock()
        db.execute.return_value = MagicMock()
        db.execute.return_value.scalars.return_value.all.return_value = list(rows)

        @asynccontextmanager
        async def session() -> AsyncIterator[AsyncMock]:
            yield db

        async def the_manager(_: Any) -> RunnerWebSocketManager:
            return manager

        monkeypatch.setattr(connection_cleanup, "AsyncSessionLocal", session)
        monkeypatch.setattr(
            connection_cleanup, "get_runner_websocket_manager", the_manager
        )
        monkeypatch.setattr(
            connection_cleanup.device_crud, "clear_ws_session_if_current", AsyncMock()
        )
        return await connection_cleanup.cleanup_stale_connections()

    return run


async def test_the_sweep_closes_nothing_once_presence_is_back(
    redis: StandInRedis, manager: RunnerWebSocketManager, sweep: Callable[..., Any]
) -> None:
    await register(redis, manager, runner_socket())
    await restart_empty(redis)
    await until(lambda: bool(redis.sets), "presence was written again")
    # Silent, so that only the restored keys can keep it.
    row = open_row(1, seen=SILENT)

    stats = await sweep(row)

    assert stats == {"total_active": 1, "stale_found": 0, "cleaned": 0}
    assert row.disconnected_at is None


@pytest.mark.parametrize(
    ("seen", "connected"),
    [(RECENT, SILENT), (None, RECENT)],
    ids=["heartbeat", "just connected"],
)
async def test_the_sweep_keeps_a_live_runner_before_presence_is_back(
    redis: StandInRedis,
    manager: RunnerWebSocketManager,
    sweep: Callable[..., Any],
    seen: timedelta | None,
    connected: timedelta,
) -> None:
    await register(redis, manager, runner_socket())
    redis.keys.clear()
    row = open_row(1, seen=seen, connected=connected)

    await sweep(row)

    assert row.disconnected_at is None
    assert manager.is_connected(RUNNER)


async def test_the_sweep_keeps_a_live_runner_that_another_process_holds(
    manager: RunnerWebSocketManager, sweep: Callable[..., Any]
) -> None:
    assert not manager.is_connected(RUNNER)
    row = open_row(1, seen=RECENT)

    stats = await sweep(row)

    assert stats == {"total_active": 1, "stale_found": 0, "cleaned": 0}
    assert row.disconnected_at is None


@pytest.mark.parametrize(
    "state", [WebSocketState.CONNECTED, WebSocketState.DISCONNECTED]
)
async def test_the_sweep_closes_a_runner_that_went_silent(
    redis: StandInRedis,
    manager: RunnerWebSocketManager,
    sweep: Callable[..., Any],
    state: WebSocketState,
) -> None:
    socket = runner_socket()
    await register(redis, manager, socket)
    redis.keys.clear()
    socket.client_state = state
    row = open_row(1, seen=SILENT)

    await sweep(row)

    assert row.disconnected_at is not None
    assert not manager.is_connected(RUNNER)


async def test_an_old_row_of_a_live_runner_does_not_take_it_down(
    redis: StandInRedis, manager: RunnerWebSocketManager, sweep: Callable[..., Any]
) -> None:
    """The manager is keyed by device: sweeping one row unregisters the runner."""
    await register(redis, manager, runner_socket())
    redis.keys.clear()
    orphan, live = open_row(1, seen=SILENT), open_row(2, seen=RECENT)

    await sweep(orphan, live)

    assert live.disconnected_at is None
    assert manager.is_connected(RUNNER)
