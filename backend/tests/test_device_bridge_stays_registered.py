"""A phone on the device bridge stays registered for as long as it is connected.

Its Redis key is what makes it listed and reachable. The key was written once, at
connect, so an empty Redis restart or one hour on the clock lost the phone while
its socket stayed open.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from starlette.websockets import WebSocket
from structlog.testing import capture_logs

from app.api.v1.endpoints import device_bridge_ws
from app.config.redis_config import RedisConfig
from app.services.device_bridge_service import DeviceBridgeService
from tests._stand_in_redis import StandInRedis, stand_in_redis

KEY = "device_bridge:user:phone"
TO_PHONE = "device_bridge:to_device:user:phone"
TO_RUNNER = "device_bridge:to_runner:user:phone"
REGISTER = {
    "type": "device_register",
    "device_id": "phone",
    "app_id": "io.qontinui.mobile",
    "platform": "android",
    "display_name": "Pixel",
    "ui_bridge_version": "1.2.3",
}


class Peer:
    """The client half of one bridge socket."""

    handler: asyncio.Task[None]

    def __init__(self) -> None:
        self._to_server: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.received: list[dict[str, Any]] = []
        self.close_code: int | None = None
        self._to_server.put_nowait({"type": "websocket.connect"})
        scope = {
            "type": "websocket",
            "path": "/",
            "headers": [],
            "query_string": b"token=t",
        }
        self.socket = WebSocket(scope, receive=self._to_server.get, send=self._on_send)

    async def _on_send(self, message: Any) -> None:
        if message["type"] == "websocket.send":
            self.received.append(json.loads(message["text"]))
        elif message["type"] == "websocket.close" and self.close_code is None:
            self.close_code = message["code"]
            self.leave()

    def types(self) -> list[str]:
        return [message["type"] for message in self.received]

    def say(self, message: dict[str, Any]) -> None:
        self._to_server.put_nowait(
            {"type": "websocket.receive", "text": json.dumps(message)}
        )

    def leave(self) -> None:
        self._to_server.put_nowait({"type": "websocket.disconnect", "code": 1001})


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
        monkeypatch.setattr(device_bridge_ws.settings, "REDIS_URL", server.url)
        monkeypatch.setattr(device_bridge_ws.settings, "REDIS_ENABLED", True)
        monkeypatch.setattr(
            device_bridge_ws,
            "get_current_user_from_ws",
            AsyncMock(return_value=SimpleNamespace(id="user")),
        )
        await RedisConfig.close()
        try:
            yield server
        finally:
            await RedisConfig.close()


@pytest_asyncio.fixture
async def phone(redis: StandInRedis) -> AsyncIterator[Peer]:
    peer = Peer()
    peer.say(REGISTER)
    peer.handler = asyncio.create_task(
        device_bridge_ws.device_bridge_device_endpoint(peer.socket)
    )
    await until(lambda: redis.subscriber_count(TO_PHONE) == 1, "phone subscribed")
    yield peer
    peer.leave()
    async with asyncio.timeout(10):
        await peer.handler


async def restart_empty(redis: StandInRedis) -> None:
    redis.stop()
    assert KEY not in redis.keys
    await redis.start()


@pytest.mark.asyncio
async def test_a_phone_is_registered_again_when_redis_restarts_empty(
    redis: StandInRedis, phone: Peer
) -> None:
    before = json.loads(redis.keys[KEY])
    assert before["display_name"] == "Pixel"

    await restart_empty(redis)
    await until(lambda: KEY in redis.keys, "the phone is registered again")

    # The same connection, so also the same session and start time.
    assert json.loads(redis.keys[KEY]) == before
    assert phone.close_code is None
    await until(lambda: redis.subscriber_count(TO_PHONE) == 1, "subscribed again")
    await redis.publish(TO_PHONE, '{"type": "tunnel_request"}')
    await until(lambda: "tunnel_request" in phone.types(), "requests still arrive")


@pytest.mark.asyncio
async def test_a_phone_that_cannot_be_registered_again_is_told_to_reconnect(
    redis: StandInRedis, phone: Peer, monkeypatch: pytest.MonkeyPatch
) -> None:
    register = AsyncMock(side_effect=ConnectionError("redis is away again"))
    monkeypatch.setattr(DeviceBridgeService, "renew_device", register)

    await restart_empty(redis)
    await until(phone.handler.done, "the endpoint returned")

    assert phone.close_code == 1012
    register.assert_awaited_once()


@pytest.mark.asyncio
async def test_a_connected_phone_outlives_its_keys_expiry(
    redis: StandInRedis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(device_bridge_ws, "DEVICE_REFRESH_SECONDS", 0.02, raising=False)
    peer = Peer()
    peer.say(REGISTER)
    peer.handler = asyncio.create_task(
        device_bridge_ws.device_bridge_device_endpoint(peer.socket)
    )
    try:
        await until(lambda: redis.subscriber_count(TO_PHONE) == 1, "phone subscribed")
        for _ in range(2):
            expired = redis.keys.pop(KEY)
            await until(lambda: KEY in redis.keys, "the registration was refreshed")
            assert redis.keys[KEY] == expired
    finally:
        peer.leave()
        async with asyncio.timeout(10):
            await peer.handler

    assert KEY not in redis.keys
    await asyncio.sleep(0.1)
    assert KEY not in redis.keys, "a refresh ran after the phone had left"


@pytest.mark.asyncio
async def test_an_old_socket_leaving_does_not_unregister_the_reconnected_phone(
    redis: StandInRedis, phone: Peer
) -> None:
    again = Peer()
    again.say(REGISTER)
    again.handler = asyncio.create_task(
        device_bridge_ws.device_bridge_device_endpoint(again.socket)
    )
    await until(lambda: redis.subscriber_count(TO_PHONE) == 2, "phone reconnected")
    current = redis.keys[KEY]

    phone.leave()
    await until(phone.handler.done, "the old socket's endpoint returned")
    assert redis.keys.get(KEY) == current

    again.leave()
    await until(again.handler.done, "the new socket's endpoint returned")
    assert KEY not in redis.keys


def connection(ws_id: str, second: int) -> dict[str, str]:
    return {"ws_id": ws_id, "connected_at": f"2026-12-31T00:00:0{second}+00:00"}


@pytest.mark.asyncio
async def test_a_renewal_does_not_replace_a_newer_connection(
    redis: StandInRedis,
) -> None:
    service = DeviceBridgeService(await RedisConfig.get_client())
    await service.register_device("user", "phone", connection("new", 2))

    await service.renew_device("user", "phone", connection("old", 1))
    assert json.loads(redis.keys[KEY])["ws_id"] == "new"

    # The older one may have got there first after an empty restart.
    await service.register_device("user", "phone", connection("old", 1))
    await service.renew_device("user", "phone", connection("new", 2))
    assert json.loads(redis.keys[KEY])["ws_id"] == "new"


@pytest.mark.asyncio
async def test_a_phone_reconnecting_during_the_teardown_stays_registered(
    redis: StandInRedis,
) -> None:
    service = DeviceBridgeService(await RedisConfig.get_client())
    await service.register_device("user", "phone", connection("old", 1))
    newer = json.dumps(connection("new", 2))
    redis.before_exec = lambda: redis.keys.update({KEY: newer})

    await service.unregister_device("user", "phone", "old")

    assert redis.before_exec is None, "the removal did not use a transaction"
    assert redis.keys.get(KEY) == newer


@pytest.mark.asyncio
async def test_a_heartbeat_registers_a_phone_whose_key_is_gone(
    redis: StandInRedis, phone: Peer
) -> None:
    before = redis.keys.pop(KEY)

    phone.say({"type": "heartbeat"})
    await until(lambda: "heartbeat_ack" in phone.types(), "the heartbeat was answered")

    assert redis.keys.get(KEY) == before


@pytest.mark.asyncio
async def test_a_tunnel_stays_open_and_logs_the_reconnect(redis: StandInRedis) -> None:
    redis.keys[KEY] = json.dumps({"display_name": "Pixel"})
    runner = Peer()
    with capture_logs() as logs:
        runner.handler = asyncio.create_task(
            device_bridge_ws.device_bridge_tunnel_endpoint(runner.socket, "phone")
        )
        await until(lambda: redis.subscriber_count(TO_RUNNER) == 1, "subscribed")
        await restart_empty(redis)
        await until(lambda: redis.subscriber_count(TO_RUNNER) == 1, "subscribed again")
        await redis.publish(TO_RUNNER, '{"type": "tunnel_response"}')
        await until(lambda: "tunnel_response" in runner.types(), "responses arrive")
        assert runner.close_code is None
        runner.leave()
        async with asyncio.timeout(10):
            await runner.handler

    reconnects = [
        entry["log_level"]
        for entry in logs
        if entry["event"] == "device_bridge_tunnel_redis_reconnected"
    ]
    assert reconnects == ["warning"]
