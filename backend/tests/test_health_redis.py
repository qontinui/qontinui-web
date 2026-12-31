"""What ``/health`` says about Redis, and what coord makes of it.

Coord takes a bare ``status: degraded`` as the web backend being down. With
``checks`` naming the failed dependency it reads it as degraded instead.
"""

from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import Mock

import pytest
import pytest_asyncio
from redis import asyncio as aioredis

import app.main as main
from app.config.redis_config import RedisConfig
from app.core import db_pool_metrics
from tests._stand_in_redis import stand_in_redis

POOL_SIZE = 4
SEND_ONCE_POOL_SIZE = 3
SUBSCRIBER_POOL_SIZE = 5


class Database:
    up = True

    async def __aenter__(self) -> "Database":
        if not self.up:
            raise OSError("database is down")
        return self

    async def __aexit__(self, *_: object) -> None:
        return None

    async def execute(self, _statement: object) -> None:
        return None


@pytest.fixture
def database(monkeypatch: pytest.MonkeyPatch) -> Database:
    session = Database()
    monkeypatch.setattr("app.db.session.AsyncSessionLocal", lambda: session)
    return session


@pytest_asyncio.fixture
async def redis(
    database: Database, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[aioredis.Redis]:
    async with stand_in_redis() as server:
        client = aioredis.from_url(
            server.url, decode_responses=True, max_connections=POOL_SIZE
        )
        monkeypatch.setattr(main.settings, "REDIS_ENABLED", True)
        monkeypatch.setattr(RedisConfig, "_client", client)
        send_once = aioredis.from_url(
            server.url, decode_responses=True, max_connections=SEND_ONCE_POOL_SIZE
        )
        monkeypatch.setattr(RedisConfig, "_send_once_client", send_once)
        subscriber = aioredis.from_url(
            server.url, decode_responses=True, max_connections=SUBSCRIBER_POOL_SIZE
        )
        monkeypatch.setattr(RedisConfig, "_subscriber_client", subscriber)
        yield client
        await client.aclose()
        await send_once.aclose()
        await subscriber.aclose()


@pytest.fixture
def warnings(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    seen: list[str] = []

    class Logger:
        def warning(self, event: str, **_: Any) -> None:
            seen.append(event)

    monkeypatch.setattr(db_pool_metrics, "logger", Logger())
    monkeypatch.setattr(
        "app.core.redis_pool_metrics._warner",
        db_pool_metrics.OccupancyWarner("redis_pool_high_occupancy"),
    )
    monkeypatch.setattr(
        "app.core.redis_pool_metrics._send_once_warner",
        db_pool_metrics.OccupancyWarner("redis_send_once_pool_high_occupancy"),
    )
    monkeypatch.setattr(
        "app.core.redis_pool_metrics._subscriber_warner",
        db_pool_metrics.OccupancyWarner("redis_subscriber_pool_high_occupancy"),
    )
    return seen


async def fill(redis: aioredis.Redis, count: int) -> None:
    for number in range(count):
        await redis.pubsub().subscribe(f"channel-{number}")


@pytest.mark.asyncio
async def test_redis_up(redis: aioredis.Redis) -> None:
    await fill(redis, 1)

    health = await main.health_check()

    assert health["status"] == "healthy"
    assert health["redis"] == "connected"
    assert health["checks"] == {"redis": True}
    assert health["redis_pool"] == {"in_use": 1, "capacity": 4, "occupancy": 0.25}


@pytest.mark.asyncio
async def test_a_full_pool_is_degraded_and_shows_its_counts(
    redis: aioredis.Redis,
) -> None:
    await fill(redis, POOL_SIZE)

    health = await main.health_check()

    assert health["status"] == "degraded"
    assert health["redis"] == "error: Too many connections"
    assert health["checks"] == {"redis": False}
    assert health["redis_pool"] == {"in_use": 4, "capacity": 4, "occupancy": 1.0}
    assert health["redis_subscriber_pool"]["in_use"] == 0


@pytest.mark.asyncio
async def test_a_failing_gauge_is_not_an_outage(
    redis: aioredis.Redis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        "app.core.redis_pool_metrics.redis_pool_stats",
        Mock(side_effect=AttributeError("no such field")),
    )

    health = await main.health_check()

    assert health["status"] == "healthy"
    assert health["checks"] == {"redis": True}
    assert health["redis_pool"] == {"error": "no such field"}
    assert health["redis_send_once_pool"] == {"error": "no such field"}
    assert health["redis_subscriber_pool"] == {"error": "no such field"}


@pytest.mark.asyncio
@pytest.mark.parametrize("redis_up", [True, False])
async def test_a_database_outage_names_no_check(
    redis: aioredis.Redis, database: Database, redis_up: bool
) -> None:
    database.up = False
    await fill(redis, 0 if redis_up else POOL_SIZE)

    health = await main.health_check()

    assert health["status"] == "degraded"
    assert health["database"] == "error: database is down"
    assert (health["redis"] == "connected") is redis_up
    assert "checks" not in health


@pytest.mark.asyncio
async def test_redis_disabled_is_healthy(
    database: Database, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main.settings, "REDIS_ENABLED", False)

    health = await main.health_check()

    assert health["status"] == "healthy"
    assert health["redis"] == "disabled"
    assert "checks" not in health
    assert "redis_pool" not in health
    assert "redis_send_once_pool" not in health
    assert "redis_subscriber_pool" not in health


@pytest.mark.asyncio
async def test_a_nearly_full_pool_warns_once(
    redis: aioredis.Redis, warnings: list[str]
) -> None:
    await fill(redis, 2)
    await main.health_check()
    assert "redis_pool_high_occupancy" not in warnings

    await fill(redis, 1)
    await main.health_check()
    await main.health_check()
    assert warnings.count("redis_pool_high_occupancy") == 1


@pytest.mark.asyncio
async def test_subscriptions_are_counted_and_warned_about_on_their_own(
    redis: aioredis.Redis, warnings: list[str]
) -> None:
    await fill(await RedisConfig.get_subscriber_client(), 4)

    health = await main.health_check()
    await main.health_check()

    assert health["status"] == "healthy"
    assert health["redis_pool"]["in_use"] == 0
    assert health["redis_subscriber_pool"] == {
        "in_use": 4,
        "capacity": 5,
        "occupancy": 0.8,
    }
    assert warnings == ["redis_subscriber_pool_high_occupancy"]


@pytest.mark.asyncio
async def test_messages_to_runners_are_counted_and_warned_about_on_their_own(
    redis: aioredis.Redis, warnings: list[str]
) -> None:
    await fill(await RedisConfig.get_send_once_client(), SEND_ONCE_POOL_SIZE)

    health = await main.health_check()
    await main.health_check()

    assert health["status"] == "healthy"
    assert health["redis_pool"]["in_use"] == 0
    assert health["redis_send_once_pool"] == {
        "in_use": 3,
        "capacity": 3,
        "occupancy": 1.0,
    }
    assert warnings == ["redis_send_once_pool_high_occupancy"]
