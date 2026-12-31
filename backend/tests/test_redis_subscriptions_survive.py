"""A Redis subscription keeps delivering while it is idle and after a restart.

Subscriptions used to share the command client, whose 5 s socket timeout made an
idle one reconnect every 5 s. Redis does not queue for a subscriber that is away,
so an event published during a reconnect was lost.
"""

import ast
import asyncio
import inspect
import socket
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import pytest
import pytest_asyncio
from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api.v1.endpoints.automation_ws import websocket_monitor_endpoint
from app.api.v1.endpoints.runner_status_ws import websocket_runner_status
from app.config.redis_config import RedisConfig
from app.core import redis_pubsub
from app.core.config import settings
from app.services import runner_websocket_manager, websocket_manager
from app.services.runner.command_relay import (
    CommandRelayService,
    RunnerCommandTimeoutError,
    RunnerResponseLostError,
)
from app.services.runner.remote_terminal_relay import RemoteTerminalRelay
from app.services.runner_websocket_manager import get_runner_websocket_manager
from app.services.websocket_manager import WebSocketManager, get_websocket_manager
from tests._stand_in_redis import StandInRedis, stand_in_redis

CHANNEL = "ws:session:s"


class Viewer:
    def __init__(self) -> None:
        self.received: list[Any] = []

    async def send_json(self, message: Any) -> None:
        self.received.append(message)


async def until(condition: Callable[[], bool], what: str, seconds: float = 3) -> None:
    try:
        async with asyncio.timeout(seconds):
            while not condition():
                await asyncio.sleep(0.01)
    except TimeoutError:
        pytest.fail(f"still not true after {seconds} s: {what}")


