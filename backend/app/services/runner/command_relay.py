"""
Command Relay Service for frontend-runner communication.

Handles command/response routing via Redis pub/sub channels.
"""

import asyncio
import json
import time
from collections.abc import Callable, Coroutine
from typing import Any

import structlog
from fastapi import WebSocket
from redis import asyncio as aioredis
from redis.exceptions import RedisError

from app.services.runner.connection_registry import WebSocketConnectionRegistry
from app.websockets.safe_send import BENIGN_SEND_EXCEPTIONS

logger = structlog.get_logger(__name__)


class RunnerNotConnectedError(RuntimeError):
    """Raised when a dispatch target runner is not registered as connected.

    Surfaced by :meth:`CommandRelayService.dispatch_and_wait` at the
    pre-publish gate. HTTP callers should translate this into a structured
    503 envelope via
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


class RunnerDispatchBusError(RedisError):
    """Raised when Redis, the bus of a dispatch, fails under it.

    ``may_have_been_sent`` is ``False`` up to and including the subscribe:
    the command was not published. From the publish on it is ``True``, because
    a publish that failed may still have been delivered, and a wait that
    failed says nothing about the runner.

    It is a ``RedisError``, so a caller that catches Redis's errors still
    catches it. A raw ``OSError`` becomes one too. The original error is the
    ``__cause__``.
    """

    def __init__(
        self,
        runner_id: str,
        request_id: str,
        *,
        may_have_been_sent: bool,
        cause: Exception,
    ) -> None:
        when = "after" if may_have_been_sent else "before"
        super().__init__(
            f"redis failed {when} request {request_id!s} was published to "
            f"runner {runner_id!s}: {cause}"
        )
        self.runner_id = runner_id
        self.request_id = request_id
        self.may_have_been_sent = may_have_been_sent


class CommandRelayService:
    """
    Handles command/response routing via Redis pub/sub.

    Channels:
    - runner:commands:{runner_id} - Frontend -> Runner commands
    - runner:responses:{runner_id} - Runner -> Frontend responses
    """

    def __init__(
        self,
        redis_client: aioredis.Redis,
        registry: WebSocketConnectionRegistry,
    ):
        self._redis = redis_client
        self._registry = registry
        # runner_id -> asyncio.Task (listener tasks)
        self._runner_listeners: dict[str, asyncio.Task] = {}
        self._frontend_listeners: dict[str, asyncio.Task] = {}

    @staticmethod
    def runner_channel(runner_id: str) -> str:
        """Redis channel carrying frontend -> runner commands for ``runner_id``.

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
        Send a command from frontend to runner via Redis pub/sub.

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
            True if published, False if runner not connected (local gate) or
            the publish failed.
        """
        if require_local_connection and not self._registry.can_send_to_runner(
            runner_id, path="command", message_type=command.get("type")
        ):
            return False

        channel = self.runner_channel(runner_id)
        try:
            await self._redis.publish(channel, json.dumps(command))
            logger.debug(
                "command_sent_to_runner",
                runner_id=runner_id,
                command_type=command.get("type"),
            )
            return True
        except Exception as e:
            logger.error(
                "command_send_failed",
                runner_id=runner_id,
                error=str(e),
            )
            return False

    async def send_response_to_frontends(
        self, runner_id: str, response: dict[str, Any]
    ) -> None:
        """
        Send a response from runner to all connected frontends via Redis pub/sub.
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
                across replicas plus the dispatch timeout. Set ``False`` when
                the runner's WS may terminate on a *different* backend replica
                (e.g. the mobile remote-runner relay) so dispatch is not
                falsely rejected just because the runner isn't local.

        Returns:
            The parsed JSON response dict whose ``request_id`` field matches.

        Raises:
            RunnerNotConnectedError: Runner is not registered as connected at
                dispatch time (only when ``require_local_connection`` is
                ``True``).
            RunnerCommandTimeoutError: No matching response arrived within
                ``timeout_s``.
            RunnerDispatchBusError: Redis failed; ``may_have_been_sent`` says
                whether the command can have left.
        """
        if require_local_connection and not self._registry.can_send_to_runner(
            runner_id, path="dispatch", message_type=command.get("command")
        ):
            raise RunnerNotConnectedError(runner_id)

        response_channel = f"runner:responses:{runner_id}"
        command_channel = f"runner:commands:{runner_id}"

        # Subscribe BEFORE publishing to avoid losing a fast response.
        pubsub = self._redis.pubsub()
        may_have_been_sent = False
        try:
            await pubsub.subscribe(response_channel)
            logger.debug(
                "dispatch_subscribed",
                runner_id=runner_id,
                request_id=request_id,
                channel=response_channel,
            )

            payload = {**command, "request_id": request_id}
            may_have_been_sent = True
            try:
                await self._redis.publish(command_channel, json.dumps(payload))
            except Exception as e:
                logger.error(
                    "dispatch_publish_failed",
                    runner_id=runner_id,
                    request_id=request_id,
                    error=str(e),
                )
                raise

            deadline = time.monotonic() + timeout_s
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                # Poll with a 1s cap so cancellation is responsive.
                wait_s = min(1.0, remaining)
                msg = await pubsub.get_message(
                    ignore_subscribe_messages=True,
                    timeout=wait_s,
                )
                if msg is None:
                    continue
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

            raise RunnerCommandTimeoutError(runner_id, request_id, timeout_s)
        except RunnerCommandTimeoutError:
            # A ``TimeoutError`` is an ``OSError``; this one is not Redis's.
            raise
        except (RedisError, OSError) as e:
            raise RunnerDispatchBusError(
                runner_id,
                request_id,
                may_have_been_sent=may_have_been_sent,
                cause=e,
            ) from e
        finally:
            try:
                await pubsub.unsubscribe(response_channel)
            except Exception:  # noqa: BLE001 - best effort cleanup
                pass
            try:
                await pubsub.close()
            except Exception:  # noqa: BLE001 - best effort cleanup
                pass

    async def start_runner_listener(
        self,
        runner_id: str,
        runner_websocket: WebSocket,
        send_fn: Callable[[dict[str, Any]], Coroutine[Any, Any, None]] | None = None,
    ) -> asyncio.Task:
        """
        Start listening for commands from frontend and forward to runner.

        Args:
            runner_id: Runner connection ID.
            runner_websocket: Runner's WebSocket connection.
            send_fn: Optional synchronized send function. If provided, used instead
                of calling runner_websocket.send_json directly, to avoid concurrent
                sends from multiple relay services on the same WebSocket.

        Returns the listener task.
        """
        listener_task = asyncio.create_task(
            self._listen_for_commands(runner_id, runner_websocket, send_fn=send_fn)
        )
        self._runner_listeners[runner_id] = listener_task
        return listener_task

    async def stop_runner_listener(self, runner_id: str) -> None:
        """Stop the runner command listener."""
        if runner_id in self._runner_listeners:
            self._runner_listeners[runner_id].cancel()
            del self._runner_listeners[runner_id]

    async def start_frontend_listener(
        self, runner_id: str, frontend_websocket: WebSocket
    ) -> asyncio.Task:
        """
        Start listening for responses from runner and forward to frontend.

        Returns the listener task.
        """
        listener_key = f"{runner_id}:{id(frontend_websocket)}"
        listener_task = asyncio.create_task(
            self._listen_for_responses(runner_id, frontend_websocket, listener_key)
        )
        self._frontend_listeners[listener_key] = listener_task
        return listener_task

    async def stop_frontend_listener(
        self, runner_id: str, frontend_websocket: WebSocket
    ) -> None:
        """Stop a frontend response listener."""
        listener_key = f"{runner_id}:{id(frontend_websocket)}"
        if listener_key in self._frontend_listeners:
            self._frontend_listeners[listener_key].cancel()
            del self._frontend_listeners[listener_key]

    async def notify_frontends(self, runner_id: str, message: dict[str, Any]) -> None:
        """Notify all connected frontends with a message directly (not via pub/sub)."""
        websockets = self._registry.get_frontend_websockets(runner_id)
        if not websockets:
            return

        failed = []
        for ws in websockets:
            try:
                await ws.send_json(message)
            except Exception:
                failed.append(ws)

        # Clean up failed connections
        for ws in failed:
            self._registry.unregister_frontend(runner_id, ws)

    async def _listen_for_commands(
        self,
        runner_id: str,
        runner_websocket: WebSocket,
        send_fn: Callable[[dict[str, Any]], Coroutine[Any, Any, None]] | None = None,
    ) -> None:
        """Listen for commands from frontend and forward to runner."""
        channel = f"runner:commands:{runner_id}"
        pubsub = self._redis.pubsub()

        async def _send(data: dict[str, Any]) -> None:
            if send_fn is not None:
                await send_fn(data)
            else:
                await runner_websocket.send_json(data)

        try:
            await pubsub.subscribe(channel)
            logger.info(
                "runner_command_listener_started",
                runner_id=runner_id,
                channel=channel,
            )

            async for message in pubsub.listen():
                if message["type"] == "message":
                    try:
                        command = json.loads(message["data"])
                        await _send(command)
                        logger.debug(
                            "command_forwarded_to_runner",
                            runner_id=runner_id,
                            command_type=command.get("type"),
                        )
                    except BENIGN_SEND_EXCEPTIONS as e:
                        logger.info(
                            "runner_ws_disconnected_during_command_forward",
                            runner_id=runner_id,
                            error=str(e),
                        )
                        break
                    except Exception as e:
                        logger.error(
                            "command_forward_failed",
                            runner_id=runner_id,
                            error=str(e),
                        )
                        # Continue processing — don't break on transient errors
                        continue

        except asyncio.CancelledError:
            logger.info(
                "runner_command_listener_cancelled",
                runner_id=runner_id,
            )
        except Exception as e:
            logger.error(
                "runner_command_listener_error",
                runner_id=runner_id,
                error=str(e),
            )
        finally:
            await pubsub.unsubscribe(channel)
            await pubsub.close()

    async def _listen_for_responses(
        self, runner_id: str, frontend_websocket: WebSocket, listener_key: str
    ) -> None:
        """Listen for responses from runner and forward to frontend."""
        channel = f"runner:responses:{runner_id}"
        pubsub = self._redis.pubsub()

        try:
            await pubsub.subscribe(channel)
            logger.info(
                "frontend_response_listener_started",
                runner_id=runner_id,
                channel=channel,
            )

            async for message in pubsub.listen():
                if message["type"] == "message":
                    try:
                        response = json.loads(message["data"])
                        await frontend_websocket.send_json(response)
                        logger.debug(
                            "response_forwarded_to_frontend",
                            runner_id=runner_id,
                            response_type=response.get("type"),
                        )
                    except BENIGN_SEND_EXCEPTIONS as e:
                        logger.info(
                            "frontend_ws_disconnected_during_response_forward",
                            runner_id=runner_id,
                            error=str(e),
                        )
                        break
                    except Exception as e:
                        logger.error(
                            "response_forward_failed",
                            runner_id=runner_id,
                            error=str(e),
                        )
                        continue

        except asyncio.CancelledError:
            logger.info(
                "frontend_response_listener_cancelled",
                runner_id=runner_id,
            )
        except Exception as e:
            logger.error(
                "frontend_response_listener_error",
                runner_id=runner_id,
                error=str(e),
            )
        finally:
            await pubsub.unsubscribe(channel)
            await pubsub.close()
