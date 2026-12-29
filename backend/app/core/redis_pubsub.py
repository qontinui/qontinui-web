"""Give a pub/sub subscription's Redis connection back to the shared pool."""

import asyncio

import structlog
from redis.asyncio.client import PubSub

logger = structlog.get_logger(__name__)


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
