"""``POST /memory/redaction-sweep``: redact memories stored before a rule was."""

from __future__ import annotations

import base64
import hashlib
import os
from uuid import UUID

import structlog
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, status
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db
from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.memory import (
    MemoryPrincipal,
    get_memory_tenant,
    scope_visibility,
)
from app.core.config import PUBLISHED_SECRET_KEYS, settings
from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.db.driver_errors import sqlstate
from app.schemas.memory_redaction_sweep import (
    RedactionSweepRequest,
    RedactionSweepResponse,
)
from app.services.memory_redaction_sweep import RowCountChanged, sweep_page

logger = structlog.get_logger(__name__)

router = APIRouter(route_class=StrictQueryRoute)

_DEADLOCK_DETECTED = "40P01"


def _cursor_cipher() -> Fernet:
    if settings.SECRET_KEY in PUBLISHED_SECRET_KEYS and os.getenv("TESTING") != "1":
        # Anyone could read and forge a cursor made with it.
        raise refusal_error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            RefusalCode.service_unavailable,
            NextActionKind.set_setting,
            "A sweep of more than one page needs a private SECRET_KEY. "
            "Nothing was written.",
            target="SECRET_KEY",
            discriminator="memory_redaction_sweep_secret_key_published",
        )
    key = hashlib.sha256(
        b"memory-redaction-sweep-cursor:" + settings.SECRET_KEY.encode()
    )
    return Fernet(base64.urlsafe_b64encode(key.digest()))


def _seal_cursor(tenant_id: UUID, last: UUID) -> str:
    """The id a page ended at, encrypted. It can belong to a row the caller may
    not read, and a caller free to choose where a page starts could find such
    ids by watching the counts change."""
    return _cursor_cipher().encrypt(tenant_id.bytes + last.bytes).decode()


def _open_cursor(tenant_id: UUID, cursor: str) -> UUID:
    try:
        opened = _cursor_cipher().decrypt(cursor.encode())
    except InvalidToken:
        opened = b""
    if opened[:16] != tenant_id.bytes:
        raise refusal_error(
            status.HTTP_400_BAD_REQUEST,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            "`after` is not a `next_after` this route gave this tenant.",
            discriminator="memory_redaction_sweep_cursor_invalid",
        )
    return UUID(bytes=opened[16:])


@router.post("/redaction-sweep", response_model=RedactionSweepResponse)
async def redaction_sweep(
    body: RedactionSweepRequest,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> RedactionSweepResponse:
    """Count, or rewrite, the stored text today's redaction rules would hide.

    A write redacts what it stores, so a rule added later never reaches older
    rows. This reads one page of the caller's tenant: memories in every state,
    the copies of their text in jobs, and link descriptions. It answers with
    counts, ids and line numbers, never text.

    **Applying needs an operator's yes.** `apply: true` replaces stored text in
    place and no copy is kept, so a wrong match is lost for good. `approval_ref`
    names the recorded answer. The server cannot check it.

    Page with `next_after` until it is null. An apply answers 409, with nothing
    written, when the page does not hold `expect_rows` matching rows or when
    another write was in its way.
    """
    after = (
        None if body.after is None else _open_cursor(principal.tenant_id, body.after)
    )
    try:
        result, last = await sweep_page(
            db,
            principal.tenant_id,
            limit=body.limit,
            after=after,
            expect_rows=body.expect_rows if body.apply else None,
            visibility=scope_visibility(principal),
        )
    except RowCountChanged as exc:
        raise refusal_error(
            status.HTTP_409_CONFLICT,
            RefusalCode.conflict,
            NextActionKind.fix_request,
            f"This page holds {exc.found} matching rows, not {exc.expected}. "
            "Nothing was written. Run the dry run of this page again.",
            discriminator="memory_redaction_sweep_row_count_changed",
        ) from exc
    except DBAPIError as exc:
        if sqlstate(exc) != _DEADLOCK_DETECTED:
            raise
        raise refusal_error(
            status.HTTP_409_CONFLICT,
            RefusalCode.conflict,
            NextActionKind.retry_later,
            "Another write held rows of this page. Nothing was written.",
            retry_after_s=1,
            discriminator="memory_redaction_sweep_deadlock",
        ) from exc
    if last is not None:
        result.next_after = _seal_cursor(principal.tenant_id, last)
    # Committed here, so that the log line below never reports a lost write.
    await db.commit()
    if result.applied is not None:
        logger.warning(
            "memory_redaction_sweep_applied",
            tenant_id=str(principal.tenant_id),
            actor=principal.actor,
            device_id=str(principal.device_id),
            approval_ref=str(body.approval_ref),
            rows_matched=result.rows_matched,
            **result.applied.model_dump(exclude={"unresolved"}),
        )
    return result
