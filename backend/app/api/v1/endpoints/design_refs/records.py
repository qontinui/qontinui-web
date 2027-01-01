"""The described records and their review: sites, pages, flows, components,
asset fingerprints, descriptions, curation and the correction log.

The holdout split is assigned when the site is created (``POST /sites``), by the
domain hash alone (``services.design_refs.sites.intake_split``), and never
changes. These reads are the worker's plumbing: they hide a CONFIRMED holdout
from a non-operator but keep every unconfirmed site visible, whatever its split,
so a worker can attach pages to a site it just created. Confirming a site's
context, and curation (review state, quality), are the operator's. The
correction log carries the operator's edits, so it is operator-only: an AI judge
never sees the operator's judgements of a holdout.
"""

from datetime import UTC, datetime
from typing import Annotated, Any, Final, Literal
from uuid import UUID

from fastapi import APIRouter, Query, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.design_refs._deps import (
    Db,
    Principal,
    _owned,
    _page_and_site,
    _require_blobs,
    _site_or_404,
    gate_include_holdout,
)
from app.models.design_refs import (
    Capture,
    CaptureJob,
    Component,
    Correction,
    Description,
    Flow,
    Page,
    Site,
    StyleFamily,
)
from app.schemas.design_refs import (
    ComponentCreate,
    ComponentOut,
    ComponentUpdate,
    ContextConfirm,
    CorrectionOut,
    DescriptionCreate,
    DescriptionOut,
    DescriptionUpdate,
    DesignRefPageCreate,
    DesignRefPageUpdate,
    FingerprintBatch,
    FingerprintBatchOut,
    FlowCreate,
    FlowOut,
    FlowUpdate,
    PageOut,
    ReviewWrite,
    SiteCreate,
    SiteOut,
    SiteUpdate,
)
from app.services.design_refs.access import (
    _correction,
    _not_found,
    _refusal,
    is_operator,
    require_operator,
)
from app.services.design_refs.capture_jobs import blocked_by_do_not_capture
from app.services.design_refs.sites import LEVEL_MODELS, intake_split, normalise_domain
from app.services.memory_principal import MemoryPrincipal

router = APIRouter(route_class=StrictQueryRoute)


def _apply_edits(
    db: AsyncSession,
    principal: MemoryPrincipal,
    row: Any,
    target_kind: str,
    edits: dict[str, Any],
) -> None:
    """Set every edited field; an operator's edit of a field is logged.

    An explicit ``null`` for a column that cannot hold one is a 422, checked
    before anything is set (not the database's 500)."""
    columns = row.__table__.columns
    not_nullable = sorted(
        name
        for name, value in edits.items()
        if value is None and name in columns and not columns[name].nullable
    )
    if not_nullable:
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "null_not_allowed",
            "These fields cannot be cleared; send a value or omit them.",
            fields=not_nullable,
        )
    for name, value in edits.items():
        before = getattr(row, name)
        if before == value:
            continue
        setattr(row, name, value)
        if is_operator(principal):
            db.add(
                _correction(
                    principal.tenant_id,
                    principal,
                    target_kind,
                    row.id,
                    name,
                    before,
                    value,
                )
            )


