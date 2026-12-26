"""``release_pubsub`` returns the connection however the subscription ended."""

import asyncio
from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from redis import asyncio as aioredis
from redis.asyncio.client import PubSub
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import TimeoutError as RedisTimeoutError

from app.core.redis_pool_metrics import redis_pool_stats
from app.core.redis_pubsub import release_pubsub
from tests._stand_in_redis import StandInRedis, stand_in_redis


@pytest_asyncio.fixture
async def server() -> AsyncIterator[StandInRedis]:
    async with stand_in_redis() as running:
        yield running


@pytest_asyncio.fixture
async def redis(server: StandInRedis) -> AsyncIterator[aioredis.Redis]:
    client = aioredis.from_url(server.url, decode_responses=True, max_connections=2)
    yield client
    await client.aclose()


@pytest_asyncio.fixture
async def pubsub(redis: aioredis.Redis) -> PubSub:
    subscription = redis.pubsub()
    await subscription.subscribe("events")
    assert in_use(redis) == 1
    return subscription


def in_use(redis: aioredis.Redis) -> int | float:
    return redis_pool_stats(redis.connection_pool)["in_use"]


@pytest.mark.asyncio
async def test_a_dropped_connection_is_returned(
    redis: aioredis.Redis, pubsub: PubSub, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def dropped(*_: object, **__: object) -> None:
        raise RedisConnectionError("Connection reset by peer")

    monkeypatch.setattr(pubsub.connection, "send_command", dropped)
    with pytest.raises(RedisConnectionError):
        await pubsub.unsubscribe("events")

    await release_pubsub(pubsub)

    assert in_use(redis) == 0


@pytest.mark.asyncio
async def test_a_socket_that_fails_to_close_is_still_returned(
    redis: aioredis.Redis, pubsub: PubSub, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_disconnect = pubsub.connection.disconnect
    calls = 0

    async def slow_close_then_gone(nowait: bool = False) -> None:
        nonlocal calls
        calls += 1
        await real_disconnect(nowait)
        if calls == 1:
            raise RedisTimeoutError("Timed out closing connection after 5")

    monkeypatch.setattr(pubsub.connection, "disconnect", slow_close_then_gone)

    await release_pubsub(pubsub)

    assert in_use(redis) == 0


@pytest.mark.asyncio
async def test_a_caller_cancelled_mid_release_still_returns_it(
    redis: aioredis.Redis, pubsub: PubSub, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_disconnect = pubsub.connection.disconnect
    closing, finish = asyncio.Event(), asyncio.Event()

    async def slow_disconnect(nowait: bool = False) -> None:
        closing.set()
        await finish.wait()
        await real_disconnect(nowait)

    monkeypatch.setattr(pubsub.connection, "disconnect", slow_disconnect)
    caller = asyncio.create_task(release_pubsub(pubsub))
    await closing.wait()
    caller.cancel()
    with pytest.raises(asyncio.CancelledError):
        await caller
    assert in_use(redis) == 1

    finish.set()
    async with asyncio.timeout(2):
        while in_use(redis):
            await asyncio.sleep(0.01)


@pytest.mark.asyncio
async def test_releasing_twice_is_harmless(
    redis: aioredis.Redis, pubsub: PubSub
) -> None:
    await release_pubsub(pubsub)
    await release_pubsub(pubsub)

    assert in_use(redis) == 0
    assert await redis.ping()
