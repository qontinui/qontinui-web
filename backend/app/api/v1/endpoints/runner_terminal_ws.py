"""
WebSocket endpoint for mobile-to-runner terminal communication.

Allows mobile clients to send terminal I/O to a runner identified by
``runner.id`` (UUID) and receive real-time terminal output.
"""

from typing import Any
from uuid import UUID

import structlog
from fastapi import APIRouter, WebSocket
from pydantic import BaseModel, Field, ValidationError
from qontinui_schemas.common import utc_now
from sqlalchemy import select

from app.api.deps import accept_ws, get_current_user_from_ws, resolve_ws_bearer
from app.config.redis_config import get_redis
from app.db.session import AsyncSessionLocal
from app.models.device import Device
from app.models.user import User
from app.services.runner import user_session_end
from app.services.runner.terminal_relay import TerminalSend
from app.services.runner_websocket_manager import get_runner_websocket_manager
from app.websockets.auth_failure import classify_ws_auth_failure
from app.websockets.safe_send import BENIGN_SEND_EXCEPTIONS, reject

router = APIRouter()
logger = structlog.get_logger(__name__)

# Provenance stamp on every end/close/input frame this path forwards. The
# fields of a forwarded frame are rebuilt below from a closed set, so a client
# cannot supply its own ``origin``.
ORIGIN_USER_SESSION = "user_session"
_STAMPED_TYPES = frozenset({"terminal_end", "terminal_close", "terminal_input"})

# Typed connect-time rejection codes (carried in the close reason's prefix and
# as ``code`` in the error frame; see ``safe_send.reject``). The fourth,
# ``authentication_unavailable``, is ``auth_failure.WS_AUTHENTICATION_UNAVAILABLE``.
CODE_AUTHENTICATION_REQUIRED = "authentication_required"
CODE_AUTHENTICATION_FAILED = "authentication_failed"
CODE_RUNNER_NOT_OWNED = "runner_not_owned"

# ``code`` and ``message`` of the error frame for a message that did not reach
# the runner as far as this end can tell. Only the first says that nothing was
# sent. After the second the outcome is as unknown as that of a runner which was
# asked and did not reply (``end_reply_timeout``).
_NOT_SENT = {
    TerminalSend.NOT_CONNECTED: ("runner_not_connected", "Runner is not connected."),
    TerminalSend.FAILED: (
        "runner_send_failed",
        "Sending it to the runner failed. It may have been sent all the same.",
    ),
}


class TerminalMessage(BaseModel):
    """Message format for mobile-to-runner terminal communication."""

    type: str
    terminal_id: str | None = None
    data: str | None = None  # base64 encoded terminal input
    cols: int | None = None
    rows: int | None = None
    title: str | None = None
    working_dir: str | None = None
    request_id: str | None = None
    params: dict = Field(default_factory=dict)
    # ``terminal_end`` only: the target session to end, and whether to force.
    session_id: str | None = None
    force: Any = None


