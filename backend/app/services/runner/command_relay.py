"""
Command Relay Service: backend commands to a runner, and their responses.

Handles command/response routing via Redis pub/sub channels.
"""

import asyncio
import json
import time
from typing import Any

import structlog
from redis import asyncio as aioredis
from redis.exceptions import ConnectionError as RedisConnectionError
from redis.exceptions import TimeoutError as RedisTimeoutError

from app.core.redis_pubsub import ReconnectWatch, release_pubsub, subscribe
from app.core.send_once_redis import RedisNotReachedError
from app.services.runner.connection_registry import WebSocketConnectionRegistry
from app.services.runner.runner_send import RunnerSend, publish_to_runner

logger = structlog.get_logger(__name__)


class RunnerNotConnectedError(RuntimeError):
    """Raised when a dispatch did not reach its target runner.

    Surfaced by :meth:`CommandRelayService.dispatch_and_wait` at the
    pre-publish gate, or when nobody received the command. The runner did not
    get it, so it is safe to retry. HTTP callers should translate this into a
    structured 503 envelope via
    :func:`app.services.runner.device_selector.dispatch_or_http_error`.
    """

    def __init__(self, runner_id: str) -> None:
        super().__init__(f"runner {runner_id!s} is not connected")
        self.runner_id = runner_id


class RunnerCommandTimeoutError(TimeoutError):
    """Raised when no matching response arrives within the dispatch timeout.

    HTTP callers should translate this into a 504 Gateway Timeout envelope.
    """

    def __init__(self, runner_id: str, request_id: str, timeout_s: float) -> None:
        super().__init__(
            f"runner {runner_id!s} did not respond to request "
            f"{request_id!s} within {timeout_s:.1f}s"
        )
        self.runner_id = runner_id
        self.request_id = request_id
        self.timeout_s = timeout_s


class RunnerResponseLostError(RunnerCommandTimeoutError):
    """Raised when Redis reconnected while a dispatch waited for its response.

    The response may have been published in between, so waiting on could only end
    in the timeout this is a kind of.
    """

    def __str__(self) -> str:
        return (
            f"Redis reconnected during request {self.request_id!s} to runner "
            f"{self.runner_id!s}; the response may be lost"
        )