@pytest_asyncio.fixture
async def server(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[StandInRedis]:
    async with stand_in_redis() as running:
        monkeypatch.setattr(settings, "REDIS_URL", running.url)
        await RedisConfig.close()
        yield running
        running.accept_subscribe.set()
        await RedisConfig.close()


@pytest_asyncio.fixture
async def manager(
    server: StandInRedis, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[WebSocketManager]:
    monkeypatch.setattr(websocket_manager, "_websocket_manager", None)
    running = await get_websocket_manager(await RedisConfig.get_client())
    yield running
    for listener in running.listeners.values():
        listener.cancel()
    await asyncio.gather(*running.listeners.values(), return_exceptions=True)


@pytest_asyncio.fixture
async def viewer(server: StandInRedis, manager: WebSocketManager) -> Viewer:
    page = Viewer()
    await manager.connect("s", page)  # type: ignore[arg-type]
    await until(lambda: server.subscriber_count(CHANNEL) == 1, "subscribed")
    return page


@pytest.mark.asyncio
async def test_an_event_reaches_a_subscription_that_has_been_idle(
    server: StandInRedis, viewer: Viewer
) -> None:
    # A client that reconnects when idle stays unsubscribed for as long as this holds.
    server.accept_subscribe.clear()
    await asyncio.sleep(6)

    await server.publish(CHANNEL, '{"n": 1}')
    server.accept_subscribe.set()

    await until(lambda: viewer.received == [{"n": 1}], "the event arrived")
    assert server.connections == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("dropped_handshakes", [0, 1, 3])
@pytest.mark.parametrize("idle", [False, True])
async def test_a_subscription_outlives_a_redis_restart(
    server: StandInRedis, viewer: Viewer, dropped_handshakes: int, idle: bool
) -> None:
    if idle:
        # What more than one health-check interval without a message amounts to.
        subscriber = await RedisConfig.get_subscriber_client()
        for connection in subscriber.connection_pool._in_use_connections:
            connection.next_health_check = 0
    server.stop()
    # Long enough for several refused reconnects.
    await asyncio.sleep(1)
    server.drop_next = dropped_handshakes
    await server.start()
    await until(
        lambda: server.subscriber_count(CHANNEL) == 1, "subscribed again", seconds=9
    )

    await server.publish(CHANNEL, '{"n": 1}')

    await until(lambda: viewer.received == [{"n": 1}], "the event arrived")


@pytest.mark.asyncio
async def test_a_subscription_outlives_a_reconnect_that_redis_never_answers(
    server: StandInRedis, viewer: Viewer, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(redis_pubsub, "HANDSHAKE_TIMEOUT_SECONDS", 0.2)
    server.stop()
    server.ignore_next = 2
    await server.start()
    await until(
        lambda: server.subscriber_count(CHANNEL) == 1, "subscribed again", seconds=9
    )

    await server.publish(CHANNEL, '{"n": 1}')

    await until(lambda: viewer.received == [{"n": 1}], "the event arrived")
    assert server.ignore_next == 0


@pytest.mark.asyncio
async def test_closing_the_clients_ends_open_subscriptions(
    server: StandInRedis, manager: WebSocketManager, viewer: Viewer
) -> None:
    listener = manager.listeners["s"]

    await RedisConfig.close()

    await until(listener.done, "the listener ended")
    assert listener.exception() is None
    await until(lambda: server.subscriber_count(CHANNEL) == 0, "unsubscribed")


@pytest.mark.asyncio
@pytest.mark.parametrize("subscribed", [True, False])
async def test_closing_the_clients_while_redis_is_away_ends_a_listener(
    server: StandInRedis, manager: WebSocketManager, subscribed: bool
) -> None:
    if not subscribed:
        server.stop()
    await manager.connect("s", Viewer())  # type: ignore[arg-type]
    if subscribed:
        await until(lambda: server.subscriber_count(CHANNEL) == 1, "subscribed")
        server.stop()
    await asyncio.sleep(0.5)
    listener = manager.listeners["s"]
    assert not listener.done()

    await RedisConfig.close()

    await until(listener.done, "the listener ended", seconds=6)
    assert listener.exception() is None


@pytest.mark.asyncio
async def test_commands_work_with_more_subscriptions_than_the_command_pool_holds(
    server: StandInRedis,
) -> None:
    commands = await RedisConfig.get_client()
    subscriber = await RedisConfig.get_subscriber_client()
    pubsubs = [
        subscriber.pubsub() for _ in range(commands.connection_pool.max_connections + 1)
    ]
    for number, pubsub in enumerate(pubsubs):
        await redis_pubsub.subscribe(pubsub, f"channel-{number}")

    assert await commands.ping()

    for pubsub in pubsubs:
        await redis_pubsub.release_pubsub(pubsub)


@pytest.mark.asyncio
@pytest.mark.parametrize("redis_up", [True, False])
async def test_a_first_subscribe_is_bounded(
    server: StandInRedis, monkeypatch: pytest.MonkeyPatch, redis_up: bool
) -> None:
    """``redis_up`` is the control: the bound does not refuse a working one."""
    monkeypatch.setattr(redis_pubsub, "SUBSCRIBE_TIMEOUT_SECONDS", 0.5)
    if not redis_up:
        server.stop()
    pubsub = (await RedisConfig.get_subscriber_client()).pubsub()

    if redis_up:
        await redis_pubsub.subscribe(pubsub, "events")
    else:
        with pytest.raises(TimeoutError, match="not done after 0.5 s"):
            await redis_pubsub.subscribe(pubsub, "events")

    await redis_pubsub.release_pubsub(pubsub)


@pytest.mark.asyncio
async def test_a_dispatch_times_out_while_redis_is_away(server: StandInRedis) -> None:
    server.stop()
    subscriber = await RedisConfig.get_subscriber_client()
    relay = CommandRelayService(
        await RedisConfig.get_client(), subscriber, registry=MagicMock()
    )

    async with asyncio.timeout(3):
        with pytest.raises(RunnerCommandTimeoutError):
            await relay.dispatch_and_wait("r", {}, request_id="1", timeout_s=0.5)

    assert not subscriber.connection_pool._in_use_connections


@pytest.mark.asyncio
async def test_a_stuck_dispatch_does_not_hold_up_other_subscriptions(
    server: StandInRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A subscribe connects under the pool's lock, however long the dispatch may run."""
    monkeypatch.setattr(redis_pubsub, "SUBSCRIBE_TIMEOUT_SECONDS", 0.5)
    server.stop()
    relay = CommandRelayService(
        await RedisConfig.get_client(),
        await RedisConfig.get_subscriber_client(),
        registry=MagicMock(),
    )

    async with asyncio.timeout(3):
        with pytest.raises(RunnerCommandTimeoutError):
            await relay.dispatch_and_wait("r", {}, request_id="1", timeout_s=1800)


@pytest.mark.asyncio
@pytest.mark.parametrize("unanswered", [0, 1])
async def test_a_dispatch_fails_at_once_when_its_subscription_reconnected(
    server: StandInRedis, monkeypatch: pytest.MonkeyPatch, unanswered: int
) -> None:
    monkeypatch.setattr(redis_pubsub, "HANDSHAKE_TIMEOUT_SECONDS", 0.2)
    relay = CommandRelayService(
        await RedisConfig.get_client(),
        await RedisConfig.get_subscriber_client(),
        registry=MagicMock(),
    )
    # A dispatch waits only if something received it.
    runner = (await RedisConfig.get_subscriber_client()).pubsub()
    await redis_pubsub.subscribe(runner, "runner:commands:r")
    dispatch = asyncio.create_task(
        relay.dispatch_and_wait("r", {}, request_id="1", timeout_s=30)
    )
    await until(
        lambda: server.subscriber_count("runner:responses:r") == 1, "subscribed"
    )
    await asyncio.sleep(0.2)
    assert not dispatch.done()

    server.stop()
    server.ignore_next = unanswered
    await server.start()

    async with asyncio.timeout(5):
        with pytest.raises(
            RunnerResponseLostError, match="response may be lost"
        ) as lost:
            await dispatch
    # What makes the HTTP callers answer 504 rather than 500.
    assert isinstance(lost.value, RunnerCommandTimeoutError)
    await redis_pubsub.release_pubsub(runner)


def test_the_automation_monitor_is_refused_when_redis_is_disabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "REDIS_ENABLED", False)
    app = FastAPI()
    app.add_api_websocket_route("/ws/{session_id}", websocket_monitor_endpoint)

    with pytest.raises(WebSocketDisconnect) as refused:
        with TestClient(app).websocket_connect("/ws/s-1"):
            pass

    assert refused.value.reason == "Automation monitor requires Redis."


@pytest.mark.asyncio
async def test_the_subscriber_client_reconnects_forever_and_notices_a_dead_peer() -> (
    None
):
    subscriber = await RedisConfig.get_subscriber_client()
    options = subscriber.connection_pool.connection_kwargs
    retry = options["retry"]
    assert options["socket_timeout"] is None
    assert options["socket_keepalive"] is True
    if hasattr(socket, "TCP_KEEPIDLE"):
        assert options["socket_keepalive_options"][socket.TCP_KEEPIDLE] == 30

    assert retry._retries == -1
    assert [retry._backoff.compute(n) for n in (1, 2, 6, 100_000)] == [0.2, 0.4, 5, 5]
    await RedisConfig.close()


def test_every_subscription_comes_from_the_subscriber_client() -> None:
    app = Path(redis_pubsub.__file__).parents[1]
    receivers = {
        f"{path.relative_to(app)}:{node.lineno}": ast.unparse(node.func.value)
        for path in app.rglob("*.py")
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "pubsub"
    }

    assert receivers
    # Naming only. The test below checks which client those names hold.
    wrong = {
        where: receiver
        for where, receiver in receivers.items()
        if receiver.rsplit(".", 1)[-1] not in ("subscriber", "_subscriber")
    }
    assert not wrong, "use RedisConfig.get_subscriber_client(), in a `subscriber`"


def test_subscribing_and_listening_go_through_the_shared_helpers() -> None:
    """A bare ``subscribe`` is unbounded, and a bare ``listen`` can end early."""
    app = Path(redis_pubsub.__file__).parents[1]
    bare = [
        f"{path.relative_to(app)}:{node.lineno}"
        for path in app.rglob("*.py")
        if path != Path(redis_pubsub.__file__)
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.Call)
        and ast.unparse(node.func) in ("pubsub.subscribe", "pubsub.listen")
    ]

    assert bare == []


@pytest.mark.asyncio
async def test_each_subscribing_service_gets_the_subscriber_client(
    server: StandInRedis, manager: WebSocketManager, monkeypatch: pytest.MonkeyPatch
) -> None:
    commands = await RedisConfig.get_client()
    subscriber = await RedisConfig.get_subscriber_client()
    send_once = await RedisConfig.get_send_once_client()
    assert len({commands, subscriber, send_once}) == 3
    monkeypatch.setattr(runner_websocket_manager, "_runner_websocket_manager", None)
    runners = await get_runner_websocket_manager(commands)

    assert (manager.redis, manager.subscriber) == (commands, subscriber)
    assert (runners._redis, runners._subscriber) == (commands, subscriber)
    for relay in (runners._relay, runners._chat_relay, runners._terminal_relay):
        assert (relay._redis, relay._subscriber) == (send_once, subscriber)
    assert await RemoteTerminalRelay()._get_subscriber() is subscriber
    dependency = inspect.signature(websocket_runner_status).parameters["subscriber"]
    assert await dependency.default.dependency() is subscriber