@router.websocket("/{runner_id}/terminal")
async def websocket_runner_terminal_endpoint(
    websocket: WebSocket,
    runner_id: UUID,
) -> None:
    """WebSocket endpoint for mobile → runner terminal relay.

    URL: ``ws://localhost:8000/api/v1/runners/{runner_id}/terminal``
    Auth: :func:`app.api.deps.resolve_ws_bearer` (header, ``qontinui.bearer``
    subprotocol, the legacy ``?token=``, then the ``access_token`` cookie).
    """
    auth_token, _carrier = resolve_ws_bearer(websocket, allow_cookie=True)
    await accept_ws(websocket)

    user: User | None = None
    manager = None

    try:
        if not auth_token:
            await reject(
                websocket,
                "Authentication required.",
                error_code=CODE_AUTHENTICATION_REQUIRED,
            )
            return

        try:
            user = await get_current_user_from_ws(auth_token)
        except Exception as e:
            if failure := classify_ws_auth_failure(e):
                logger.error("runner_terminal_ws_auth_failed", **failure.log_fields)
                await reject(
                    websocket,
                    failure.message,
                    failure.code,
                    error_code=failure.error_code,
                )
                return
            logger.error("runner_terminal_ws_auth_failed", error=str(e))
            await reject(
                websocket,
                "Authentication failed",
                error_code=CODE_AUTHENTICATION_FAILED,
            )
            return

        async with AsyncSessionLocal() as db:
            query = select(Device).where(
                Device.device_id == runner_id, Device.user_id == user.id
            )
            result = await db.execute(query)
            runner = result.scalar_one_or_none()

        if not runner:
            await reject(
                websocket,
                "Runner not found or not owned by you",
                error_code=CODE_RUNNER_NOT_OWNED,
            )
            return

        redis = await get_redis()
        manager = await get_runner_websocket_manager(redis)
        runner_connected = await manager.connect_mobile_terminal(
            runner_id, websocket, user.id
        )

        await websocket.send_json(
            {
                "type": "connected",
                "runner_id": str(runner_id),
                "runner_connected": runner_connected,
                "timestamp": utc_now().isoformat(),
            }
        )

        if not runner_connected:
            await websocket.send_json(
                {
                    "type": "warning",
                    "message": (
                        "Runner is not currently connected. Terminal commands"
                        " cannot be delivered until the runner reconnects."
                    ),
                }
            )

        while True:
            try:
                data = await websocket.receive_json()
                try:
                    message = TerminalMessage(**data)
                except ValidationError as e:
                    await websocket.send_json(
                        {"type": "error", "message": f"Invalid message format: {e}"}
                    )
                    continue

                if message.type == "ping":
                    await websocket.send_json(
                        {"type": "pong", "timestamp": utc_now().isoformat()}
                    )
                    continue

                # Forward typed terminal messages to the runner verbatim.
                msg_to_runner: dict = {
                    "type": message.type,
                    "terminal_id": message.terminal_id,
                    "data": message.data,
                    "cols": message.cols,
                    "rows": message.rows,
                    "title": message.title,
                    "working_dir": message.working_dir,
                    "request_id": message.request_id,
                    "timestamp": utc_now().isoformat(),
                }
                if message.type in _STAMPED_TYPES:
                    msg_to_runner["origin"] = ORIGIN_USER_SESSION
                if message.type == "terminal_end":
                    if not message.request_id:
                        await websocket.send_json(
                            {
                                "type": "error",
                                "code": "request_id_required",
                                "message": "terminal_end requires a request_id.",
                            }
                        )
                        continue
                    msg_to_runner["session_id"] = message.session_id
                    # Only the JSON literal ``true`` forces, as the remote
                    # relay does: anything else fails toward the graceful end.
                    msg_to_runner["force"] = message.force is True
                    # Register BEFORE forwarding: the answer can race back on
                    # the device socket before the send returns.
                    #
                    # Deliberate: a ``terminal_ended`` arriving AFTER the TTL
                    # expired its entry is no longer claimed here, so it falls
                    # through to the device router's existing arms (the remote
                    # relay). The asker already got ``end_reply_timeout`` and
                    # that outcome is declared unknown; late answers are not
                    # replayed to it.
                    refused = user_session_end.register(
                        runner_id, message.request_id, websocket
                    )
                    if refused is not None:
                        # Nothing is forwarded: the end was not sent.
                        await websocket.send_json(
                            {
                                "type": "error",
                                "code": refused,
                                "request_id": message.request_id,
                                "message": "terminal_end not sent: " + refused,
                            }
                        )
                        continue
                sent = await manager.try_send_terminal(runner_id, msg_to_runner)
                if sent is TerminalSend.SENT:
                    continue
                if message.type == "terminal_end":
                    user_session_end.claim(runner_id, message.request_id, websocket)
                code, text = _NOT_SENT[sent]
                await websocket.send_json(
                    {
                        "type": "error",
                        "code": code,
                        "message": text,
                        "request_id": message.request_id,
                    }
                )
            except BENIGN_SEND_EXCEPTIONS:
                break
            except Exception as e:
                logger.error(
                    "runner_terminal_ws_error",
                    runner_id=str(runner_id),
                    error=str(e),
                )
                try:
                    await websocket.send_json(
                        {
                            "type": "error",
                            "message": "Internal server error processing terminal message",
                        }
                    )
                except Exception:
                    break
    except Exception as e:
        logger.error(
            "runner_terminal_ws_fatal",
            runner_id=str(runner_id),
            error=str(e),
        )
    finally:
        user_session_end.drop_socket(websocket)
        if manager:
            await manager.disconnect_mobile_terminal(runner_id, websocket)
        try:
            await websocket.close()
        except Exception:
            pass
