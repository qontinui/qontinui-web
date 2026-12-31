"""A Redis client that says whether a failed command may have been carried out."""

from typing import Any

from redis import asyncio as aioredis
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import RedisError


class RedisNotReachedError(RedisConnectionError):
    """There was no connection to send the command on, so it was not carried out."""


class SendOnceRedis(aioredis.Redis):
    """Raises :class:`RedisNotReachedError` when nothing can have been sent.

    After any other connection error or timeout the command may have been
    carried out. Build it with a ``Retry`` of 0, so that it is not repeated.
    """

    async def execute_command(self, *args: Any, **options: Any) -> Any:
        # redis-py raises the same errors before and after it writes a command.
        # Taking the connection on its own tells them apart.
        one = aioredis.Redis(
            connection_pool=self.connection_pool, single_connection_client=True
        )
        try:
            await one.initialize()
        except (RedisError, OSError) as e:
            raise RedisNotReachedError(str(e)) from e
        try:
            return await one.execute_command(*args, **options)
        finally:
            await one.aclose()
