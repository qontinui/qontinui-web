"""How a message is published towards a runner, and what became of it."""

import json
from enum import Enum
from typing import Any

import structlog
from redis import asyncio as aioredis

from app.core.send_once_redis import RedisNotReachedError

logger = structlog.get_logger(__name__)


class RunnerSend(Enum):
    """What became of a message on its way to a runner."""

    #: The process that holds the runner's socket received it.
    SENT = "sent"
    #: It did not reach the runner: no live socket here, or nobody subscribed.
    NOT_CONNECTED = "not_connected"
    #: There was no connection to Redis to send it on. Says nothing about the
    #: runner.
    REDIS_UNREACHABLE = "redis_unreachable"
    #: The publish broke off. It may have gone out all the same.
    FAILED = "failed"

    @property
    def can_repeat(self) -> bool:
        """Whether sending it again certainly does not deliver it twice."""
        return self in (RunnerSend.NOT_CONNECTED, RunnerSend.REDIS_UNREACHABLE)


#: What the sender of a message is told when it did not certainly arrive.
NOT_SENT_MESSAGES = {
    RunnerSend.NOT_CONNECTED: "Runner is not connected.",
    RunnerSend.REDIS_UNREACHABLE: "The runner cannot be reached right now.",
    RunnerSend.FAILED: "This may not have reached the runner.",
}


async def publish_to_runner(
    redis: aioredis.Redis, runner_id: str, channel: str, message: dict[str, Any]
) -> RunnerSend:
    """Publish ``message`` on a channel only the runner's own listener reads."""
    fields = {
        "runner_id": runner_id,
        "channel": channel,
        "message_type": message.get("type"),
    }
    try:
        receivers = await redis.publish(channel, json.dumps(message))
    except RedisNotReachedError as e:
        logger.error("runner_send_redis_unreachable", error=str(e), **fields)
        return RunnerSend.REDIS_UNREACHABLE
    except Exception as e:
        logger.error("runner_send_failed", error=str(e), **fields)
        return RunnerSend.FAILED
    if not receivers:
        logger.warning("runner_send_reached_nobody", **fields)
        return RunnerSend.NOT_CONNECTED
    logger.debug("runner_send_received", **fields)
    return RunnerSend.SENT
