"""Expo push notification dispatch service.

Sends push notifications to mobile devices via the Expo Push API.
Called as a background task after workflow events are ingested
(:func:`dispatch_push_for_event`, fire-and-forget), by coord through
``POST /api/v1/internal/coord-push`` (:func:`send_push_notifications_with_result`,
which reports per-request counts so coord can record the item's push state),
and by the spend alerts (:func:`send_push_tickets` plus
:func:`get_push_receipts`, which keep each message's ticket so a later tick can
learn from Expo's receipt whether the phone was reached).
"""

from dataclasses import dataclass, field

import httpx
import structlog
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.log_sanitizer import REDACTED_VALUE
from app.models.push_device import PushDevice
from app.models.workflow_event import WorkflowEvent, is_telemetry

logger = structlog.get_logger(__name__)

EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"
EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts"

# Map event types to human-readable titles and notification categories
EVENT_DISPLAY = {
    "run_started": {"title": "Run Started", "category": "run"},
    "run_completed": {"title": "Run Completed", "category": "run"},
    "run_failed": {"title": "Run Failed", "category": "run"},
    "session_completed": {"title": "Session Completed", "category": "session"},
    "terminal_exited": {"title": "Terminal Exited", "category": "terminal"},
    "step_completed": {"title": "Step Completed", "category": "step"},
    "hitl_question_pending": {"title": "Action Required", "category": "hitl"},
    "runner_crashed": {"title": "Runner Crashed", "category": "runner"},
    "runner_recovered": {"title": "Runner Recovered", "category": "runner"},
    "build_failed": {"title": "Build Failed", "category": "build"},
    "verification_failed": {"title": "Verification Failed", "category": "verification"},
    "phase_completed": {"title": "Phase Completed", "category": "phase"},
}

# Event types that warrant high-priority notifications
HIGH_PRIORITY_EVENTS = {
    "run_failed",
    "hitl_question_pending",
    "runner_crashed",
    "build_failed",
    "verification_failed",
}


def build_deep_link(event: WorkflowEvent) -> str:
    """Build a deep link URL for the notification.

    Returns an Expo deep link that the mobile app can handle to navigate
    to the relevant screen.
    """
    event_type = event.event_type
    run_id = event.run_id

    if event_type == "terminal_exited":
        return "qontinui://terminal"
    elif event_type == "hitl_question_pending" and run_id:
        return f"qontinui://run/{run_id}/hitl"
    elif run_id:
        return f"qontinui://run/{run_id}"
    else:
        return "qontinui://events"


async def get_user_push_tokens(db: AsyncSession, user_id) -> list[str]:
    """Get all active push tokens for a user."""
    result = await db.execute(
        select(PushDevice.push_token).where(
            PushDevice.user_id == user_id,
            PushDevice.is_active == True,  # noqa: E712
        )
    )
    return [row[0] for row in result.fetchall()]


@dataclass
class PushResult:
    """What one Expo send actually achieved, counted from Expo's tickets.

    ``accepted`` counts tickets with ``status: "ok"`` — Expo ACCEPTED the
    message, which is not proof the phone displayed it (receipts are not
    polled). ``failed`` counts every message that did not get an ``ok``
    ticket, including the whole batch on a network error or a non-200.
    ``deactivated`` counts tokens switched to ``is_active = False`` because
    their ticket said ``DeviceNotRegistered``. ``errors`` holds at most
    :data:`MAX_REPORTED_ERRORS` human-readable messages, first-seen order.
    """

    devices: int = 0
    accepted: int = 0
    failed: int = 0
    deactivated: int = 0
    errors: list[str] = field(default_factory=list)


MAX_REPORTED_ERRORS = 3

# Expo's documented ceiling on messages per push request.
EXPO_MAX_MESSAGES_PER_REQUEST = 100

# Expo's ticket ``details.error`` for a token that no longer addresses an
# installed app. The token can never succeed again, so it is deactivated.
DEVICE_NOT_REGISTERED = "DeviceNotRegistered"


def _build_messages(
    tokens: list[str],
    title: str,
    body: str,
    data: dict | None,
    priority: str,
    collapse_id: str | None,
) -> list[dict]:
    messages = []
    for token in tokens:
        msg: dict = {
            "to": token,
            "title": title,
            "body": body,
            "sound": "default" if priority == "high" else None,
            "priority": priority,
            "data": data or {},
        }
        if collapse_id:
            msg["_collapseId"] = collapse_id
        messages.append(msg)
    return messages


