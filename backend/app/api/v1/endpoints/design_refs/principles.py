"""Design principles and the evidence behind them.

Approving or retiring one needs more than the operator gate: see
``_deps.get_principle_approver``. ``GET /principles`` evidence follows the
agent-facing rule: it names a CONFIRMED REFERENCE site only.
"""

from datetime import UTC, datetime
from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.design_refs._deps import (
    Db,
    Principal,
    PrincipleApprover,
    _owned,
    derive_rater,
    get_principle_approver,
)
from app.models.design_refs import DesignPrinciple, DesignPrincipleEvidence
from app.schemas.design_refs import (
    EvidenceAttach,
    PrincipleCreate,
    PrincipleEvidenceOut,
    PrincipleOut,
    PrincipleRetire,
)
from app.services.design_refs.access import (
    _correction,
    _not_found,
    _refusal,
    is_operator,
    require_operator,
)
from app.services.design_refs.judgements import correlation_report, flagged_keys
from app.services.design_refs.sites import (
    evidence_site_ids,
    is_agent_reference_state,
    reference_support,
    site_splits,
)

router = APIRouter(route_class=StrictQueryRoute)


async def _principle_out(
    db: AsyncSession, tenant_id: UUID, principle: DesignPrinciple
) -> PrincipleOut:
    evidence = (
        await db.execute(
            select(DesignPrincipleEvidence)
            .where(
                DesignPrincipleEvidence.tenant_id == tenant_id,
                DesignPrincipleEvidence.principle_id == principle.id,
            )
            .order_by(DesignPrincipleEvidence.created_at)
        )
    ).scalars()
    out = PrincipleOut.model_validate(principle)
    out.evidence = [PrincipleEvidenceOut.model_validate(e) for e in evidence]
    return out


