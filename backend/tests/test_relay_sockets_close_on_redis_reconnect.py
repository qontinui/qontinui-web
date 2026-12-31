"""A chat page and a phone terminal are closed with 1012 when Redis reconnects.

Redis does not keep what was published in the meantime. Both clients connect
again after any close and ask for the current state, so a close is what repairs
them. The endpoints run for real, against a Redis that restarts.
"""

import asyncio
from collections.abc import AsyncIterator, Callable, Coroutine
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
import pytest_asyncio
from fastapi import WebSocketDisconnect
from starlette.websockets import WebSocketState

from app.api.v1.endpoints import (
    chat_sessions,
    devices_ws,
    runner_chat_ws,
    runner_terminal_ws,
)
from app.config.redis_config import RedisConfig
from app.core import redis_pubsub
from app.core.config import settings
from app.services.runner import user_session_end
from app.services.runner.remote_terminal_relay import RemoteTerminalRelay
from app.services.runner_websocket_manager import RunnerWebSocketManager
from tests._stand_in_redis import StandInRedis, stand_in_redis

pytestmark = pytest.mark.asyncio

RUNNER = uuid4()
USER = SimpleNamespace(id=uuid4())
COMMANDS = f"runner:commands:{RUNNER}"
CHAT = f"runner:chat_response:{RUNNER}"
TERMINAL = f"runner:terminal_response:{RUNNER}"

KINDS = [
    pytest.param("chat", CHAT, id="chat"),
    pytest.param("terminal", TERMINAL, id="terminal"),
]


async def until(condition: Callable[[], bool], what: str) -> None:
    # The subscriber waits up to 5 s between its attempts to reconnect.
    try:
        async with asyncio.timeout(10):
            while not condition():
                await asyncio.sleep(0.01)
    except TimeoutError:
        pytest.fail(f"still not true after 10 s: {what}")


class Client:
    """An open socket. Closing it ends ``receive_json``, as with a real one."""

    def __init__(self) -> None:
        self.cookies: dict[str, str] = {}
        self.query_params = {"token": "token"}
        self.headers: dict[str, str] = {}
        self.client_state = self.application_state = WebSocketState.CONNECTED
        self.frames: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
        self.sent: list[dict[str, Any]] = []
        self.closed: tuple[int, str | None] | None = None

    async def accept(self) -> None:
        pass

    async def receive_json(self) -> dict[str, Any]:
        frame = await self.frames.get()
        if frame is None:
            raise WebSocketDisconnect(code=1006)
        return frame

    async def send_json(self, frame: dict[str, Any]) -> None:
        # A real send can wait for the network, and fails after a close.
        await asyncio.sleep(0.05)
        if self.closed:
            raise RuntimeError("close already sent")
        self.sent.append(frame)

    async def close(self, code: int = 1000, reason: str | None = None) -> None:
        if self.closed:
            raise RuntimeError("close already sent")
        self.closed = (code, reason)
        self.application_state = WebSocketState.DISCONNECTED
        self.hang_up()

    def hang_up(self) -> None:
        self.frames.put_nowait(None)

    def types(self) -> list[str]:
        return [frame["type"] for frame in self.sent]


def runner_socket() -> Any:
    made = MagicMock(send_json=AsyncMock(), close=AsyncMock())
    made.client_state = made.application_state = WebSocketState.CONNECTED
    return made


