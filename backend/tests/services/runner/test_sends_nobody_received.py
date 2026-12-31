"""A message to a runner that no subscriber received is refused, not "sent".

Only the runner's own inbound listener subscribes to these channels, and Redis
does not queue. While that listener reconnects, a publish reaches nobody.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest
import pytest_asyncio
import structlog
from fastapi import HTTPException
from redis.exceptions import ConnectionError as RedisConnectionError
from starlette.websockets import WebSocketState

from app.api.v1.endpoints import device_bridge_ws, devices
from app.config.redis_config import RedisConfig
from app.core.config import settings
from app.core.redis_pubsub import listen, release_pubsub, subscribe
from app.schemas.device import DispatchDeviceRequest
from app.services import runner_websocket_manager
from app.services.runner.command_relay import (
    RunnerCommandTimeoutError,
    RunnerNotConnectedError,
)
from app.services.runner_websocket_manager import RunnerWebSocketManager
from tests._stand_in_redis import StandInRedis, stand_in_redis

pytestmark = pytest.mark.asyncio

RUNNER = "33333333-3333-3333-3333-333333333333"
USER = SimpleNamespace(id="22222222-2222-2222-2222-222222222222")
COMMANDS = f"runner:commands:{RUNNER}"
MESSAGE = {"type": "probe", "request_id": "1"}


@pytest_asyncio.fixture
async def server(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[StandInRedis]:
    async with stand_in_redis() as running:
        monkeypatch.setattr(settings, "REDIS_ENABLED", True)
        monkeypatch.setattr(settings, "REDIS_URL", running.url)
        await RedisConfig.close()
        yield running
        running.answer_publish.set()
        await RedisConfig.close()


@pytest_asyncio.fixture
async def manager(
    server: StandInRedis, monkeypatch: pytest.MonkeyPatch
) -> RunnerWebSocketManager:
    """A manager holding a live runner socket whose subscription is away."""
    running = RunnerWebSocketManager(
        await RedisConfig.get_client(), await RedisConfig.get_subscriber_client()
    )
    monkeypatch.setattr(runner_websocket_manager, "_runner_websocket_manager", running)
    socket = MagicMock()
    socket.client_state = socket.application_state = WebSocketState.CONNECTED
    running.registry.register_runner(RUNNER, socket)
    return running


@pytest_asyncio.fixture
async def runner(server: StandInRedis) -> AsyncIterator[list[tuple[str, Any]]]:
    """What the runner's inbound listener receives. It answers every command."""
    received: list[tuple[str, Any]] = []
    commands = await RedisConfig.get_client()
    subscriber = await RedisConfig.get_subscriber_client()
    pubsub = subscriber.pubsub()
    await subscribe(
        pubsub, COMMANDS, f"runner:chat:{RUNNER}", f"runner:terminal:{RUNNER}"
    )

    async def answer() -> None:
        async for message in listen(pubsub):
            if message["type"] == "message":
                frame = json.loads(message["data"])
                received.append((message["channel"], frame))
                reply = {"request_id": frame.get("request_id"), "ok": True}
                await commands.publish(f"runner:responses:{RUNNER}", json.dumps(reply))

    listener = asyncio.create_task(answer())
    yield received
    listener.cancel()
    await asyncio.gather(listener, return_exceptions=True)
    await release_pubsub(pubsub)


Send = Callable[[RunnerWebSocketManager], Awaitable[Any]]


async def chat_was_sent(manager: RunnerWebSocketManager) -> bool:
    sent = await manager._chat_relay.try_send_chat_to_runner(RUNNER, MESSAGE)
    return sent.name == "SENT"


SENDERS = [
    pytest.param(
        lambda m: m._relay.send_command_to_runner(RUNNER, MESSAGE),
        COMMANDS,
        id="command",
    ),
    pytest.param(
        lambda m: m._relay.send_command_to_runner(
            RUNNER, MESSAGE, require_local_connection=False
        ),
        COMMANDS,
        id="command, socket elsewhere",
    ),
    pytest.param(
        chat_was_sent,
        f"runner:chat:{RUNNER}",
        id="chat",
    ),
    pytest.param(
        lambda m: m._terminal_relay.send_terminal_to_runner(RUNNER, MESSAGE),
        f"runner:terminal:{RUNNER}",
        id="terminal",
    ),
]


