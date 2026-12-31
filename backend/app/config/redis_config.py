"""
Redis configuration for caching and Celery.

This module provides Redis client setup and connection management.
"""

import socket
from typing import Any
from urllib.parse import urlsplit

import structlog
from redis import asyncio as aioredis
from redis.asyncio.retry import Retry
from redis.backoff import NoBackoff
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import TimeoutError as RedisTimeoutError

from app.core.config import settings
from app.core.redis_pubsub import SubscriberBackoff, SubscriberHandshake
from app.core.send_once_redis import SendOnceRedis

logger = structlog.get_logger(__name__)


def _redacted_target(url: str) -> str:
    """Render a Redis URL as scheme://host:port/path for logging.

    Never logs userinfo (a managed-Redis URL can embed an AuthToken/password).
    """
    try:
        parts = urlsplit(url)
        return f"{parts.scheme}://{parts.hostname}:{parts.port}{parts.path}"
    except Exception:
        return "<unparseable-redis-url>"


def _redis_url() -> str:
    # A full REDIS_URL is the canonical input: it carries scheme (redis:// or
    # rediss:// for TLS), auth, host, port, and db, so the client is
    # provider-agnostic and works with managed Redis that requires TLS +
    # AuthToken. REDIS_HOST/PORT/DB remain a local-dev fallback when unset.
    return settings.REDIS_URL or (
        f"redis://{settings.REDIS_HOST}:{settings.REDIS_PORT}/{settings.REDIS_DB}"
    )


# What every client shares. The connect bound keeps an unreachable Redis from
# hanging the WS registration path.
_COMMON_OPTIONS: dict[str, Any] = {
    "encoding": "utf-8",
    "decode_responses": True,
    "socket_connect_timeout": 5,
}


def _keepalive_options() -> dict[int, int]:
    """Notice a dead peer after 30 s idle plus 3 probes 10 s apart."""
    wanted = {"TCP_KEEPIDLE": 30, "TCP_KEEPINTVL": 10, "TCP_KEEPCNT": 3}
    # Not every platform defines all three.
    return {
        getattr(socket, name): value
        for name, value in wanted.items()
        if hasattr(socket, name)
    }


class RedisConfig:
    """Redis client configuration and connection manager."""

    _client: aioredis.Redis | None = None
    _send_once_client: aioredis.Redis | None = None
    _subscriber_client: aioredis.Redis | None = None
    _subscriber_handshake: SubscriberHandshake | None = None

    @classmethod
    async def get_client(cls) -> aioredis.Redis:
        """
        Get or create the Redis client for commands.

        Never call ``pubsub()`` on it: see :meth:`get_subscriber_client`.

        Returns:
            Redis client instance
        """
        if cls._client is None:
            redis_url = _redis_url()
            cls._client = await aioredis.from_url(
                redis_url,
                **_COMMON_OPTIONS,
                max_connections=100,
                socket_timeout=5,
                retry_on_timeout=True,
                # Replaces a connection that broke while it was unused.
                health_check_interval=30,
            )
            # Log only the non-secret target (scheme/host/port) — the URL may embed
            # an auth token.
            logger.info(
                "redis_client_initialized", redis_target=_redacted_target(redis_url)
            )

        return cls._client

    @classmethod
    async def get_send_once_client(cls) -> aioredis.Redis:
        """
        Get or create the Redis client that never sends a command twice.

        :meth:`get_client` repeats a command whose answer did not come in time,
        though Redis may have carried it out. A message to a runner must not
        arrive twice, so here the caller gets the error instead, and
        ``RedisNotReachedError`` if the command certainly was not sent.

        Never call ``pubsub()`` on it: see :meth:`get_subscriber_client`.
        """
        if cls._send_once_client is None:
            cls._send_once_client = await SendOnceRedis.from_url(
                _redis_url(),
                **_COMMON_OPTIONS,
                max_connections=100,
                socket_timeout=5,
                retry=Retry(NoBackoff(), 0),
                # A failed health check would fail the send, because its PING is
                # not repeated either. Keepalive closes a connection that broke
                # while it was unused, and the pool then replaces it.
                health_check_interval=0,
                socket_keepalive=True,
                socket_keepalive_options=_keepalive_options(),
            )
            logger.info("redis_send_once_client_initialized")

        return cls._send_once_client

    @classmethod
    async def get_subscriber_client(cls) -> aioredis.Redis:
        """
        Get or create the Redis client that every ``pubsub()`` comes from.

        A subscription holds a connection for as long as it is open, so it has
        its own pool and cannot starve commands. It has no socket timeout,
        because an idle subscription is healthy, and it retries a refused
        connection for as long as Redis is away.

        Use it through ``subscribe`` and ``listen`` in
        :mod:`app.core.redis_pubsub`: the first bounds that retry for a caller
        waiting on a new subscription, the second covers the reconnect failures
        redis-py does not retry.
        """
        if cls._subscriber_client is None:
            handshake = cls._subscriber_handshake = SubscriberHandshake()
            cls._subscriber_client = await aioredis.from_url(
                _redis_url(),
                **_COMMON_OPTIONS,
                max_connections=2000,
                socket_timeout=None,
                redis_connect_func=handshake.run,
                # A health check due during a reconnect reads the resubscribe
                # confirmation as its reply, and then fails on every attempt.
                health_check_interval=0,
                # With no read timeout, keepalive is what notices a dead peer.
                socket_keepalive=True,
                socket_keepalive_options=_keepalive_options(),
                retry=Retry(SubscriberBackoff(handshake), -1),
                retry_on_error=[RedisConnectionError, RedisTimeoutError, OSError],
            )
            logger.info("redis_subscriber_client_initialized")

        return cls._subscriber_client

    @classmethod
    async def close(cls) -> None:
        """Close every Redis client and end every open subscription."""
        if cls._subscriber_handshake:
            # Before the sockets close: a subscription reconnects when they do.
            cls._subscriber_handshake.closed = True
        clients = {
            "redis_client_closed": cls._client,
            "redis_send_once_client_closed": cls._send_once_client,
            "redis_subscriber_client_closed": cls._subscriber_client,
        }
        cls._client = cls._send_once_client = cls._subscriber_client = None
        failure: Exception | None = None
        for closed, client in clients.items():
            if client:
                try:
                    await client.aclose()
                    logger.info(closed)
                except Exception as e:
                    failure = failure or e
        if failure:
            raise failure


async def get_redis() -> aioredis.Redis:
    """
    Dependency to get Redis client.

    Usage:
        @app.get("/")
        async def endpoint(redis: Redis = Depends(get_redis)):
            await redis.set("key", "value")

    Returns:
        Redis client instance
    """
    return await RedisConfig.get_client()