@dataclass(frozen=True)
class PushTicket:
    """Expo's answer for ONE message — accepted for delivery, or refused.

    ``status == "ok"`` means Expo ACCEPTED the message (it carries
    ``ticket_id``); it does not mean a phone showed it. Only a receipt
    (:func:`get_push_receipts`) says that. ``error`` is Expo's
    ``details.error`` (``DeviceNotRegistered``…), or this module's own
    ``transport`` / ``http_<status>`` / ``no_ticket`` when no ticket came back.
    """

    token: str
    status: str
    ticket_id: str | None = None
    error: str | None = None
    message: str | None = None


def _add_error(result: PushResult, message: str) -> None:
    if len(result.errors) < MAX_REPORTED_ERRORS:
        result.errors.append(message)


def _without_tokens(text: str, tokens: list[str]) -> str:
    """``text`` with every push token of ``tokens`` replaced.

    Expo's error messages can quote the token, and whoever holds one can send
    that device notifications, so an answer to a send is kept or logged only
    through this. Call it before cutting ``text`` short: a cut token no longer
    matches.
    """
    for token in sorted(filter(None, tokens), key=len, reverse=True):
        text = text.replace(token, REDACTED_VALUE)
    return text


async def deactivate_push_tokens(db: AsyncSession, tokens: list[str]) -> int:
    """Set ``is_active = False`` on every still-active row for ``tokens``, in
    the caller's transaction (no commit) — Expo said the device is no longer
    registered, so sending to it again only spends a ticket."""
    if not tokens:
        return 0
    result = await db.execute(
        update(PushDevice)
        .where(
            PushDevice.push_token.in_(tokens),
            PushDevice.is_active == True,  # noqa: E712
        )
        .values(is_active=False)
    )
    return int(getattr(result, "rowcount", 0) or 0)


async def _deactivate_tokens(db: AsyncSession, tokens: list[str]) -> int:
    """:func:`deactivate_push_tokens`, committed."""
    count = await deactivate_push_tokens(db, tokens)
    await db.commit()
    return count


async def _send_chunk(
    client: httpx.AsyncClient,
    tokens: list[str],
    messages: list[dict],
    result: PushResult,
    dead_tokens: list[str],
    tickets_out: list[PushTicket] | None = None,
) -> None:
    """POST one chunk (<= :data:`EXPO_MAX_MESSAGES_PER_REQUEST`) and fold its
    tickets into ``result``. Tickets are positional WITHIN the chunk.

    ``tickets_out`` — when given, one :class:`PushTicket` per token is
    appended to it, in token order, whatever happened (a refused chunk is an
    ``error`` ticket for each of its tokens).

    Text from Expo or the transport is kept only without its push tokens
    (:func:`_without_tokens`)."""

    def refuse_all(error: str, message: str) -> None:
        if tickets_out is not None:
            tickets_out.extend(
                PushTicket(token=t, status="error", error=error, message=message)
                for t in tokens
            )

    try:
        response = await client.post(
            EXPO_PUSH_URL,
            json=messages,
            headers={
                "Accept": "application/json",
                "Content-Type": "application/json",
            },
        )
    except Exception as e:
        result.failed += len(tokens)
        refuse_all("transport", type(e).__name__)
        reason = _without_tokens(str(e), tokens)
        _add_error(result, f"expo request failed: {type(e).__name__}: {reason}")
        logger.warning(
            "push_notification_send_failed", error=reason, token_count=len(tokens)
        )
        return

    if response.status_code != 200:
        result.failed += len(tokens)
        answer = _without_tokens(response.text, tokens)
        refuse_all(f"http_{response.status_code}", answer[:200])
        _add_error(result, f"expo answered HTTP {response.status_code}: {answer[:200]}")
        logger.warning(
            "push_notification_api_error",
            status=response.status_code,
            body=answer[:500],
        )
        return

    try:
        payload = response.json()
    except ValueError:
        payload = None
    tickets = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(tickets, list):
        result.failed += len(tokens)
        refuse_all("no_ticket", "expo answered 200 without a ticket list")
        request_errors = (
            payload.get("errors") if isinstance(payload, dict) else None
        ) or []
        reported = False
        for err in request_errors:
            if isinstance(err, dict):
                request_error = str(err.get("message") or err.get("code"))
                _add_error(result, _without_tokens(request_error, tokens))
                reported = True
        if not reported:
            _add_error(result, "expo answered 200 without a ticket list")
        logger.warning(
            "push_notification_no_tickets",
            body=_without_tokens(response.text, tokens)[:500],
        )
        return

    for index, token in enumerate(tokens):
        ticket = tickets[index] if index < len(tickets) else None
        if isinstance(ticket, dict) and ticket.get("status") == "ok":
            result.accepted += 1
            if tickets_out is not None:
                ticket_id = ticket.get("id")
                tickets_out.append(
                    PushTicket(
                        token=token,
                        status="ok",
                        ticket_id=str(ticket_id) if ticket_id else None,
                    )
                )
            continue
        result.failed += 1
        if not isinstance(ticket, dict):
            if tickets_out is not None:
                tickets_out.append(
                    PushTicket(token=token, status="error", error="no_ticket")
                )
            _add_error(result, "expo returned no ticket for a message")
            continue
        details = ticket.get("details")
        error_code = details.get("error") if isinstance(details, dict) else None
        message = _without_tokens(str(ticket.get("message") or ""), tokens)
        if tickets_out is not None:
            tickets_out.append(
                PushTicket(
                    token=token,
                    status="error",
                    error=str(error_code) if error_code else "error",
                    message=message or None,
                )
            )
        _add_error(result, message or str(error_code or "expo ticket error"))
        if error_code == DEVICE_NOT_REGISTERED:
            dead_tokens.append(token)