@pytest.mark.parametrize(("send", "channel"), SENDERS)
async def test_a_message_nobody_received_is_not_reported_as_sent(
    manager: RunnerWebSocketManager, send: Send, channel: str
) -> None:
    with structlog.testing.capture_logs() as logs:
        sent = await send(manager)

    assert sent is False
    warnings = [e for e in logs if e["event"] == "runner_send_reached_nobody"]
    assert [(e["log_level"], e["channel"]) for e in warnings] == [("warning", channel)]


@pytest.mark.parametrize(("send", "channel"), SENDERS)
async def test_a_message_the_runner_received_is_reported_as_sent(
    manager: RunnerWebSocketManager,
    runner: list[tuple[str, Any]],
    send: Send,
    channel: str,
) -> None:
    assert await send(manager) is True

    async with asyncio.timeout(3):
        while not runner:
            await asyncio.sleep(0.01)
    assert runner == [(channel, MESSAGE)]


@pytest.mark.parametrize("local", [True, False])
async def test_a_dispatch_nobody_received_fails_at_once(
    manager: RunnerWebSocketManager, local: bool
) -> None:
    async with asyncio.timeout(3):
        with pytest.raises(RunnerNotConnectedError):
            await manager.relay.dispatch_and_wait(
                RUNNER,
                {"type": "probe"},
                request_id="1",
                timeout_s=30,
                require_local_connection=local,
            )

    subscriber = await RedisConfig.get_subscriber_client()
    assert not subscriber.connection_pool._in_use_connections


@pytest.mark.parametrize("local", [True, False])
async def test_a_dispatch_the_runner_received_returns_its_answer(
    manager: RunnerWebSocketManager, runner: list[tuple[str, Any]], local: bool
) -> None:
    response = await manager.relay.dispatch_and_wait(
        RUNNER,
        {"type": "probe"},
        request_id="1",
        timeout_s=5,
        require_local_connection=local,
    )

    assert response == {"request_id": "1", "ok": True}


TRY_SENDS = pytest.mark.parametrize(
    "send",
    [
        pytest.param(
            lambda m: m._relay.try_send_command_to_runner(RUNNER, MESSAGE),
            id="command",
        ),
        pytest.param(
            lambda m: m._chat_relay.try_send_chat_to_runner(RUNNER, MESSAGE),
            id="chat",
        ),
        pytest.param(
            lambda m: m._terminal_relay.try_send_terminal_to_runner(RUNNER, MESSAGE),
            id="terminal",
        ),
    ],
)


@TRY_SENDS
async def test_a_send_tells_not_delivered_from_unknown(
    manager: RunnerWebSocketManager, send: Send
) -> None:
    """Only a message that certainly did not arrive may be sent again."""
    assert (await send(manager)).name == "NOT_CONNECTED"

    for relay in (manager._relay, manager._chat_relay, manager._terminal_relay):
        relay._redis = MagicMock(publish=AsyncMock(return_value=1))
    assert (await send(manager)).name == "SENT"

    for relay in (manager._relay, manager._chat_relay, manager._terminal_relay):
        relay._redis.publish.side_effect = ConnectionError("cut off")
    assert (await send(manager)).name == "FAILED"

    manager.registry.unregister_runner(RUNNER)
    assert (await send(manager)).name == "NOT_CONNECTED"


async def send_once_options(manager: RunnerWebSocketManager) -> dict[str, Any]:
    """Send as the running application does. Returns the options to break it with."""
    client = await RedisConfig.get_send_once_client()
    for relay in (manager._relay, manager._chat_relay, manager._terminal_relay):
        relay._redis = client
    return client.connection_pool.connection_kwargs