@router.post(
    "/principles", response_model=PrincipleOut, status_code=status.HTTP_201_CREATED
)
async def create_principle(
    body: PrincipleCreate, principal: Principal, db: Db
) -> PrincipleOut:
    """Propose a principle. Anyone may propose; only an operator approves."""
    kind, who = derive_rater(principal, None, None)
    row = DesignPrinciple(
        tenant_id=principal.tenant_id,
        statement=body.statement,
        scope=body.scope.model_dump(mode="json"),
        status="proposed",
        proposed_by_kind=kind,
        proposed_by_id=who,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return await _principle_out(db, principal.tenant_id, row)


def _in_scope(scope: dict[str, Any], key: str, value: str | None) -> bool:
    if value is None:
        return True
    listed = scope.get(key) or []
    return not listed or value in listed


@router.get("/principles", response_model=list[PrincipleOut], summary="get_principles")
async def list_principles(
    principal: Principal,
    db: Db,
    industry: str | None = None,
    page_type: str | None = None,
    price_tier: Literal["budget", "mid", "premium", "luxury", "unknown"] | None = None,
    dimension: str | None = None,
    include_unapproved: bool = False,
) -> list[PrincipleOut]:
    """APPROVED principles only, unless an operator's review read asks for
    the proposed and retired ones too."""
    if include_unapproved:
        require_operator(principal, "read unapproved principles")
    stmt = select(DesignPrinciple).where(
        DesignPrinciple.tenant_id == principal.tenant_id
    )
    if not include_unapproved:
        stmt = stmt.where(DesignPrinciple.status == "approved")
    rows = (await db.execute(stmt.order_by(DesignPrinciple.created_at))).scalars()
    out: list[PrincipleOut] = []
    for principle in rows:
        scope = principle.scope or {}
        if not (
            _in_scope(scope, "industries", industry)
            and _in_scope(scope, "page_types", page_type)
            and _in_scope(scope, "price_tiers", price_tier)
            and _in_scope(scope, "dimensions", dimension)
        ):
            continue
        out.append(await _principle_out(db, principal.tenant_id, principle))
    return out


@router.get("/principles/{principle_id}", response_model=PrincipleOut)
async def get_principle(
    principle_id: UUID, principal: Principal, db: Db
) -> PrincipleOut:
    row = await _owned(db, DesignPrinciple, principal.tenant_id, principle_id)
    if row is None or (row.status != "approved" and not is_operator(principal)):
        raise _not_found("principle")
    return await _principle_out(db, principal.tenant_id, row)


@router.post(
    "/principles/{principle_id}/evidence",
    response_model=PrincipleEvidenceOut,
    status_code=status.HTTP_201_CREATED,
)
async def attach_evidence(
    principle_id: UUID, body: EvidenceAttach, principal: Principal, db: Db
) -> PrincipleEvidenceOut:
    """Cite a rating or comparison. ``site_ids`` are derived server-side
    from its targets; evidence touching a holdout or unconfirmed site is
    refused here, at insert."""
    principle = await _owned(db, DesignPrinciple, principal.tenant_id, principle_id)
    if principle is None:
        raise _not_found("principle")
    site_ids = await evidence_site_ids(
        db, principal.tenant_id, body.evidence_kind, body.evidence_id
    )
    if not site_ids:
        raise _not_found(body.evidence_kind)
    splits = await site_splits(db, principal.tenant_id, site_ids)
    not_reference = [
        str(s)
        for s in site_ids
        if not (s in splits and is_agent_reference_state(*splits[s]))
    ]
    if not_reference:
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "holdout_evidence_refused",
            "Evidence touching a holdout site, or a site whose context is not "
            "confirmed, is never cited for a principle.",
            site_ids=not_reference,
        )
    existing = await db.get(
        DesignPrincipleEvidence,
        (principle.id, body.evidence_kind, body.evidence_id, body.role),
    )
    if existing is not None:
        return PrincipleEvidenceOut.model_validate(existing)
    row = DesignPrincipleEvidence(
        principle_id=principle.id,
        evidence_kind=body.evidence_kind,
        evidence_id=body.evidence_id,
        role=body.role,
        tenant_id=principal.tenant_id,
        site_ids=site_ids,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return PrincipleEvidenceOut.model_validate(row)


@router.post("/principles/{principle_id}/approve", response_model=PrincipleOut)
async def approve_principle(
    principle_id: UUID,
    principal: Principal,
    db: Db,
    approver: PrincipleApprover = Depends(get_principle_approver),
) -> PrincipleOut:
    """Only the operator approves: a device or agent credential is refused;
    supporting evidence must span at least two distinct REFERENCE sites; and
    a principle scoped to a dimension or trait in a flagged correlation needs
    at least one counterexample first."""
    require_operator(principal, "approve a design principle")
    principle = await _owned(db, DesignPrinciple, approver.tenant_id, principle_id)
    if principle is None:
        raise _not_found("principle")
    if principle.status != "proposed":
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "principle_not_proposed",
            f"Only a proposed principle is approved; this one is {principle.status}.",
        )
    support = await reference_support(db, approver.tenant_id, principle.id)
    if len(support) < 2:
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "insufficient_reference_support",
            "Supporting evidence must span at least two distinct reference sites.",
            reference_sites=len(support),
        )
    scope = principle.scope or {}
    scoped = set(scope.get("dimensions") or []) | set(scope.get("traits") or [])
    flagged = scoped & flagged_keys(await correlation_report(db, approver.tenant_id))
    if flagged:
        counter = (
            await db.execute(
                select(DesignPrincipleEvidence.evidence_id).where(
                    DesignPrincipleEvidence.tenant_id == approver.tenant_id,
                    DesignPrincipleEvidence.principle_id == principle.id,
                    DesignPrincipleEvidence.role == "counterexample",
                )
            )
        ).first()
        if counter is None:
            raise _refusal(
                status.HTTP_409_CONFLICT,
                "counterexample_required",
                "This principle is scoped to a dimension or trait in a flagged "
                "correlation (at risk of being learned); attach at least one "
                "counterexample first.",
                flagged=sorted(flagged),
            )
    principle.status = "approved"
    principle.approved_by = approver.user.id
    principle.approved_at = datetime.now(UTC)
    db.add(
        _correction(
            approver.tenant_id,
            principal,
            "design_principle",
            principle.id,
            "status",
            "proposed",
            "approved",
        )
    )
    await db.commit()
    await db.refresh(principle)
    return await _principle_out(db, approver.tenant_id, principle)


@router.post("/principles/{principle_id}/retire", response_model=PrincipleOut)
async def retire_principle(
    principle_id: UUID,
    body: PrincipleRetire,
    principal: Principal,
    db: Db,
    approver: PrincipleApprover = Depends(get_principle_approver),
) -> PrincipleOut:
    require_operator(principal, "retire a design principle")
    principle = await _owned(db, DesignPrinciple, approver.tenant_id, principle_id)
    if principle is None:
        raise _not_found("principle")
    if principle.status == "retired":
        return await _principle_out(db, approver.tenant_id, principle)
    db.add(
        _correction(
            approver.tenant_id,
            principal,
            "design_principle",
            principle.id,
            "status",
            principle.status,
            "retired",
        )
    )
    principle.status = "retired"
    principle.retired_reason = body.reason
    await db.commit()
    await db.refresh(principle)
    return await _principle_out(db, approver.tenant_id, principle)