async def send_push_notifications_with_result(
    tokens: list[str],
    title: str,
    body: str,
    data: dict | None = None,
    priority: str = "default",
    collapse_id: str | None = None,
    *,
    db: AsyncSession | None = None,
) -> PushResult:
    """Send via the Expo Push API and report what happened.

    Expo accepts at most :data:`EXPO_MAX_MESSAGES_PER_REQUEST` messages per
    request, so the tokens are sent in chunks of that size and the per-chunk
    results are summed. Never raises for a delivery failure: a network error
    or a non-200 marks every message of THAT chunk failed and records the
    reason in ``errors``. Tickets are POSITIONAL to each chunk's message list
    (Expo's contract), which is how a ``DeviceNotRegistered`` ticket is mapped
    back to its token.

    ``db`` — when given, tokens whose ticket reports ``DeviceNotRegistered``
    are deactivated in that session (and committed). A failed deactivation is
    rolled back and recorded in ``errors`` rather than raised: the push has
    already been accepted, and a 5xx here would make coord retry it as a
    duplicate. Without ``db`` nothing is written, which is the
    fire-and-forget caller's behaviour.

    Args:
        collapse_id: If set, newer notifications with the same collapse_id
            replace older ones on the device (maps to Expo's ``_collapseId``
            / APNs ``apns-collapse-id`` / FCM ``collapse_key``).
    """
    result = PushResult(devices=len(tokens))
    if not tokens:
        return result

    messages = _build_messages(tokens, title, body, data, priority, collapse_id)
    dead_tokens: list[str] = []
    step = EXPO_MAX_MESSAGES_PER_REQUEST
    async with httpx.AsyncClient(timeout=10.0) as client:
        for start in range(0, len(tokens), step):
            await _send_chunk(
                client,
                tokens[start : start + step],
                messages[start : start + step],
                result,
                dead_tokens,
            )

    if dead_tokens and db is not None:
        try:
            result.deactivated = await _deactivate_tokens(db, dead_tokens)
        except Exception as e:
            try:
                await db.rollback()
            except Exception as rollback_error:
                logger.warning(
                    "push_token_deactivation_rollback_failed",
                    error=str(rollback_error),
                )
            _add_error(result, f"token deactivation failed: {type(e).__name__}")
            logger.warning(
                "push_token_deactivation_failed",
                error=str(e),
                token_count=len(dead_tokens),
            )

    if result.failed:
        logger.warning(
            "push_notification_partial_failure",
            total=len(tokens),
            errors=result.failed,
            error_details=result.errors,
            deactivated=result.deactivated,
        )
    else:
        logger.info("push_notifications_sent", count=len(tokens))
    return result


async def send_push_tickets(
    tokens: list[str],
    title: str,
    body: str,
    data: dict | None = None,
    priority: str = "default",
    collapse_id: str | None = None,
) -> list[PushTicket]:
    """Send via the Expo Push API and return ONE ticket per token, in token
    order — for a caller that keeps the tickets to poll their receipts later
    (the spend alerts). Chunked like
    :func:`send_push_notifications_with_result`; never raises: a transport
    failure or a non-200 answer comes back as an ``error`` ticket for each
    token of that chunk, so a caller can record honestly that nothing was
    accepted. Writes nothing: deactivating a ``DeviceNotRegistered`` token is
    the caller's (:func:`deactivate_push_tokens`)."""
    tickets: list[PushTicket] = []
    if not tokens:
        return tickets
    result = PushResult(devices=len(tokens))
    messages = _build_messages(tokens, title, body, data, priority, collapse_id)
    dead_tokens: list[str] = []
    step = EXPO_MAX_MESSAGES_PER_REQUEST
    async with httpx.AsyncClient(timeout=10.0) as client:
        for start in range(0, len(tokens), step):
            await _send_chunk(
                client,
                tokens[start : start + step],
                messages[start : start + step],
                result,
                dead_tokens,
                tickets,
            )
    if result.failed:
        logger.warning(
            "push_notification_partial_failure",
            total=len(tokens),
            errors=result.failed,
            error_details=result.errors,
        )
    else:
        logger.info("push_notifications_sent", count=len(tokens))
    return tickets


