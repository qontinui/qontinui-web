"""``ReconnectWatch`` reports each Redis reconnect of a subscription once."""

import asyncio

import pytest

from app.config.redis_config import RedisConfig
from app.core.config import settings
from app.core.redis_pubsub import ReconnectWatch, listen, release_pubsub, subscribe
from tests._stand_in_redis import stand_in_redis

CHANNELS = ("a", "b", "c")


def confirmation(channel: str) -> dict[str, object]:
    return {"type": "subscribe", "channel": channel, "data": 1}


def test_three_channels_and_two_reconnects_make_two_reports() -> None:
    watch = ReconnectWatch()

    reports = [
        [watch.reconnected(confirmation(channel)) for channel in CHANNELS]
        for _ in range(3)
    ]

    assert reports == [
        [False, False, False],
        [True, False, False],
        [True, False, False],
    ]


@pytest.mark.parametrize("kind", ["message", "pong", "unsubscribe"])
def test_only_a_confirmation_counts(kind: str) -> None:
    watch = ReconnectWatch()
    watch.reconnected(confirmation("a"))

    assert not watch.reconnected({"type": kind, "channel": "a", "data": "1"})


@pytest.mark.asyncio
async def test_the_real_client_reports_each_restart_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with stand_in_redis() as server:
        monkeypatch.setattr(settings, "REDIS_URL", server.url)
        await RedisConfig.close()
        pubsub = (await RedisConfig.get_subscriber_client()).pubsub()
        await subscribe(pubsub, *CHANNELS)
        watch = ReconnectWatch()
        reports: list[bool] = []

        async def read() -> None:
            async for message in listen(pubsub):
                reports.append(watch.reconnected(message))

        reader = asyncio.create_task(read())
        try:
            async with asyncio.timeout(20):
                for confirmations in (3, 6, 9):
                    while len(reports) < confirmations:
                        await asyncio.sleep(0.01)
                    if confirmations < 9:
                        server.stop()
                        await server.start()
        finally:
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)
            await release_pubsub(pubsub)
            await RedisConfig.close()

    assert len(reports) == 9
    assert reports.count(True) == 2
    assert not any(reports[:3])
