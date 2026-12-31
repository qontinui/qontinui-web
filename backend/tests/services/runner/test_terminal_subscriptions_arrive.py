"""The runner counts every terminal viewer in and out, also across a Redis restart.

It forwards terminal output while its count is above zero. A lost
``terminal_subscribe`` leaves a viewer without output; a lost
``terminal_unsubscribe`` leaves the output switched on until the runner restarts
or its web-integration settings are saved, which start the count again.
"""

import asyncio
import time
from collections.abc import AsyncIterator, Callable
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

import pytest
import pytest_asyncio
from starlette.websockets import WebSocketState

from app.config.redis_config import RedisConfig
from app.core.config import settings
from app.services import runner_websocket_manager
from app.services.runner import remote_terminal_relay
from app.services.runner.remote_terminal_relay import RemoteTerminalRelay
from app.services.runner_websocket_manager import (
    RunnerWebSocketManager,
    get_runner_websocket_manager,
)
from tests._stand_in_redis import StandInRedis, stand_in_redis

pytestmark = pytest.mark.asyncio

RUNNER = str(uuid4())
USER = uuid4()
SOURCE = str(uuid4())
COMMANDS = f"runner:commands:{RUNNER}"


def socket() -> Any:
    made = MagicMock(send_json=AsyncMock(), close=AsyncMock())
    made.client_state = made.application_state = WebSocketState.CONNECTED
    return made


async def until(condition: Callable[[], bool], what: str) -> None:
    # The subscriber waits up to 5 s between its attempts to reconnect.
    try:
        async with asyncio.timeout(10):
            while not condition():
                await asyncio.sleep(0.01)
    except TimeoutError:
        pytest.fail(f"still not true after 10 s: {what}")


class Runner:
    """A registered runner, whose subscription the test can keep away."""

    def __init__(self, redis: StandInRedis, manager: RunnerWebSocketManager) -> None:
        self.redis = redis
        self.manager = manager
        self.socket = socket()

    def received(self) -> list[str]:
        """What arrived, without the session list asked for a counted phone."""
        types = [call.args[0]["type"] for call in self.socket.send_json.await_args_list]
        return [kind for kind in types if kind != "terminal_list"]

    async def connect(self) -> None:
        await self.manager.register(RUNNER, self.socket, USER)
        await self.is_back()

    async def is_back(self) -> None:
        self.redis.accept_subscribe.set()
        await until(
            lambda: self.redis.subscriber_count(COMMANDS) == 1, "runner subscribed"
        )

    async def goes_away(self) -> None:
        self.redis.accept_subscribe.clear()
        self.redis.stop()
        await self.redis.start()


@pytest_asyncio.fixture
async def runner(monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Runner]:
    async with stand_in_redis() as redis:
        monkeypatch.setattr(settings, "REDIS_URL", redis.url)
        await RedisConfig.close()
        monkeypatch.setattr(runner_websocket_manager, "_runner_websocket_manager", None)
        manager = await get_runner_websocket_manager(await RedisConfig.get_client())
        made = Runner(redis, manager)
        await made.connect()
        try:
            yield made
        finally:
            redis.accept_subscribe.set()
            await manager.unregister(RUNNER, USER)
            await RedisConfig.close()


async def test_a_viewer_that_connects_while_the_runner_is_away_is_counted(
    runner: Runner,
) -> None:
    viewer = socket()
    await runner.goes_away()

    assert await runner.manager.connect_mobile_terminal(RUNNER, viewer, USER) is True
    assert runner.received() == []
    await runner.is_back()
    await until(lambda: runner.received() != [], "the subscribe arrived")

    assert runner.received() == ["terminal_subscribe"]
    await runner.manager.disconnect_mobile_terminal(RUNNER, viewer)
    await until(lambda: len(runner.received()) > 1, "the unsubscribe arrived")
    assert runner.received() == ["terminal_subscribe", "terminal_unsubscribe"]


async def test_a_viewer_that_leaves_while_the_runner_is_away_is_counted_out(
    runner: Runner,
) -> None:
    viewer = socket()
    await runner.manager.connect_mobile_terminal(RUNNER, viewer, USER)
    await until(lambda: runner.received() != [], "the subscribe arrived")

    await runner.goes_away()
    await runner.manager.disconnect_mobile_terminal(RUNNER, viewer)
    await runner.is_back()
    await until(lambda: len(runner.received()) > 1, "the unsubscribe arrived")

    assert runner.received() == ["terminal_subscribe", "terminal_unsubscribe"]