#: Expo's getReceipts takes at most this many ids per call.
EXPO_MAX_RECEIPT_IDS = 1000


async def get_push_receipts(ticket_ids: list[str]) -> dict[str, dict] | None:
    """Expo's receipts for these tickets: ``{ticket_id: {"status": "ok"}}`` or
    ``{"status": "error", "error": "DeviceNotRegistered", "message": …}``.

    A ticket absent from the answer has no receipt YET (Expo publishes them
    within minutes and keeps them about a day). ``None`` means the poll itself
    failed — UNKNOWN, not "no receipts". At most
    :data:`EXPO_MAX_RECEIPT_IDS` ids per call.
    """
    if not ticket_ids:
        return {}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(
                EXPO_RECEIPTS_URL,
                json={"ids": ticket_ids},
                headers={
                    "Accept": "application/json",
                    "Content-Type": "application/json",
                },
            )
        if response.status_code != 200:
            logger.warning("push_receipts_api_error", status=response.status_code)
            return None
        payload = response.json()
    except Exception as e:  # noqa: BLE001 — UNKNOWN, retried next tick
        logger.warning("push_receipts_failed", error=type(e).__name__)
        return None
    data = payload.get("data") if isinstance(payload, dict) else None
    if not isinstance(data, dict):
        return None
    out: dict[str, dict] = {}
    for ticket_id, receipt in data.items():
        if not isinstance(receipt, dict):
            continue
        details = receipt.get("details") or {}
        out[ticket_id] = {
            "status": receipt.get("status"),
            "error": details.get("error") if isinstance(details, dict) else None,
            "message": receipt.get("message"),
        }
    return out


async def send_push_notifications(
    tokens: list[str],
    title: str,
    body: str,
    data: dict | None = None,
    priority: str = "default",
    collapse_id: str | None = None,
) -> None:
    """Fire-and-forget send — the workflow-event path's original contract.

    A thin wrapper over :func:`send_push_notifications_with_result` with no
    database session, so it writes nothing (no token deactivation), never
    raises, and returns nothing. Failures are logged by the callee.
    """
    await send_push_notifications_with_result(
        tokens,
        title,
        body,
        data=data,
        priority=priority,
        collapse_id=collapse_id,
    )


async def dispatch_push_for_event(db: AsyncSession, event: WorkflowEvent) -> None:
    """Dispatch push notifications for a workflow event.

    Looks up the user's push tokens and sends a notification via Expo.
    This should be called as a background task after event ingestion.

    Telemetry event types (``is_telemetry``) never send a push: they return
    before the token lookup.
    """
    if is_telemetry(str(event.event_type)):
        logger.debug(
            "push_skipped_telemetry_event",
            user_id=event.user_id,
            event_type=event.event_type,
        )
        return

    tokens = await get_user_push_tokens(db, event.user_id)
    if not tokens:
        logger.debug(
            "no_push_tokens",
            user_id=event.user_id,
            event_type=event.event_type,
        )
        return

    event_type: str = str(event.event_type)
    display = EVENT_DISPLAY.get(
        event_type, {"title": "Workflow Event", "category": "other"}
    )

    title = f"{display['title']} — {event.runner_name}"
    body: str = str(event.summary)
    deep_link = build_deep_link(event)
    priority = "high" if event_type in HIGH_PRIORITY_EVENTS else "default"

    data = {
        "url": deep_link,
        "event_type": event_type,
        "event_id": str(event.id),
        "runner_name": event.runner_name,
    }
    if event.run_id:
        data["run_id"] = event.run_id

    # Collapse notifications so the device shows one updating notification
    # instead of N separate ones.
    collapse_id = None
    if event_type == "session_completed" and event.run_id:
        collapse_id = f"session-completed-{event.run_id}"
    elif event_type == "terminal_exited" and event.device_id:
        collapse_id = f"terminal-exited-{event.device_id}"

    await send_push_notifications(
        tokens=tokens,
        title=title,
        body=body,
        data=data,
        priority=priority,
        collapse_id=collapse_id,
    )
