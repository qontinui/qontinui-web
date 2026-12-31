"""Open a pub/sub subscription, read it, and give its Redis connection back."""

import asyncio
from collections.abc import AsyncIterator
from typing import Any, Self

import structlog
from redis.asyncio.client import PubSub
from redis.asyncio.connection import AbstractConnection
from redis.backoff import ExponentialBackoff
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import RedisError
from redis.exceptions import TimeoutError as RedisTimeoutError

logger = structlog.get_logger(__name__)

SUBSCRIBE_TIMEOUT_SECONDS = 5.0
HANDSHAKE_TIMEOUT_SECONDS = 5.0


class ReconnectBackoff(ExponentialBackoff):
    """0.2 s doubling to 5 s, for any number of failures.

    redis-py computes ``2**failures`` before applying the cap, which overflows
    after 1024 failures: about 85 minutes into an outage.
    """

    def __init__(self) -> None:
        super().__init__(cap=5, base=0.1)

    def compute(self, failures: int) -> float:
        return super().compute(min(failures, 10))


class SubscriberClosedError(RedisError):
    """The subscriber client was closed, so its subscriptions must end."""


class SubscriberHandshake:
    """What a subscriber connection does once its socket is open.

    One object serves the whole client: it is also what tells every connection
    that the client was closed.

    The client has no read timeout, so without a bound here a Redis that accepts
    a connection and never answers would hold a reconnect for good.
    """

    def __init__(self) -> None:
        self.closed = False

    def __deepcopy__(self, memo: dict[int, Any]) -> Self:
        # redis-py copies the backoff that holds this once per connection.
        return self

    def raise_if_closed(self) -> None:
        if self.closed:
            raise SubscriberClosedError("the Redis subscriber client is closed")

    async def run(self, connection: AbstractConnection) -> None:
        self.raise_if_closed()
        try:
            async with asyncio.timeout(HANDSHAKE_TIMEOUT_SECONDS):
                await connection.on_connect()
        except TimeoutError as e:
            raise RedisConnectionError(
                f"Redis handshake not done after {HANDSHAKE_TIMEOUT_SECONDS:g} s"
            ) from e


class SubscriberBackoff(ReconnectBackoff):
    """Between a subscriber connection's attempts, until the client is closed."""

    def __init__(self, handshake: SubscriberHandshake) -> None:
        super().__init__()
        self._handshake = handshake

    def compute(self, failures: int) -> float:
        self._handshake.raise_if_closed()
        return super().compute(failures)


def _was_closed(error: Exception) -> bool:
    # redis-py wraps what the backoff raises during a connect.
    return isinstance(error, SubscriberClosedError) or isinstance(
        error.__cause__, SubscriberClosedError
    )


async def subscribe(pubsub: PubSub, *channels: str) -> None:
    """Make ``pubsub``'s first subscription, or raise ``TimeoutError``.

    Raises ``SubscriberClosedError`` once the subscriber client is closed.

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
    except RedisConnectionError as e:
        if _was_closed(e):
            raise SubscriberClosedError(str(e)) from e
        raise


class ReconnectWatch:
    """Tells a subscription's repeat confirmation from its first one.

    Redis confirms every channel again after a reconnect. That is the only sign
    that messages may have been missed.
    """

    def __init__(self) -> None:
        self._confirmed: set[Any] = set()

    def reconnected(self, message: dict[str, Any]) -> bool:
        """Whether ``message`` is the first sign of a reconnect."""
        if message["type"] != "subscribe":
            return False
        channel = message.get("channel")
        if channel in self._confirmed:
            # Starting over makes several channels report one reconnect once.
            self._confirmed = {channel}
            return True
        self._confirmed.add(channel)
        return False


async def listen(pubsub: PubSub) -> AsyncIterator[dict[str, Any]]:
    """Yield from an open subscription, however often it has to reconnect.

    redis-py retries a refused connection, but one that is accepted and then
    dropped or left unanswered before the handshake is done ends
    ``PubSub.listen`` with an error. Listening again reconnects and resubscribes.
    Closing the subscriber client is what ends it.

    Redis does not queue for a subscriber that is away. ``ReconnectWatch`` tells
    when that may have happened.
    """
    backoff = ReconnectBackoff()
    failures = 0
    while True:
        try:
            async for message in pubsub.listen():
                failures = 0
                yield message
            return
        except SubscriberClosedError:
            return
        except (RedisConnectionError, RedisTimeoutError) as e:
            if _was_closed(e):
                return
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