async def test_a_viewer_that_comes_or_goes_while_redis_is_down_is_counted_later(
    runner: Runner,
) -> None:
    viewer = socket()
    runner.redis.stop()

    assert await runner.manager.connect_mobile_terminal(RUNNER, viewer, USER) is True
    await runner.redis.start()
    await until(lambda: runner.received() != [], "the subscribe arrived")
    assert runner.received() == ["terminal_subscribe"]

    runner.redis.stop()
    # A send on a connection not yet seen to be cut would be an unknown one.
    await asyncio.sleep(0.1)
    await runner.manager.disconnect_mobile_terminal(RUNNER, viewer)
    await runner.redis.start()
    await until(lambda: len(runner.received()) > 1, "the unsubscribe arrived")
    assert runner.received() == ["terminal_subscribe", "terminal_unsubscribe"]


async def test_a_viewer_from_before_the_runner_connected_again_is_not_counted_out(
    runner: Runner,
) -> None:
    """The runner may count from zero again, and then counts only the later viewer."""
    earlier, later = socket(), socket()
    await runner.manager.connect_mobile_terminal(RUNNER, earlier, USER)
    await until(lambda: runner.received() != [], "the earlier viewer was counted")
    runner.socket = socket()
    await runner.connect()
    await runner.manager.connect_mobile_terminal(RUNNER, later, USER)
    await until(lambda: runner.received() != [], "the later viewer was counted")

    await runner.manager.disconnect_mobile_terminal(RUNNER, earlier)
    # Messages keep their order, so this one arrives after any for the earlier.
    await runner.manager.send_terminal(RUNNER, {"type": "marker"})
    await until(lambda: "marker" in runner.received(), "the marker arrived")

    assert runner.received() == ["terminal_subscribe", "marker"]
    await runner.manager.disconnect_mobile_terminal(RUNNER, later)
    await until(lambda: len(runner.received()) > 2, "the later viewer was counted out")
    assert runner.received()[2:] == ["terminal_unsubscribe"]


async def test_a_viewer_that_came_and_went_unnoticed_is_never_counted(
    runner: Runner,
) -> None:
    passing, staying = socket(), socket()
    await runner.goes_away()
    await runner.manager.connect_mobile_terminal(RUNNER, passing, USER)
    await runner.manager.connect_mobile_terminal(RUNNER, staying, USER)
    await runner.manager.disconnect_mobile_terminal(RUNNER, passing)
    await runner.is_back()

    # Both retries started together, so the one that stayed marks the time.
    await until(lambda: runner.received() != [], "the other viewer was counted")
    await asyncio.sleep(0.2)
    assert runner.received() == ["terminal_subscribe"]
    await runner.manager.disconnect_mobile_terminal(RUNNER, staying)


async def test_a_viewer_that_connects_before_the_runner_is_counted(
    runner: Runner,
) -> None:
    viewer = socket()
    await runner.manager.unregister(RUNNER, USER)

    assert await runner.manager.connect_mobile_terminal(RUNNER, viewer, USER) is False
    await runner.connect()
    await until(lambda: runner.received() != [], "the subscribe arrived")

    assert runner.received() == ["terminal_subscribe"]
    await runner.manager.disconnect_mobile_terminal(RUNNER, viewer)


async def attach(relay: RemoteTerminalRelay, runner: Runner, source: Any) -> None:
    claims = {
        "sub_type": "attach_grant",
        "device_id": SOURCE,
        "attach": {"target_device_id": RUNNER, "target_session_id": str(uuid4())},
        "exp": int(time.time()) + 900,
        "jti": str(uuid4()),
    }
    with patch.object(
        remote_terminal_relay.coord_jwks_client,
        "verify_token",
        AsyncMock(return_value=claims),
    ):
        await relay.handle_source_frame(
            {"type": "remote_terminal_attach", "request_id": "1", "grant": "jwt"},
            SOURCE,
            runner.manager,
            source,
        )


@pytest_asyncio.fixture
async def relay(runner: Runner) -> RemoteTerminalRelay:
    return RemoteTerminalRelay(
        await RedisConfig.get_client(), await RedisConfig.get_subscriber_client()
    )


async def test_a_remote_source_is_counted_before_it_attaches(
    runner: Runner, relay: RemoteTerminalRelay
) -> None:
    source = socket()
    await attach(relay, runner, source)
    await until(lambda: len(runner.received()) == 2, "the attach arrived")

    assert runner.received() == ["terminal_subscribe", "terminal_attach"]
    await relay.release_source(source)


async def test_a_remote_source_that_leaves_while_the_runner_is_away_is_counted_out(
    runner: Runner, relay: RemoteTerminalRelay
) -> None:
    source = socket()
    await attach(relay, runner, source)
    await until(lambda: len(runner.received()) == 2, "the attach arrived")

    await runner.goes_away()
    await relay.release_source(source)
    await runner.is_back()
    await until(lambda: len(runner.received()) > 2, "the unsubscribe arrived")

    assert runner.received()[2:] == ["terminal_unsubscribe"]