@router.post("/sites", response_model=SiteOut, status_code=status.HTTP_201_CREATED)
async def create_site(body: SiteCreate, principal: Principal, db: Db) -> SiteOut:
    domain = normalise_domain(body.domain)
    if await blocked_by_do_not_capture(db, principal.tenant_id, f"https://{domain}/"):
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "do_not_capture",
            "This domain is on the tenant's do-not-capture list.",
            domain=domain,
        )
    existing = (
        await db.execute(
            select(Site).where(
                Site.tenant_id == principal.tenant_id,
                Site.tier == body.tier,
                Site.domain == domain,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "site_exists",
            "This tenant already holds this domain in this tier.",
            site_id=str(existing.id),
        )
    if (
        body.style_family is not None
        and await db.get(StyleFamily, body.style_family) is None
    ):
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "unknown_style_family",
            "style_family names no style family.",
        )
    site = Site(
        tenant_id=principal.tenant_id,
        **body.model_dump(exclude={"domain"}),
        domain=domain,
        split=await intake_split(db, principal.tenant_id, domain),
        split_assigned_at=datetime.now(UTC),
    )
    db.add(site)
    await db.commit()
    await db.refresh(site)
    return SiteOut.model_validate(site)


@router.get("/sites", response_model=list[SiteOut])
async def list_sites(
    principal: Principal,
    db: Db,
    domain: str | None = None,
    tier: Literal["private", "public"] | None = None,
    include_holdout: bool = False,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[SiteOut]:
    gate_include_holdout(principal, include_holdout)
    stmt = select(Site).where(Site.tenant_id == principal.tenant_id)
    if domain is not None:
        stmt = stmt.where(Site.domain == normalise_domain(domain))
    if tier is not None:
        stmt = stmt.where(Site.tier == tier)
    if not is_operator(principal):
        stmt = stmt.where(
            or_(Site.split != "holdout", Site.context_state != "confirmed")
        )
    stmt = stmt.order_by(Site.created_at.desc()).limit(limit).offset(offset)
    return [SiteOut.model_validate(row) for row in (await db.execute(stmt)).scalars()]


@router.get("/sites/{site_id}", response_model=SiteOut)
async def get_site(site_id: UUID, principal: Principal, db: Db) -> SiteOut:
    return SiteOut.model_validate(await _site_or_404(db, principal, site_id))


@router.patch("/sites/{site_id}", response_model=SiteOut)
async def update_site(
    site_id: UUID, body: SiteUpdate, principal: Principal, db: Db
) -> SiteOut:
    site = await _site_or_404(db, principal, site_id)
    edits = body.model_dump(exclude_unset=True)
    if "split" in edits:
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "split_immutable",
            "split is assigned once, at intake, by a hash of the domain, and "
            "never changes: a site an agent has seen cannot become a clean "
            "holdout.",
            split=site.split,
        )
    context_fields = set(ContextConfirm.model_fields)
    if (
        site.context_state == "confirmed"
        and not is_operator(principal)
        and (set(edits) & context_fields)
    ):
        raise _refusal(
            status.HTTP_403_FORBIDDEN,
            "operator_required",
            "A confirmed site context is edited only by an operator.",
        )
    if (
        edits.get("style_family") is not None
        and await db.get(StyleFamily, edits["style_family"]) is None
    ):
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "unknown_style_family",
            "style_family names no style family.",
        )
    _apply_edits(db, principal, site, "site", edits)
    await db.commit()
    await db.refresh(site)
    return SiteOut.model_validate(site)


@router.post("/sites/{site_id}/context/confirm", response_model=SiteOut)
async def confirm_context(
    site_id: UUID, body: ContextConfirm, principal: Principal, db: Db
) -> SiteOut:
    """The operator confirms (and may edit) the site context. Every edited
    field goes to the correction log. The split was assigned at intake and is
    not touched here."""
    require_operator(principal, "confirm a site context")
    site = await _site_or_404(db, principal, site_id)
    edits = body.model_dump(exclude_unset=True)
    family = edits.get("style_family", site.style_family)
    if family is not None and await db.get(StyleFamily, family) is None:
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "unknown_style_family",
            "style_family names no style family.",
        )
    _apply_edits(db, principal, site, "site", edits)
    if site.context_state != "confirmed":
        db.add(
            _correction(
                principal.tenant_id,
                principal,
                "site",
                site.id,
                "context_state",
                site.context_state,
                "confirmed",
            )
        )
        site.context_state = "confirmed"
        site.context_confirmed_at = datetime.now(UTC)
        site.context_confirmed_by = principal.user_id
    await db.commit()
    await db.refresh(site)
    return SiteOut.model_validate(site)


