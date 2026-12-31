"""
Terminal Relay Service for mobile-runner terminal communication.

Handles terminal I/O routing via Redis pub/sub channels.
"""

import asyncio
import json
from typing import Any

import structlog
from fastapi import WebSocket
from redis import asyncio as aioredis

from app.core.redis_pubsub import listen, release_pubsub, subscribe
from app.services.runner.connection_registry import WebSocketConnectionRegistry
from app.services.runner.runner_send import RunnerSend
from app.websockets.safe_send import BENIGN_SEND_EXCEPTIONS

logger = structlog.get_logger(__name__)


class TerminalRelayService:
    """
    Handles terminal I/O routing via Redis pub/sub.

    Channels:
    - runner:terminal:{runner_id} - Mobile -> Runner terminal messages
    - runner:terminal_response:{runner_id} - Runner -> Mobile terminal responses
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
        # listener key -> asyncio.Task
        self._mobile_listeners: dict[str, asyncio.Task] = {}

    @staticmethod
    def runner_channel(runner_id: str) -> str:
        """Redis channel carrying mobile -> runner terminal I/O for ``runner_id``.

        Exposed so the manager can multiplex this relay's runner-direction
        channel onto a single shared pubsub connection (see
        ``RunnerWebSocketManager.register``) instead of this service opening a
        dedicated pooled pubsub per runner.
        """
        return f"runner:terminal:{runner_id}"

    async def send_terminal_to_runner(
        self, runner_id: str, message: dict[str, Any]
    ) -> bool:
        """
        Send a terminal message from mobile to runner via Redis pub/sub.

        Returns:
            True if the runner's inbound listener received it, False if the
            runner is not connected — which includes a runner whose registry
            entry is stale or whose subscription is away — or if the send
            failed. :meth:`try_send_terminal_to_runner` tells those apart.
        """
        sent = await self.try_send_terminal_to_runner(runner_id, message)
        return sent is RunnerSend.SENT

    async def try_send_terminal_to_runner(
        self, runner_id: str, message: dict[str, Any]
    ) -> RunnerSend:
        """:meth:`send_terminal_to_runner`, saying why a message was not sent."""
        # The liveness gate, NOT ``is_runner_connected``: the latter answers
        # registration, and a registry entry outlives its socket whenever the
        # device-WS teardown took the superseded path and skipped
        # ``manager.unregister`` (see ``is_runner_socket_live``). Returning
        # True there is a FALSE RECEIPT: the remote terminal relay reads it as
        # "forwarded", logs ``remote_terminal_attach_forwarded`` as a success,
        # and never emits the ``target_not_connected`` refusal that exists for
        # exactly this case, so the source waits out its 20s attach timeout
        # in silence.
        if not self._registry.can_send_to_runner(
            runner_id, path="terminal", message_type=message.get("type")
        ):
            return RunnerSend.NOT_CONNECTED

        channel = f"runner:terminal:{runner_id}"
        try:
            if not await self._redis.publish(channel, json.dumps(message)):
                logger.warning(
                    "runner_send_reached_nobody",
                    runner_id=runner_id,
                    channel=channel,
                    message_type=message.get("type"),
                )
                return RunnerSend.NOT_CONNECTED
            logger.debug(
                "terminal_sent_to_runner",
                runner_id=runner_id,
                message_type=message.get("type"),
            )
            return RunnerSend.SENT
        except Exception as e:
            logger.error(
                "terminal_send_failed",
                runner_id=runner_id,
                error=str(e),
            )
            return RunnerSend.FAILED

    async def send_response_to_mobiles(
        self, runner_id: str, response: dict[str, Any]
    ) -> None:
        """
        Send a response from runner to all connected mobiles via Redis pub/sub.
        """
        channel = f"runner:terminal_response:{runner_id}"
        try:
            await self._redis.publish(channel, json.dumps(response))
            logger.debug(
                "terminal_response_published",
                runner_id=runner_id,
                response_type=response.get("type"),
            )
        except Exception as e:
            logger.error(
                "terminal_response_publish_failed",
                runner_id=runner_id,
                error=str(e),
            )

    async def start_mobile_listener(
        self, runner_id: str, mobile_websocket: WebSocket
    ) -> asyncio.Task:
        """
        Start listening for responses from runner and forward to mobile.

        Returns the listener task.
        """
        listener_key = f"{runner_id}:{id(mobile_websocket)}"
        listener_task = asyncio.create_task(
            self._listen_for_responses(runner_id, mobile_websocket, listener_key)
        )
        self._mobile_listeners[listener_key] = listener_task
        return listener_task

    async def stop_mobile_listener(
        self, runner_id: str, mobile_websocket: WebSocket
    ) -> None:
        """Stop a mobile response listener."""
        listener_key = f"{runner_id}:{id(mobile_websocket)}"
        if listener_key in self._mobile_listeners:
            self._mobile_listeners[listener_key].cancel()
            del self._mobile_listeners[listener_key]

    async def notify_mobiles(self, runner_id: str, message: dict[str, Any]) -> None:
        """Notify all connected mobiles with a message via the response channel."""
        channel = f"runner:terminal_response:{runner_id}"
        try:
            await self._redis.publish(channel, json.dumps(message))
            logger.debug(
                "terminal_mobiles_notified",
                runner_id=runner_id,
                message_type=message.get("type"),
            )
        except Exception as e:
            logger.error(
                "terminal_mobile_notify_failed",
                runner_id=runner_id,
                error=str(e),
            )

    async def _listen_for_responses(
        self, runner_id: str, mobile_websocket: WebSocket, listener_key: str
    ) -> None:
        """Listen for responses from runner and forward to mobile."""
        channel = f"runner:terminal_response:{runner_id}"
        pubsub = self._subscriber.pubsub()

        try:
            await subscribe(pubsub, channel)
            logger.info(
                "mobile_terminal_response_listener_started",
                runner_id=runner_id,
                channel=channel,
            )

            async for message in listen(pubsub):
                if message["type"] == "message":
                    try:
                        response = json.loads(message["data"])
                        await mobile_websocket.send_json(response)
                        logger.debug(
                            "terminal_response_forwarded_to_mobile",
                            runner_id=runner_id,
                            response_type=response.get("type"),
                        )
                    except BENIGN_SEND_EXCEPTIONS as e:
                        logger.info(
                            "mobile_ws_disconnected_during_terminal_response_forward",
                            runner_id=runner_id,
                            error=str(e),
                        )
                        break
                    except Exception as e:
                        logger.error(
                            "terminal_response_forward_to_mobile_failed",
                            runner_id=runner_id,
                            error=str(e),
                        )
                        continue

        except asyncio.CancelledError:
            logger.info(
                "mobile_terminal_response_listener_cancelled",
                runner_id=runner_id,
            )
            raise
        except Exception as e:
            logger.error(
                "mobile_terminal_response_listener_error",
                runner_id=runner_id,
                error=str(e),
            )
        finally:
            await release_pubsub(pubsub)
