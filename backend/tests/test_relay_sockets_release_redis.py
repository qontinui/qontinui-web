"""The other relay sockets give their Redis connection back when they end."""

import asyncio
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
import pytest_asyncio
from fastapi import WebSocketDisconnect
from redis import asyncio as aioredis

from app.api.v1.endpoints import device_bridge_ws
from app.config.redis_config import RedisConfig
from app.services.runner.chat_relay import ChatRelayService
from app.services.runner.command_relay import CommandRelayService
from app.services.runner.terminal_relay import TerminalRelayService
from tests._stand_in_redis import StandInRedis, stand_in_redis


@pytest_asyncio.fixture
async def server() -> AsyncIterator[StandInRedis]:
    async with stand_in_redis() as running:
        yield running


@pytest_asyncio.fixture
async def subscriber(server: StandInRedis) -> AsyncIterator[aioredis.Redis]:
    client = aioredis.from_url(server.url, decode_responses=True)
    yield client
    await client.aclose()


def taken(redis: aioredis.Redis) -> int:
    return len(redis.connection_pool._in_use_connections)


async def subscribed(server: StandInRedis, channel: str) -> None:
    async with asyncio.timeout(3):
        while server.subscriber_count(channel) != 1:
            await asyncio.sleep(0.01)


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", ["send fails", "cancelled"])
@pytest.mark.parametrize(
    ("service", "channel"),
    [
        (CommandRelayService, "runner:responses:r"),
        (ChatRelayService, "runner:chat_response:r"),
        (TerminalRelayService, "runner:terminal_response:r"),
    ],
)
async def test_a_response_listener_returns_its_connection(
    server: StandInRedis,
    subscriber: aioredis.Redis,
    service: Any,
    channel: str,
    ending: str,
) -> None:
    page = MagicMock(close=AsyncMock())
    page.send_json = AsyncMock(side_effect=RuntimeError("close already sent"))
    relay = service(MagicMock(), subscriber, MagicMock())
    listener = asyncio.create_task(relay._listen_for_responses("r", page, "key"))
    await subscribed(server, channel)
    assert taken(subscriber) == 1

    if ending == "cancelled":
        listener.cancel()
    else:
        await server.publish(channel, "{}")
    async with asyncio.timeout(3):
        await asyncio.gather(listener, return_exceptions=True)

    assert taken(subscriber) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("side", ["device", "tunnel"])
async def test_a_device_bridge_socket_returns_its_connection(
    server: StandInRedis,
    subscriber: aioredis.Redis,
    monkeypatch: pytest.MonkeyPatch,
    side: str,
) -> None:
    service = AsyncMock()
    service.get_device.return_value = {}
    service.register_device.return_value = "session"
    service.device_channel = service.runner_channel = lambda *_: "bridge"
    monkeypatch.setattr(device_bridge_ws, "DeviceBridgeService", lambda _: service)
    monkeypatch.setattr(device_bridge_ws, "get_redis", AsyncMock())
    monkeypatch.setattr(device_bridge_ws, "accept_ws", AsyncMock())
    monkeypatch.setattr(
        device_bridge_ws, "resolve_ws_bearer", lambda _: ("token", "query")
    )
    monkeypatch.setattr(
        device_bridge_ws,
        "get_current_user_from_ws",
        AsyncMock(return_value=SimpleNamespace(id="user")),
    )
    monkeypatch.setattr(device_bridge_ws.settings, "REDIS_ENABLED", True)
    monkeypatch.setattr(RedisConfig, "_subscriber_client", subscriber)

    frames: asyncio.Queue[Any] = asyncio.Queue()

    async def receive_json() -> Any:
        frame = await frames.get()
        if isinstance(frame, Exception):
            raise frame
        return frame

    socket = AsyncMock()
    socket.receive_json = receive_json
    if side == "device":
        frames.put_nowait({"type": "device_register", "device_id": "d"})
        handler = device_bridge_ws.device_bridge_device_endpoint(socket)
    else:
        handler = device_bridge_ws.device_bridge_tunnel_endpoint(socket, "d")
    running = asyncio.create_task(handler)
    await subscribed(server, "bridge")
    assert taken(subscriber) == 1

    frames.put_nowait(WebSocketDisconnect(code=1006))
    async with asyncio.timeout(3):
        await running

    assert taken(subscriber) == 0
