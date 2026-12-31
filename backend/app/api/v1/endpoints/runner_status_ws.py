"""
WebSocket endpoint for real-time runner status updates.

The frontend opens this WS to receive a snapshot of the user's runners
plus a stream of status events (``runner_connected``,
``runner_disconnected``, ``runner.woke``, ``runner_name_updated``, ...).

URL: ``ws://localhost:8000/api/v1/runners/status?token=<jwt>``

Authentication: JWT access token via the ``token`` query parameter (web
browsers cannot set Authorization headers on WebSocket handshakes).

Response format:
- ``initial_state``: ``{ "type": "initial_state", "runners": [Runner] }``
  using the canonical wire shape from ``qontinui_schemas``.
- All subsequent messages are forwarded verbatim from the per-user Redis
  pub/sub channel ``runner:status:updates:{user_id}``.
"""

import asyncio
import json
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, WebSocket, status
from redis import asyncio as aioredis
from redis.asyncio.client import PubSub
from starlette.websockets import WebSocketState

from app.api.deps import accept_ws, get_current_user_from_ws, resolve_ws_bearer
from app.api.v1.endpoints.devices import devices_to_wire
from app.config.redis_config import RedisConfig
from app.core.config import settings
from app.core.redis_pubsub import listen, release_pubsub, subscribe
from app.crud import runner_crud
from app.websockets.auth_failure import classify_ws_auth_failure
from app.websockets.safe_send import (
    BENIGN_SEND_EXCEPTIONS,
    safe_close,
    safe_send_json,
)

logger = structlog.get_logger(__name__)

router = APIRouter()


@router.websocket("/runners/status")
async def websocket_runner_status(
    websocket: WebSocket,
    subscriber: aioredis.Redis = Depends(RedisConfig.get_subscriber_client),
) -> None:
    """Stream runner status updates to one user."""
    # Short-circuit when Redis is disabled (e.g. CI without a Redis service
    # container). Without this guard the handler keeps trying to subscribe to
    # a non-existent localhost:6379 and floods logs with ConnectionRefusedError.
    # Mirrors the precedent in device_bridge_ws.py.
    if not settings.REDIS_ENABLED:
        # safe_close also covers the pre-accept (CONNECTING) state — a client
        # that vanishes during this rejection close must not raise out of the
        # handler (same tolerant contract as the post-accept rejects below).
        await safe_close(
            websocket,
            status.WS_1008_POLICY_VIOLATION,
            reason="Runner status stream requires Redis.",
        )
        return

    token, _carrier = resolve_ws_bearer(websocket)
    await accept_ws(websocket)

    if not token:
        await safe_send_json(
            websocket, {"type": "error", "error": "Missing authentication token"}
        )
        await safe_close(websocket, 1008, reason="Missing authentication token")
        return

    try:
        user = await get_current_user_from_ws(token)
    except Exception as e:
        if failure := classify_ws_auth_failure(e):
            logger.error("runner_status_ws_auth_failed", **failure.log_fields)
            await safe_send_json(websocket, {"type": "error", "error": failure.message})
            await safe_close(websocket, failure.code, reason=failure.reason)
            return
        logger.error("runner_status_ws_auth_failed", error=str(e))
        await safe_send_json(
            websocket, {"type": "error", "error": "Authentication failed"}
        )
        await safe_close(websocket, 1008, reason="Authentication failed")
        return

    # Send the initial snapshot using the canonical Runner wire shape.
    from app.db.session import AsyncSessionLocal

    try:
        async with AsyncSessionLocal() as db:
            runners = await runner_crud.list_runners(db, user.id)
            wire_runners = [
                w.model_dump(mode="json") for w in await devices_to_wire(db, runners)
            ]

            await websocket.send_json(
                {
                    "type": "initial_state",
                    "runners": wire_runners,
                }
            )
    except Exception as e:
        logger.error(
            "runner_status_ws_initial_state_failed",
            error=str(e),
            user_id=str(user.id),
        )
        await safe_send_json(
            websocket, {"type": "error", "error": "Failed to load initial state"}
        )

    pubsub = subscriber.pubsub()
    # Events can be hours apart, so only a pending receive notices a closed page.
    tasks = [
        asyncio.create_task(_forward_status(websocket, pubsub, user.id)),
        asyncio.create_task(_until_disconnected(websocket)),
    ]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks:
            task.cancel()
        try:
            for result in await asyncio.gather(*tasks, return_exceptions=True):
                if isinstance(result, Exception):
                    logger.error(
                        "runner_status_ws_task_failed",
                        error=str(result),
                        error_type=type(result).__name__,
                        user_id=str(user.id),
                    )
        finally:
            await release_pubsub(pubsub)


async def _until_disconnected(websocket: WebSocket) -> None:
    while (await websocket.receive())["type"] != "websocket.disconnect":
        pass


async def _forward_status(websocket: WebSocket, pubsub: PubSub, user_id: UUID) -> None:
    """Forward the user's status events to the page until either side ends."""
    channel = f"runner:status:updates:{user_id}"
    confirmed = False

    try:
        await subscribe(pubsub, channel)
        async for message in listen(pubsub):
            if websocket.client_state != WebSocketState.CONNECTED:
                break
            if message["type"] == "subscribe":
                if confirmed:
                    # Redis reconnected, and events may have been missed. The page
                    # reconnects on a close and gets a fresh snapshot.
                    await safe_close(
                        websocket,
                        status.WS_1012_SERVICE_RESTART,
                        reason="Redis reconnected",
                    )
                    break
                confirmed = True
            if message["type"] == "message":
                try:
                    data = json.loads(message["data"])
                    if websocket.client_state == WebSocketState.CONNECTED:
                        await websocket.send_json(data)
                    else:
                        break
                except json.JSONDecodeError as e:
                    logger.error(
                        "runner_status_ws_invalid_message",
                        error=str(e),
                        user_id=str(user_id),
                    )
                except BENIGN_SEND_EXCEPTIONS:
                    break
                except Exception as e:
                    logger.error(
                        "runner_status_ws_send_failed",
                        error=str(e),
                        error_type=type(e).__name__,
                        user_id=str(user_id),
                    )
                    if websocket.client_state != WebSocketState.CONNECTED:
                        break
                    await asyncio.sleep(0.1)
    except BENIGN_SEND_EXCEPTIONS:
        pass
    except Exception as e:
        logger.error(
            "runner_status_ws_error",
            error=str(e),
            error_type=type(e).__name__,
            user_id=str(user_id),
        )