@pytest_asyncio.fixture
async def redis(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[StandInRedis]:
    async with stand_in_redis() as server:
        monkeypatch.setattr(settings, "REDIS_URL", server.url)
        await RedisConfig.close()
        yield server
        server.accept_subscribe.set()
        await RedisConfig.close()


@pytest_asyncio.fixture
async def manager(
    redis: StandInRedis, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[RunnerWebSocketManager]:
    made = RunnerWebSocketManager(
        await RedisConfig.get_client(), await RedisConfig.get_subscriber_client()
    )
    db = MagicMock()
    db.return_value.__aenter__ = AsyncMock(
        return_value=SimpleNamespace(execute=AsyncMock(return_value=MagicMock()))
    )
    db.return_value.__aexit__ = AsyncMock(return_value=None)
    for endpoint in (runner_chat_ws, runner_terminal_ws):
        monkeypatch.setattr(endpoint, "get_redis", AsyncMock())
        monkeypatch.setattr(endpoint, "AsyncSessionLocal", db)
        monkeypatch.setattr(
            endpoint, "get_current_user_from_ws", AsyncMock(return_value=USER)
        )
        monkeypatch.setattr(
            endpoint, "get_runner_websocket_manager", AsyncMock(return_value=made)
        )
    yield made
    await made.unregister(RUNNER, USER.id)


async def runner_connects(
    redis: StandInRedis, manager: RunnerWebSocketManager, socket: Any
) -> None:
    await manager.register(RUNNER, socket, USER.id)
    await until(lambda: redis.subscriber_count(COMMANDS) == 1, "runner subscribed")


Opened = AbstractAsyncContextManager[tuple[Client, asyncio.Task[None]]]


@asynccontextmanager
async def running_endpoint(
    client: Client, endpoint: Coroutine[Any, Any, None]
) -> AsyncIterator[tuple[Client, asyncio.Task[None]]]:
    running = asyncio.create_task(endpoint)
    try:
        await until(lambda: "connected" in client.types(), "connected")
        yield client, running
    finally:
        client.hang_up()
        async with asyncio.timeout(10):
            await running


def opened_chat() -> Opened:
    client: Any = Client()
    return running_endpoint(
        client, runner_chat_ws.websocket_runner_chat_endpoint(client, RUNNER)
    )


def opened_terminal() -> Opened:
    client: Any = Client()
    return running_endpoint(
        client, runner_terminal_ws.websocket_runner_terminal_endpoint(client, RUNNER)
    )


def opened(kind: str) -> Opened:
    return opened_chat() if kind == "chat" else opened_terminal()


async def restart(redis: StandInRedis) -> None:
    redis.stop()
    await redis.start()


async def connections_taken() -> int:
    subscriber = await RedisConfig.get_subscriber_client()
    return len(subscriber.connection_pool._in_use_connections)


@pytest.mark.parametrize(("kind", "channel"), KINDS)
async def test_a_reconnect_closes_the_socket(
    redis: StandInRedis, manager: RunnerWebSocketManager, kind: str, channel: str
) -> None:
    async with opened(kind) as (client, running):
        await until(lambda: redis.subscriber_count(channel) == 1, "subscribed")
        # Control: a first subscription closes nothing.
        await redis.publish(channel, '{"type": "news"}')
        await until(lambda: "news" in client.types(), "forwarded")
        assert client.closed is None

        await restart(redis)
        await until(lambda: client.closed is not None, "closed")
        await until(running.done, "the endpoint returned")

    assert client.closed == (1012, "Redis reconnected")
    assert await connections_taken() == 0


@pytest.mark.parametrize(("kind", "channel"), KINDS)
async def test_a_subscription_that_never_worked_closes_the_socket(
    redis: StandInRedis,
    manager: RunnerWebSocketManager,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    channel: str,
) -> None:
    monkeypatch.setattr(redis_pubsub, "SUBSCRIBE_TIMEOUT_SECONDS", 0.5)
    redis.stop()

    async with opened(kind) as (client, running):
        await until(lambda: client.closed is not None, "closed")
        await until(running.done, "the endpoint returned")

    assert client.closed == (1012, "Redis subscription lost")
    assert await connections_taken() == 0
    await redis.start()


@pytest.mark.parametrize(("kind", "channel"), KINDS)
async def test_a_client_that_leaves_is_not_told_to_reconnect(
    redis: StandInRedis, manager: RunnerWebSocketManager, kind: str, channel: str
) -> None:
    async with opened(kind) as (client, _):
        await until(lambda: redis.subscriber_count(channel) == 1, "subscribed")

    assert client.closed is not None
    assert client.closed[0] == 1000


# ---------------------------------------------------------------------------
# A runner that is away
# ---------------------------------------------------------------------------


async def test_a_chat_opened_before_its_runner_receives_answers(
    redis: StandInRedis, manager: RunnerWebSocketManager
) -> None:
    async with opened_chat() as (client, _):
        await until(lambda: "warning" in client.types(), "warned")
        assert client.sent[0]["runner_connected"] is False

        await runner_connects(redis, manager, runner_socket())
        await manager.send_chat_response_to_mobiles(RUNNER, {"type": "chat_response"})

        await until(lambda: "chat_response" in client.types(), "the answer arrived")


async def test_a_phone_gets_the_session_list_once_its_runner_is_back(
    redis: StandInRedis, manager: RunnerWebSocketManager
) -> None:
    runner = runner_socket()
    listed = {"type": "terminal_sessions", "terminals": [], "request_id": None}

    async def answer(frame: dict[str, Any]) -> None:
        if frame["type"] == "terminal_list":
            await manager.send_terminal_response_to_mobiles(
                RUNNER, {**listed, "request_id": frame.get("request_id")}
            )

    runner.send_json.side_effect = answer
    await runner_connects(redis, manager, runner)
    redis.accept_subscribe.clear()
    await restart(redis)

    async with opened_terminal() as (client, _):
        assert "terminal_sessions" not in client.types()
        redis.accept_subscribe.set()

        await until(lambda: "terminal_sessions" in client.types(), "the list arrived")
        assert listed in client.sent
        received = [call.args[0]["type"] for call in runner.send_json.await_args_list]
        assert received == ["terminal_subscribe", "terminal_list"]


async def test_a_remote_source_ignores_a_list_it_did_not_ask_for() -> None:
    relay = RemoteTerminalRelay(MagicMock(), MagicMock())
    source = Client()
    session = relay._session_for(source, uuid4(), MagicMock())

    routed = await relay.route_target_frame(
        session,
        str(RUNNER),
        {"type": "terminal_sessions", "terminals": [], "request_id": None},
    )

    assert routed is False
    assert source.sent == []


# ---------------------------------------------------------------------------
# A terminal_end that waits for its answer
# ---------------------------------------------------------------------------

END = {"type": "terminal_end", "session_id": "s", "request_id": "e"}


@pytest.mark.parametrize("outcome", ["answered", "expired"])
async def test_the_close_waits_for_a_pending_end(
    redis: StandInRedis,
    manager: RunnerWebSocketManager,
    outcome: str,
) -> None:
    """The runner's remote end asks once and never reconnects."""
    await runner_connects(redis, manager, runner_socket())
    subscriber = await RedisConfig.get_subscriber_client()
    subscriptions = subscriber.connection_pool._in_use_connections

    async with opened_terminal() as (client, running):
        await until(lambda: redis.subscriber_count(TERMINAL) == 1, "subscribed")
        client.frames.put_nowait(dict(END))
        await until(lambda: len(user_session_end._pending) == 1, "the end is pending")

        await restart(redis)
        # The phone's listener gives up its subscription once it is back. The
        # runner's stays.
        assert len(subscriptions) == 2
        await until(lambda: len(subscriptions) == 1, "the phone's listener ended")
        assert client.closed is None, "closed before the end was settled"

        if outcome == "answered":
            await devices_ws._route_device_message(
                {"type": "terminal_ended", "request_id": "e", "outcome": "ended"},
                RUNNER,
                USER.id,
                MagicMock(refresh_ttl=AsyncMock(), get_websocket=lambda _: None),
            )
        else:
            [(key, entry)] = user_session_end._pending.items()
            user_session_end._expire(key, entry)
        await until(lambda: client.closed is not None, "closed")
        await until(running.done, "the endpoint returned")

    assert client.closed == (1012, "Redis reconnected")
    if outcome == "answered":
        assert client.types()[-1] == "terminal_ended"
    else:
        assert client.sent[-1]["code"] == "end_reply_timeout"


async def test_an_end_that_was_refused_is_reported_before_the_close(
    manager: RunnerWebSocketManager, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nobody received the end: the socket hears that, and only then closes."""
    from app.services.runner.runner_send import RunnerSend

    waited: list[asyncio.Task[None]] = []

    async def refuse(*_: Any) -> RunnerSend:
        waited.append(
            asyncio.create_task(user_session_end.wait_until_settled(waiting_for[0]))
        )
        return RunnerSend.NOT_CONNECTED

    waiting_for: list[Client] = []
    monkeypatch.setattr(manager, "try_send_terminal", refuse)
    async with opened_terminal() as (client, _):
        waiting_for.append(client)
        client.frames.put_nowait(dict(END))
        await until(lambda: bool(waited) and waited[0].done(), "settled")
        assert client.sent[-1]["message"] == "Runner is not connected."


async def test_an_end_that_may_have_been_sent_waits_for_its_answer(
    redis: StandInRedis, manager: RunnerWebSocketManager
) -> None:
    await runner_connects(redis, manager, runner_socket())
    manager._terminal_relay._redis = MagicMock(
        publish=AsyncMock(side_effect=ConnectionError("cut off"))
    )
    async with opened_terminal() as (client, _):
        client.frames.put_nowait(dict(END))
        client.frames.put_nowait({"type": "ping"})
        await until(lambda: "pong" in client.types(), "the end was dealt with")
        assert "error" not in client.types()

        await devices_ws._route_device_message(
            {"type": "terminal_ended", "request_id": "e", "outcome": "ended"},
            RUNNER,
            USER.id,
            MagicMock(refresh_ttl=AsyncMock(), get_websocket=lambda _: None),
        )
        assert client.types()[-1] == "terminal_ended"


# ---------------------------------------------------------------------------
# GET /chat/sessions
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("registered", [True, False])
async def test_the_session_list_says_when_nobody_received_the_query(
    redis: StandInRedis,
    manager: RunnerWebSocketManager,
    monkeypatch: pytest.MonkeyPatch,
    registered: bool,
) -> None:
    if registered:
        manager.registry.register_runner(str(RUNNER), runner_socket())
    monkeypatch.setattr(chat_sessions, "get_redis", AsyncMock())
    monkeypatch.setattr(
        chat_sessions, "get_runner_websocket_manager", AsyncMock(return_value=manager)
    )
    found = MagicMock()
    found.scalars.return_value.first.return_value = SimpleNamespace(device_id=RUNNER)
    db: Any = SimpleNamespace(execute=AsyncMock(return_value=found))

    answer = await chat_sessions.list_chat_sessions(db=db, current_user=USER)  # type: ignore[arg-type]

    assert answer == {"sessions": [], "runner_connected": False}


@pytest.mark.parametrize("fault", ["cut off", "Redis is down"])
async def test_the_session_list_says_when_the_query_failed(
    redis: StandInRedis,
    manager: RunnerWebSocketManager,
    monkeypatch: pytest.MonkeyPatch,
    fault: str,
) -> None:
    manager.registry.register_runner(str(RUNNER), runner_socket())
    if fault == "cut off":
        manager._chat_relay._redis = MagicMock(
            publish=AsyncMock(side_effect=ConnectionError(fault))
        )
    else:
        manager._chat_relay._redis = await RedisConfig.get_send_once_client()
        redis.stop()
    monkeypatch.setattr(chat_sessions, "get_redis", AsyncMock())
    monkeypatch.setattr(
        chat_sessions, "get_runner_websocket_manager", AsyncMock(return_value=manager)
    )
    found = MagicMock()
    found.scalars.return_value.first.return_value = SimpleNamespace(device_id=RUNNER)
    db: Any = SimpleNamespace(execute=AsyncMock(return_value=found))

    answer = await chat_sessions.list_chat_sessions(db=db, current_user=USER)  # type: ignore[arg-type]

    assert answer["runner_connected"] is True
    assert answer["error"] == "Failed to query runner"
