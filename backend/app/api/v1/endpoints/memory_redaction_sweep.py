"""``POST /memory/redaction-sweep``: redact memories stored before a rule was."""

from __future__ import annotations

import structlog
from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db
from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.memory import (
    MemoryPrincipal,
    get_memory_tenant,
    scope_visibility,
)
from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.schemas.memory_redaction_sweep import (
    RedactionSweepRequest,
    RedactionSweepResponse,
)
from app.services.memory_redaction_sweep import RowCountChanged, sweep_page

logger = structlog.get_logger(__name__)

router = APIRouter(route_class=StrictQueryRoute)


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
    written, when the page does not hold `expect_rows` matching rows.
    """
    try:
        result = await sweep_page(
            db,
            principal.tenant_id,
            limit=body.limit,
            after=body.after,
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
