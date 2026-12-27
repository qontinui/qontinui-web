"""Open a pub/sub subscription, read it, and give its Redis connection back."""

import asyncio
from collections.abc import AsyncIterator
from typing import Any

import structlog
from redis.asyncio.client import PubSub
from redis.backoff import ExponentialBackoff
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import TimeoutError as RedisTimeoutError

logger = structlog.get_logger(__name__)

SUBSCRIBE_TIMEOUT_SECONDS = 5.0


class ReconnectBackoff(ExponentialBackoff):
    """0.2 s doubling to 5 s, for any number of failures.

    redis-py computes ``2**failures`` before applying the cap, which overflows
    after 1024 failures: about 85 minutes into an outage.
    """

    def __init__(self) -> None:
        super().__init__(cap=5, base=0.1)

    def compute(self, failures: int) -> float:
        return super().compute(min(failures, 10))


async def subscribe(pubsub: PubSub, *channels: str) -> None:
    """Make ``pubsub``'s first subscription, or raise ``TimeoutError``.

    The subscriber client retries a lost connection forever, which is right for
    an open subscription and wrong for a caller waiting on a new one.
    """
    try:
        async with asyncio.timeout(SUBSCRIBE_TIMEOUT_SECONDS):
            await pubsub.subscribe(*channels)
    except TimeoutError as e:
        raise TimeoutError(
            f"Redis subscribe not done after {SUBSCRIBE_TIMEOUT_SECONDS:g} s"
        ) from e


async def listen(pubsub: PubSub) -> AsyncIterator[dict[str, Any]]:
    """Yield from an open subscription, however often it has to reconnect.

    redis-py retries a refused connection, but one that is accepted and then
    dropped before the handshake is done ends ``PubSub.listen`` with an error.
    Listening again reconnects and resubscribes.

    Redis does not queue for a subscriber that is away. A reconnect shows as a
    second ``subscribe`` message for the same channel.
    """
    backoff = ReconnectBackoff()
    failures = 0
    while True:
        try:
            async for message in pubsub.listen():
                failures = 0
                yield message
            return
        except (RedisConnectionError, RedisTimeoutError) as e:
            failures += 1
            logger.warning(
                "redis_subscription_reconnecting", error=str(e), failures=failures
            )
        await asyncio.sleep(backoff.compute(failures))


async def release_pubsub(pubsub: PubSub) -> None:
    """Return ``pubsub``'s connection to the pool, whatever state it is in.

    Safe to call twice, never raises a Redis error, and finishes even when the
    caller is cancelled while waiting.

    Do not call ``unsubscribe()`` first. It writes to the connection, so it
    raises when Redis dropped it, and a caller that then skips the close loses
    the connection for good. Closing already ends the
    subscription.
    """
    await asyncio.shield(_close(pubsub))


async def _close(pubsub: PubSub) -> None:
    try:
        await pubsub.aclose()
    except Exception:  # noqa: BLE001 - retried below
        # A socket that fails to close raises before redis-py releases the
        # connection. The second call finds the socket gone and releases it.
        try:
            await pubsub.aclose()
        except Exception as e:  # noqa: BLE001 - cleanup must not raise
            logger.warning(
                "redis_pubsub_release_failed",
                error=str(e),
                error_type=type(e).__name__,
            )