@router.post("/pages", response_model=PageOut, status_code=status.HTTP_201_CREATED)
async def create_page(
    body: DesignRefPageCreate, principal: Principal, db: Db
) -> PageOut:
    site = await _site_or_404(db, principal, body.site_id)
    if await blocked_by_do_not_capture(db, principal.tenant_id, body.url):
        raise _refusal(
            status.HTTP_409_CONFLICT,
            "do_not_capture",
            "This URL is on the tenant's do-not-capture list.",
        )
    if body.capture_job_id is not None and (
        await _owned(db, CaptureJob, principal.tenant_id, body.capture_job_id) is None
    ):
        raise _not_found("capture_job")
    page = Page(tenant_id=principal.tenant_id, tier=site.tier, **body.model_dump())
    db.add(page)
    await db.commit()
    await db.refresh(page)
    return PageOut.model_validate(page)


@router.get("/pages", response_model=list[PageOut])
async def list_pages(
    site_id: UUID,
    principal: Principal,
    db: Db,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[PageOut]:
    await _site_or_404(db, principal, site_id)
    rows = await db.execute(
        select(Page)
        .where(Page.tenant_id == principal.tenant_id, Page.site_id == site_id)
        .order_by(Page.created_at)
        .limit(limit)
        .offset(offset)
    )
    return [PageOut.model_validate(row) for row in rows.scalars()]


@router.get("/pages/{page_id}", response_model=PageOut)
async def get_page(page_id: UUID, principal: Principal, db: Db) -> PageOut:
    page, _site = await _page_and_site(db, principal, page_id)
    return PageOut.model_validate(page)


@router.patch("/pages/{page_id}", response_model=PageOut)
async def update_page(
    page_id: UUID, body: DesignRefPageUpdate, principal: Principal, db: Db
) -> PageOut:
    page, _site = await _page_and_site(db, principal, page_id)
    _apply_edits(db, principal, page, "page", body.model_dump(exclude_unset=True))
    await db.commit()
    await db.refresh(page)
    return PageOut.model_validate(page)


async def _check_steps(
    db: AsyncSession, tenant_id: UUID, site_id: UUID, steps: list[Any]
) -> list[dict[str, Any]]:
    page_ids = [step.page_id for step in steps]
    if page_ids:
        held = {
            row[0]
            for row in (
                await db.execute(
                    select(Page.id).where(
                        Page.tenant_id == tenant_id,
                        Page.site_id == site_id,
                        Page.id.in_(page_ids),
                    )
                )
            ).all()
        }
        missing = [str(p) for p in page_ids if p not in held]
        if missing:
            raise _refusal(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "flow_step_page_unknown",
                "Every flow step names a page of the flow's own site.",
                page_ids=missing,
            )
    return [step.model_dump(mode="json") for step in steps]


@router.post("/flows", response_model=FlowOut, status_code=status.HTTP_201_CREATED)
async def create_flow(body: FlowCreate, principal: Principal, db: Db) -> FlowOut:
    site = await _site_or_404(db, principal, body.site_id)
    steps = await _check_steps(db, principal.tenant_id, site.id, body.steps)
    flow = Flow(
        tenant_id=principal.tenant_id,
        tier=site.tier,
        site_id=site.id,
        name=body.name,
        goal=body.goal,
        steps=steps,
        tags=body.tags,
    )
    db.add(flow)
    await db.commit()
    await db.refresh(flow)
    return FlowOut.model_validate(flow)


@router.get("/flows", response_model=list[FlowOut])
async def list_flows(site_id: UUID, principal: Principal, db: Db) -> list[FlowOut]:
    await _site_or_404(db, principal, site_id)
    rows = await db.execute(
        select(Flow)
        .where(Flow.tenant_id == principal.tenant_id, Flow.site_id == site_id)
        .order_by(Flow.created_at)
    )
    return [FlowOut.model_validate(row) for row in rows.scalars()]


@router.get("/flows/{flow_id}", response_model=FlowOut)
async def get_flow(flow_id: UUID, principal: Principal, db: Db) -> FlowOut:
    flow = await _owned(db, Flow, principal.tenant_id, flow_id)
    if flow is None:
        raise _not_found("flow")
    await _site_or_404(db, principal, flow.site_id)
    return FlowOut.model_validate(flow)


@router.patch("/flows/{flow_id}", response_model=FlowOut)
async def update_flow(
    flow_id: UUID, body: FlowUpdate, principal: Principal, db: Db
) -> FlowOut:
    flow = await _owned(db, Flow, principal.tenant_id, flow_id)
    if flow is None:
        raise _not_found("flow")
    await _site_or_404(db, principal, flow.site_id)
    edits = body.model_dump(exclude_unset=True)
    if body.steps is not None:
        edits["steps"] = await _check_steps(
            db, principal.tenant_id, flow.site_id, body.steps
        )
    _apply_edits(db, principal, flow, "flow", edits)
    await db.commit()
    await db.refresh(flow)
    return FlowOut.model_validate(flow)


@router.post(
    "/components", response_model=ComponentOut, status_code=status.HTTP_201_CREATED
)
async def create_component(
    body: ComponentCreate, principal: Principal, db: Db
) -> ComponentOut:
    page, _site = await _page_and_site(db, principal, body.page_id)
    if body.capture_id is not None:
        capture = await _owned(db, Capture, principal.tenant_id, body.capture_id)
        if capture is None or capture.page_id != page.id:
            raise _not_found("capture")
    if body.crop_key is not None:
        await _require_blobs(
            db, principal.tenant_id, [body.crop_key], tier=page.tier, field="crop_key"
        )
    component = Component(
        tenant_id=principal.tenant_id, tier=page.tier, **body.model_dump()
    )
    db.add(component)
    await db.commit()
    await db.refresh(component)
    return ComponentOut.model_validate(component)


@router.get("/components", response_model=list[ComponentOut])
async def list_components(
    page_id: UUID, principal: Principal, db: Db
) -> list[ComponentOut]:
    await _page_and_site(db, principal, page_id)
    rows = await db.execute(
        select(Component)
        .where(Component.tenant_id == principal.tenant_id, Component.page_id == page_id)
        .order_by(Component.created_at)
    )
    return [ComponentOut.model_validate(row) for row in rows.scalars()]


@router.get("/components/{component_id}", response_model=ComponentOut)
async def get_component(
    component_id: UUID, principal: Principal, db: Db
) -> ComponentOut:
    component = await _owned(db, Component, principal.tenant_id, component_id)
    if component is None:
        raise _not_found("component")
    await _page_and_site(db, principal, component.page_id)
    return ComponentOut.model_validate(component)


@router.patch("/components/{component_id}", response_model=ComponentOut)
async def update_component(
    component_id: UUID, body: ComponentUpdate, principal: Principal, db: Db
) -> ComponentOut:
    component = await _owned(db, Component, principal.tenant_id, component_id)
    if component is None:
        raise _not_found("component")
    await _page_and_site(db, principal, component.page_id)
    _apply_edits(
        db, principal, component, "component", body.model_dump(exclude_unset=True)
    )
    await db.commit()
    await db.refresh(component)
    return ComponentOut.model_validate(component)


@router.post(
    "/asset-fingerprints",
    response_model=FingerprintBatchOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_fingerprints(
    body: FingerprintBatch, principal: Principal, db: Db
) -> FingerprintBatchOut:
    from app.models.design_refs import AssetFingerprint

    capture = await _owned(db, Capture, principal.tenant_id, body.capture_id)
    if capture is None:
        raise _not_found("capture")
    for item in body.items:
        db.add(
            AssetFingerprint(
                tenant_id=principal.tenant_id,
                tier=capture.tier,
                capture_id=capture.id,
                **item.model_dump(),
            )
        )
    await db.commit()
    return FingerprintBatchOut(capture_id=capture.id, stored=len(body.items))


async def _level_target(
    db: AsyncSession, principal: MemoryPrincipal, level: str, target_id: UUID
) -> tuple[Any, Site]:
    model = LEVEL_MODELS[level]
    row = await _owned(db, model, principal.tenant_id, target_id)
    if row is None:
        raise _not_found(level)
    if model is Site:
        return row, await _site_or_404(db, principal, row.id)
    if model is Component:
        _page, site = await _page_and_site(db, principal, row.page_id)
        return row, site
    return row, await _site_or_404(db, principal, row.site_id)


@router.post(
    "/descriptions", response_model=DescriptionOut, status_code=status.HTTP_201_CREATED
)
async def create_description(
    body: DescriptionCreate, principal: Principal, db: Db
) -> DescriptionOut:
    target, _site = await _level_target(db, principal, body.level, body.target_id)
    row = Description(
        tenant_id=principal.tenant_id, tier=target.tier, **body.model_dump()
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return DescriptionOut.model_validate(row)


@router.get("/descriptions", response_model=list[DescriptionOut])
async def list_descriptions(
    level: Literal["site", "page", "flow", "component"],
    target_id: UUID,
    principal: Principal,
    db: Db,
) -> list[DescriptionOut]:
    await _level_target(db, principal, level, target_id)
    rows = await db.execute(
        select(Description)
        .where(
            Description.tenant_id == principal.tenant_id,
            Description.level == level,
            Description.target_id == target_id,
        )
        .order_by(Description.created_at)
    )
    return [DescriptionOut.model_validate(row) for row in rows.scalars()]


@router.patch("/descriptions/{description_id}", response_model=DescriptionOut)
async def update_description(
    description_id: UUID, body: DescriptionUpdate, principal: Principal, db: Db
) -> DescriptionOut:
    row = await _owned(db, Description, principal.tenant_id, description_id)
    if row is None:
        raise _not_found("description")
    await _level_target(db, principal, row.level, row.target_id)
    _apply_edits(db, principal, row, "description", body.model_dump(exclude_unset=True))
    await db.commit()
    await db.refresh(row)
    return DescriptionOut.model_validate(row)


_REVIEWABLE: Final[dict[str, Any]] = {
    "site": Site,
    "page": Page,
    "flow": Flow,
    "component": Component,
    "description": Description,
}


@router.post(
    "/review/{target_kind}/{target_id}",
    response_model=dict[str, Any],
    summary="Set a record's review state and quality (operator only)",
)
async def review_record(
    target_kind: Literal["site", "page", "flow", "component", "description"],
    target_id: UUID,
    body: ReviewWrite,
    principal: Principal,
    db: Db,
) -> dict[str, Any]:
    require_operator(principal, "curate a record")
    row = await _owned(db, _REVIEWABLE[target_kind], principal.tenant_id, target_id)
    if row is None:
        raise _not_found(target_kind)
    edits: dict[str, Any] = {}
    if body.review_state is not None:
        edits["review_state"] = body.review_state
    if body.quality is not None:
        edits["quality"] = body.quality
    elif body.clear_quality:
        edits["quality"] = None
    _apply_edits(db, principal, row, target_kind, edits)
    await db.commit()
    return {
        "target_kind": target_kind,
        "target_id": str(target_id),
        "review_state": row.review_state,
        "quality": row.quality,
    }


@router.get("/corrections", response_model=list[CorrectionOut])
async def list_corrections(
    target_kind: Literal[
        "site",
        "page",
        "flow",
        "component",
        "description",
        "capture_job",
        "site_personality",
        "design_principle",
    ],
    target_id: UUID,
    principal: Principal,
    db: Db,
) -> list[CorrectionOut]:
    """The correction log — operator only. It carries the operator's own
    judgements (an edited personality value, a curated quality, a confirmed
    context), including those of holdout sites, so it is never an agent
    read."""
    require_operator(principal, "read the correction log")
    rows = await db.execute(
        select(Correction)
        .where(
            Correction.tenant_id == principal.tenant_id,
            Correction.target_kind == target_kind,
            Correction.target_id == target_id,
        )
        .order_by(Correction.created_at)
    )
    return [CorrectionOut.model_validate(row) for row in rows.scalars()]
