"""A viewer whose send fails must not leave the session's Redis listener behind.

The failed send disconnects the viewer from inside the listener task. That used
to swallow the listener's own cancellation, so it kept its pool connection and
the next viewer got every event twice.
"""

import asyncio
from typing import Any

import pytest
from redis import asyncio as aioredis

from app.services.websocket_manager import WebSocketManager
from tests._stand_in_redis import stand_in_redis

CHANNEL = "ws:session:s"


class Viewer:
    def __init__(self, gone: bool = False) -> None:
        self.gone = gone
        self.received: list[Any] = []

    async def send_json(self, message: Any) -> None:
        if self.gone:
            raise RuntimeError("close already sent")
        self.received.append(message)


@pytest.mark.asyncio
async def test_a_failed_send_ends_the_listener_and_the_next_viewer_gets_one_copy() -> (
    None
):
    async with stand_in_redis() as server, asyncio.timeout(5):

        async def subscribers(count: int) -> None:
            while server.subscriber_count(CHANNEL) != count:
                await asyncio.sleep(0.01)

        redis = aioredis.from_url(server.url, decode_responses=True)
        manager = WebSocketManager(redis)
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
