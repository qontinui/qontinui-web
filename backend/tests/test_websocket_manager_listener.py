"""A viewer whose send fails must not leave the session's Redis listener behind.

The failed send disconnects the viewer from inside the listener task. That used
to swallow the listener's own cancellation, so it kept its pool connection and
the next viewer got every event twice.
"""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from redis import asyncio as aioredis

from app.services.websocket_manager import WebSocketManager
from tests._stand_in_redis import stand_in_redis

CHANNEL = "ws:session:s"


class Viewer:
    def __init__(self, gone: bool = False) -> None:
        self.on_send: Callable[[], Awaitable[None]] | None = None
        self.gone = gone
        self.received: list[Any] = []

    async def send_json(self, message: Any) -> None:
        if self.gone:
            raise RuntimeError("close already sent")
        self.received.append(message)
        if self.on_send:
            await self.on_send()


@pytest.mark.asyncio
async def test_a_failed_send_ends_the_listener_and_the_next_viewer_gets_one_copy() -> (
    None
):
    async with stand_in_redis() as server, asyncio.timeout(5):

        async def subscribers(count: int) -> None:
            while server.subscriber_count(CHANNEL) != count:
                await asyncio.sleep(0.01)

        redis = aioredis.from_url(server.url, decode_responses=True)
        manager = WebSocketManager(redis, redis)
        await manager.connect("s", Viewer(gone=True))  # type: ignore[arg-type]
        await subscribers(1)

        await server.publish(CHANNEL, '{"n": 1}')
        await subscribers(0)
        assert not redis.connection_pool._in_use_connections

        viewer = Viewer()
        await manager.connect("s", viewer)  # type: ignore[arg-type]
        await subscribers(1)
        await server.publish(CHANNEL, '{"n": 2}')
        while not viewer.received:
            await asyncio.sleep(0.01)
        await manager.disconnect("s", viewer)  # type: ignore[arg-type]

        assert viewer.received == [{"n": 2}]
        await subscribers(0)
        await redis.aclose()


@pytest.mark.asyncio
async def test_a_viewer_joining_during_a_send_breaks_nothing() -> None:
    manager = WebSocketManager(MagicMock(), MagicMock())
    viewers = [Viewer(), Viewer()]
    manager.connections["s"] = set(viewers)  # type: ignore[arg-type]

    async def another_joins() -> None:
        manager.connections["s"].add(Viewer())  # type: ignore[arg-type]

    for viewer in viewers:
        viewer.on_send = another_joins

    sent = await manager._send_to_local_connections("s", {"n": 1})

    assert sent == 2
    assert [viewer.received for viewer in viewers] == [[{"n": 1}]] * 2


@pytest.mark.asyncio
async def test_viewers_get_events_after_the_subscription_first_failed() -> None:
    async with stand_in_redis() as server, asyncio.timeout(5):
        redis = aioredis.from_url(server.url, decode_responses=True)
        subscriber = MagicMock()
        failed = MagicMock()
        failed.subscribe = AsyncMock(side_effect=ConnectionError("redis is away"))
        releasing, released = asyncio.Event(), asyncio.Event()

        async def slow_release() -> None:
            releasing.set()
            await released.wait()

        failed.aclose = slow_release
        subscriber.pubsub.side_effect = [failed, redis.pubsub()]
        manager = WebSocketManager(redis, subscriber)
        waiting, joining = Viewer(), Viewer()

        await manager.connect("s", waiting)  # type: ignore[arg-type]
        listener = manager.listeners["s"]
        await releasing.wait()
        await manager.connect("s", joining)  # type: ignore[arg-type]
        released.set()
        while server.subscriber_count(CHANNEL) != 1:
            await asyncio.sleep(0.01)
        await server.publish(CHANNEL, '{"n": 1}')
        while not (waiting.received and joining.received):
            await asyncio.sleep(0.01)

        assert waiting.received == joining.received == [{"n": 1}]
        assert manager.listeners["s"] is listener
        await manager.disconnect("s", waiting)  # type: ignore[arg-type]
        await manager.disconnect("s", joining)  # type: ignore[arg-type]
        assert listener.done()
        await redis.aclose()
