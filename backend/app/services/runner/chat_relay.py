"""
Chat Relay Service for mobile-runner chat communication.

Handles chat message routing via Redis pub/sub channels.
"""

import asyncio
import json
from typing import Any

import structlog
from fastapi import WebSocket, status
from redis import asyncio as aioredis

from app.core.redis_pubsub import ReconnectWatch, listen, release_pubsub, subscribe
from app.services.runner.connection_registry import WebSocketConnectionRegistry
from app.services.runner.runner_send import RunnerSend
from app.websockets.safe_send import BENIGN_SEND_EXCEPTIONS, safe_close

logger = structlog.get_logger(__name__)


class ChatRelayService:
    """
    Handles chat message routing via Redis pub/sub.

    Channels:
    - runner:chat:{runner_id} - Mobile -> Runner chat messages
    - runner:chat_response:{runner_id} - Runner -> Mobile chat responses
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
        """Redis channel carrying mobile -> runner chat messages for ``runner_id``.

        Exposed so the manager can multiplex this relay's runner-direction
        channel onto a single shared pubsub connection (see
        ``RunnerWebSocketManager.register``) instead of this service opening a
        dedicated pooled pubsub per runner.
        """
        return f"runner:chat:{runner_id}"

    async def send_chat_to_runner(
        self, runner_id: str, message: dict[str, Any]
    ) -> bool:
        """
        Send a chat message from mobile to runner via Redis pub/sub.

        Returns:
            True if the runner's inbound listener received it, False if the
            runner is not connected — which includes a runner whose registry
            entry is stale or whose subscription is away — or if the send
            failed. :meth:`try_send_chat_to_runner` tells those apart.
        """
        sent = await self.try_send_chat_to_runner(runner_id, message)
        return sent is RunnerSend.SENT

    async def try_send_chat_to_runner(
        self, runner_id: str, message: dict[str, Any]
    ) -> RunnerSend:
        """:meth:`send_chat_to_runner`, saying why a message was not sent."""
        # The liveness gate, not ``is_runner_connected`` — the same false
        # receipt ``TerminalRelayService`` closed: the REST chat routes answer
        # HTTP 200 ``status: forwarded`` off this bool, and a registered-but-
        # dead socket would otherwise turn a 503 into a message that silently
        # goes nowhere.
        if not self._registry.can_send_to_runner(
            runner_id, path="chat", message_type=message.get("type")
        ):
            return RunnerSend.NOT_CONNECTED

        channel = f"runner:chat:{runner_id}"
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
                "chat_sent_to_runner",
                runner_id=runner_id,
                message_type=message.get("type"),
            )
            return RunnerSend.SENT
        except Exception as e:
            logger.error(
                "chat_send_failed",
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
        channel = f"runner:chat_response:{runner_id}"
        try:
            await self._redis.publish(channel, json.dumps(response))
            logger.debug(
                "chat_response_published",
                runner_id=runner_id,
                response_type=response.get("type"),
            )
        except Exception as e:
            logger.error(
                "chat_response_publish_failed",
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
        """Notify all connected mobiles with a message directly (not via pub/sub)."""
        # Mobile websockets are tracked by their listener keys
        # We iterate over listeners for this runner_id and send directly
        # Note: Unlike frontends, mobiles don't have a registry - they use pub/sub
        # For direct notification, publish to the response channel
        channel = f"runner:chat_response:{runner_id}"
        try:
            await self._redis.publish(channel, json.dumps(message))
            logger.debug(
                "mobiles_notified",
                runner_id=runner_id,
                message_type=message.get("type"),
            )
        except Exception as e:
            logger.error(
                "mobile_notify_failed",
                runner_id=runner_id,
                error=str(e),
            )

    async def _listen_for_responses(
        self, runner_id: str, mobile_websocket: WebSocket, listener_key: str
    ) -> None:
        """Listen for responses from runner and forward to mobile.

        Closes the socket when it ends by itself. What was published in the
        meantime is lost, and the client connects again and asks for the state.
        """
        channel = f"runner:chat_response:{runner_id}"
        pubsub = self._subscriber.pubsub()
        watch = ReconnectWatch()
        reason = "Redis subscription lost"

        try:
            await subscribe(pubsub, channel)
            logger.info(
                "mobile_response_listener_started",
                runner_id=runner_id,
                channel=channel,
            )

            async for message in listen(pubsub):
                if watch.reconnected(message):
                    reason = "Redis reconnected"
                    break
                if message["type"] == "message":
                    try:
                        response = json.loads(message["data"])
                        await mobile_websocket.send_json(response)
                        logger.debug(
                            "response_forwarded_to_mobile",
                            runner_id=runner_id,
                            response_type=response.get("type"),
                        )
                    except BENIGN_SEND_EXCEPTIONS as e:
                        logger.info(
                            "mobile_ws_disconnected_during_response_forward",
                            runner_id=runner_id,
                            error=str(e),
                        )
                        break
                    except Exception as e:
                        logger.error(
                            "response_forward_to_mobile_failed",
                            runner_id=runner_id,
                            error=str(e),
                        )
                        # Continue processing — don't break on transient errors
                        continue

        except asyncio.CancelledError:
            logger.info(
                "mobile_response_listener_cancelled",
                runner_id=runner_id,
            )
            raise
        except Exception as e:
            logger.error(
                "mobile_response_listener_error",
                runner_id=runner_id,
                error=str(e),
            )
        finally:
            await release_pubsub(pubsub)
        await safe_close(
            mobile_websocket, status.WS_1012_SERVICE_RESTART, reason=reason
        )
