"""Taking a domain out of the library, and the do-not-capture list.

The takedown is one transaction (``services.design_refs.takedown``); the objects
are deleted from the store after it commits.
"""

import structlog
from fastapi import APIRouter
from sqlalchemy import select

from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.design_refs._deps import Db, Principal, Storage
from app.models.design_refs import DoNotCapture
from app.schemas.design_refs import DoNotCaptureOut, TakedownRequest, TakedownResult
from app.services.design_refs.access import _actor_id, require_operator
from app.services.design_refs.blobs import delete_objects
from app.services.design_refs.takedown import takedown as run_takedown

router = APIRouter(route_class=StrictQueryRoute)


logger = structlog.get_logger(__name__)


@router.post(
    "/takedown", response_model=TakedownResult, summary="Take a domain or record down"
)
async def takedown(
    body: TakedownRequest, principal: Principal, db: Db, storage: Storage
) -> TakedownResult:
    """Delete a domain (every tier) or one record and everything naming it —
    judgements, personality, principle evidence (reverting a principle left
    below two reference sites to ``proposed``) — add a domain to the
    do-not-capture list, and delete each blob no surviving record still
    references. Operator only."""
    require_operator(principal, "take down a record")
    outcome = await run_takedown(
        db,
        principal.tenant_id,
        actor_id=_actor_id(principal),
        reason=body.reason,
        domain=body.domain,
        target_kind=body.target_kind,
        target_id=body.target_id,
    )
    await db.commit()
    deleted = await delete_objects(
        storage, outcome.object_keys, db=db, tenant_id=principal.tenant_id
    )
    logger.info(
        "design_refs_takedown",
        tenant_id=str(principal.tenant_id),
        domain=body.domain,
        target_kind=body.target_kind,
        objects_deleted=deleted,
        objects_planned=len(outcome.object_keys),
    )
    return TakedownResult(
        sites=outcome.sites,
        pages=outcome.pages,
        flows=outcome.flows,
        captures=outcome.captures,
        components=outcome.components,
        descriptions=outcome.descriptions,
        ratings=outcome.ratings,
        comparisons=outcome.comparisons,
        personality_rows=outcome.personality_rows,
        evidence_rows=outcome.evidence_rows,
        corrections=outcome.corrections,
        principles_reverted=outcome.principles_reverted,
        blobs_deleted=outcome.blobs_deleted,
        blobs_kept=outcome.blobs_kept,
        do_not_capture=outcome.do_not_capture,
    )


@router.get("/do-not-capture", response_model=list[DoNotCaptureOut])
async def list_do_not_capture(principal: Principal, db: Db) -> list[DoNotCaptureOut]:
    rows = await db.execute(
        select(DoNotCapture)
        .where(DoNotCapture.tenant_id == principal.tenant_id)
        .order_by(DoNotCapture.domain, DoNotCapture.path_prefix)
    )
    return [DoNotCaptureOut.model_validate(r) for r in rows.scalars()]