class CommandRelayService:
    """
    Handles command/response routing via Redis pub/sub.

    Channels:
    - runner:commands:{runner_id} - backend -> runner commands
    - runner:responses:{runner_id} - runner -> :meth:`dispatch_and_wait`
    """

    def __init__(
        self,
        redis_client: aioredis.Redis,
        subscriber_client: aioredis.Redis,
        registry: WebSocketConnectionRegistry,
    ):
        self._redis = redis_client
        self._subscriber = subscriber_client
        self._registry = registry

    @staticmethod
    def runner_channel(runner_id: str) -> str:
        """Redis channel carrying backend -> runner commands for ``runner_id``.

        Exposed so the manager can multiplex this relay's runner-direction
        channel onto a single shared pubsub connection (see
        ``RunnerWebSocketManager.register``) instead of this service opening a
        dedicated pooled pubsub per runner.
        """
        return f"runner:commands:{runner_id}"

    async def send_command_to_runner(
        self,
        runner_id: str,
        command: dict[str, Any],
        *,
        require_local_connection: bool = True,
    ) -> bool:
        """
        Send a command to a runner via Redis pub/sub.

        Args:
            runner_id: Target runner UUID (string form).
            command: Command payload (JSON-serialisable).
            require_local_connection: When ``True`` (default), the runner's
                socket must be live in *this* process — registered AND able
                to carry a send, see
                ``WebSocketConnectionRegistry.can_send_to_runner`` — or the
                command is dropped (returns ``False``). When ``False``, the
                in-process gate is skipped and the command is published
                unconditionally, relying on Redis pub/sub to reach the replica
                that holds the socket. Set ``False`` for cross-process dispatch
                where the caller has already confirmed connectivity via Redis.

        Returns:
            True if the runner's inbound listener received it, False if the
            runner is not connected (local gate), nobody received the command,
            or the publish failed. :meth:`try_send_command_to_runner` tells
            those apart.
        """
        sent = await self.try_send_command_to_runner(
            runner_id, command, require_local_connection=require_local_connection
        )
        return sent is RunnerSend.SENT

    async def try_send_command_to_runner(
        self,
        runner_id: str,
        command: dict[str, Any],
        *,
        require_local_connection: bool = True,
    ) -> RunnerSend:
        """:meth:`send_command_to_runner`, saying why a command was not sent."""
        if require_local_connection and not self._registry.can_send_to_runner(
            runner_id, path="command", message_type=command.get("type")
        ):
            return RunnerSend.NOT_CONNECTED
        return await publish_to_runner(
            self._redis, runner_id, self.runner_channel(runner_id), command
        )

    async def publish_command_response(
        self, runner_id: str, response: dict[str, Any]
    ) -> None:
        """
        Publish a runner's frame for the :meth:`dispatch_and_wait` waiting on it.

        The waiter may be in another process, so it goes through Redis pub/sub.
        """
        channel = f"runner:responses:{runner_id}"
        try:
            await self._redis.publish(channel, json.dumps(response))
            logger.debug(
                "response_published",
                runner_id=runner_id,
                response_type=response.get("type"),
            )
        except Exception as e:
            logger.error(
                "response_publish_failed",
                runner_id=runner_id,
                error=str(e),
            )

    async def dispatch_and_wait(
        self,
        runner_id: str,
        command: dict[str, Any],
        *,
        request_id: str,
        timeout_s: float = 30.0,
        require_local_connection: bool = True,
    ) -> dict[str, Any]:
        """Send a command and synchronously await the matching response.

        Subscribes to ``runner:responses:{runner_id}`` BEFORE publishing the
        command to eliminate the lost-wakeup race, then publishes the command
        (with the ``request_id`` field merged in) on
        ``runner:commands:{runner_id}``. Filters incoming responses by
        ``request_id`` (UUID string), returning the first match.

        Args:
            runner_id: Target runner UUID (string form).
            command: Command payload. Must be JSON-serialisable. The caller
                does not need to pre-populate ``request_id``; it is merged in.
            request_id: Correlation id (UUID4 string is recommended).
            timeout_s: Max seconds to wait for a matching response.
            require_local_connection: When ``True`` (default), the runner's
                socket must be live in *this* process — registered AND able to
                carry a send (``WebSocketConnectionRegistry.can_send_to_runner``)
                — or :class:`RunnerNotConnectedError` is raised before
                publishing. Liveness rather than registration on purpose: a
                registry entry that outlived its socket would otherwise pass
                the gate and convert a millisecond 503 into a full
                ``timeout_s`` wait ending in a 504.
                When ``False``, the in-process gate is skipped and the command
                is published unconditionally, relying on Redis pub/sub routing
                across replicas. Set ``False`` when the runner's WS may
                terminate on a *different* backend replica (e.g. the mobile
                remote-runner relay) so dispatch is not falsely rejected just
                because the runner isn't local.

        Returns:
            The parsed JSON response dict whose ``request_id`` field matches.

        Raises:
            RunnerNotConnectedError: The command did not reach the runner: its
                socket is not live here (only when ``require_local_connection``
                is ``True``), or nobody received the publish.
            RunnerCommandTimeoutError: No matching response arrived within
                ``timeout_s``, or Redis did not accept the subscription. The
                command may have been carried out.
            RunnerResponseLostError: The Redis connection was lost while
                waiting, so the response may have been missed. A kind of
                ``RunnerCommandTimeoutError``.
            redis.exceptions.ConnectionError: Redis dropped the connection
                while subscribing, or could not be reached to publish. The
                command was not sent.
        """
        if require_local_connection and not self._registry.can_send_to_runner(
            runner_id, path="dispatch", message_type=command.get("command")
        ):
            raise RunnerNotConnectedError(runner_id)

        response_channel = f"runner:responses:{runner_id}"
        command_channel = f"runner:commands:{runner_id}"

        # Subscribe BEFORE publishing to avoid losing a fast response.
        pubsub = self._subscriber.pubsub()
        deadline = time.monotonic() + timeout_s
        watch = ReconnectWatch()
        try:
            # Covers the subscribe too, which has a shorter bound of its own.
            async with asyncio.timeout(timeout_s):
                await subscribe(pubsub, response_channel)
                logger.debug(
                    "dispatch_subscribed",
                    runner_id=runner_id,
                    request_id=request_id,
                    channel=response_channel,
                )

                payload = {**command, "request_id": request_id}
                receivers: int | None = None
                try:
                    receivers = await self._redis.publish(
                        command_channel, json.dumps(payload)
                    )
                except (RedisConnectionError, RedisTimeoutError) as e:
                    not_reached = isinstance(e, RedisNotReachedError)
                    logger.error(
                        "dispatch_redis_unreachable"
                        if not_reached
                        else "dispatch_publish_unanswered",
                        runner_id=runner_id,
                        request_id=request_id,
                        error=str(e),
                    )
                    if not_reached:
                        raise
                    # The runner may have the command, so its response may come.
                except Exception as e:
                    logger.error(
                        "dispatch_publish_failed",
                        runner_id=runner_id,
                        request_id=request_id,
                        error=str(e),
                    )
                    raise
                if receivers == 0:
                    logger.warning(
                        "runner_send_reached_nobody",
                        runner_id=runner_id,
                        channel=command_channel,
                        message_type=command.get("command") or command.get("type"),
                    )
                    raise RunnerNotConnectedError(runner_id)

                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError
                    # Poll with a 1s cap so cancellation is responsive.
                    wait_s = min(1.0, remaining)
                    try:
                        msg = await pubsub.get_message(timeout=wait_s)
                    except RedisConnectionError as e:
                        raise RunnerResponseLostError(
                            runner_id, request_id, timeout_s
                        ) from e
                    if msg is None:
                        continue
                    if watch.reconnected(msg):
                        # Waiting out the timeout for a response that may already
                        # have been missed would only hide that.
                        raise RunnerResponseLostError(runner_id, request_id, timeout_s)
                    if msg.get("type") != "message":
                        continue
                    try:
                        data = msg["data"]
                        if isinstance(data, bytes | bytearray):
                            data = data.decode("utf-8")
                        response = json.loads(data)
                    except (TypeError, ValueError) as e:
                        logger.warning(
                            "dispatch_response_parse_failed",
                            runner_id=runner_id,
                            request_id=request_id,
                            error=str(e),
                        )
                        continue
                    if not isinstance(response, dict):
                        continue
                    if response.get("request_id") == request_id:
                        logger.debug(
                            "dispatch_response_matched",
                            runner_id=runner_id,
                            request_id=request_id,
                        )
                        return response
                    # Mismatched request_id — keep listening; the response is
                    # for some other in-flight dispatcher.
        except RunnerCommandTimeoutError:
            raise
        except TimeoutError as e:
            raise RunnerCommandTimeoutError(runner_id, request_id, timeout_s) from e
        finally:
            await release_pubsub(pubsub)