async def answer_too_late(
    server: StandInRedis, manager: RunnerWebSocketManager
) -> None:
    """Every PUBLISH is carried out, and its answer comes after the timeout."""
    server.answer_publish.clear()
    (await send_once_options(manager))["socket_timeout"] = 0.2


@TRY_SENDS
async def test_a_send_answered_too_late_is_not_repeated(
    server: StandInRedis, manager: RunnerWebSocketManager, send: Send
) -> None:
    await answer_too_late(server, manager)

    sent = await send(manager)

    assert len(server.published) == 1
    assert sent.name == "FAILED"


async def test_a_dispatch_answered_too_late_still_returns_the_response(
    server: StandInRedis,
    manager: RunnerWebSocketManager,
    runner: list[tuple[str, Any]],
) -> None:
    await answer_too_late(server, manager)

    response = await manager.relay.dispatch_and_wait(
        RUNNER, {"type": "probe"}, request_id="1", timeout_s=5
    )

    assert response == {"request_id": "1", "ok": True}
    assert server.published.count(COMMANDS) == 1


async def test_a_dispatch_answered_too_late_ends_in_the_ordinary_timeout(
    server: StandInRedis, manager: RunnerWebSocketManager
) -> None:
    await answer_too_late(server, manager)

    with pytest.raises(RunnerCommandTimeoutError):
        await manager.relay.dispatch_and_wait(
            RUNNER, {"type": "probe"}, request_id="1", timeout_s=1
        )

    assert server.published == [COMMANDS]


async def lose_redis(manager: RunnerWebSocketManager) -> None:
    """Every connection for a send is refused. Subscriptions still work."""
    (await send_once_options(manager))["port"] = 1


@TRY_SENDS
async def test_a_send_that_got_no_connection_says_so(
    manager: RunnerWebSocketManager, send: Send
) -> None:
    await lose_redis(manager)

    with structlog.testing.capture_logs() as logs:
        sent = await send(manager)

    assert sent.name == "REDIS_UNREACHABLE"
    assert [e["event"] for e in logs] == ["runner_send_redis_unreachable"]


async def test_a_dispatch_that_got_no_connection_does_not_wait(
    manager: RunnerWebSocketManager,
) -> None:
    await lose_redis(manager)

    async with asyncio.timeout(3):
        with pytest.raises(RedisConnectionError):
            await manager.relay.dispatch_and_wait(
                RUNNER, {"type": "probe"}, request_id="1", timeout_s=30
            )


async def test_the_dispatch_route_refuses_what_nobody_received(
    manager: RunnerWebSocketManager, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        devices.coord_device,
        "get_owned_device",
        AsyncMock(return_value={"device_id": RUNNER, "ws_session_id": 1}),
    )
    monkeypatch.setattr(manager, "is_connected_redis", AsyncMock(return_value=True))

    with pytest.raises(HTTPException) as refused:
        await devices.dispatch_to_device(
            request=MagicMock(),
            current_user=USER,  # type: ignore[arg-type]
            device_id=UUID(RUNNER),
            payload=DispatchDeviceRequest(workflow_id=UUID(RUNNER)),
        )

    assert refused.value.status_code == 503
    assert refused.value.detail["code"] == "dispatch_failed"  # type: ignore[index]


async def test_the_runner_proxy_refuses_what_nobody_received(
    manager: RunnerWebSocketManager, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        device_bridge_ws.coord_device,
        "get_device_routing",
        AsyncMock(return_value={"device_id": RUNNER, "ws_session_id": 1}),
    )
    request = SimpleNamespace(
        method="POST",
        headers={"X-Qontinui-Device-Id": RUNNER},
        cookies={},
        url=SimpleNamespace(query=""),
        state=SimpleNamespace(request_id="req"),
        body=AsyncMock(return_value=b"{}"),
    )

    async with asyncio.timeout(3):
        response = await device_bridge_ws.runner_proxy(
            request,  # type: ignore[arg-type]
            "settings/general",
            user=USER,  # type: ignore[arg-type]
        )

    assert response.status_code == 503
    refusal = json.loads(bytes(response.body))["refusal"]
    assert refusal["discriminator"] == "runner_request_not_delivered"
