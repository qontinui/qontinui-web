"""The takedown: rows, judgement rows and reference-counted blobs.

One transaction, so one module. The caller commits, then deletes the objects.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import Select, and_, bindparam, delete, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.design_refs import (
    Blob,
    Capture,
    CaptureSource,
    Comparison,
    Component,
    Correction,
    Description,
    DesignPrinciple,
    DesignPrincipleEvidence,
    DoNotCapture,
    Flow,
    Page,
    PerceptionRating,
    ReplayBundle,
    Site,
    SitePersonality,
)
from app.services.design_refs.blobs import referenced_keys
from app.services.design_refs.capture_jobs import _cancel_covered_jobs
from app.services.design_refs.sites import (
    normalise_domain,
    reference_support,
    url_domain_and_path,
)

logger = structlog.get_logger(__name__)


@dataclass
class TakedownOutcome:
    sites: int = 0
    pages: int = 0
    flows: int = 0
    captures: int = 0
    components: int = 0
    descriptions: int = 0
    ratings: int = 0
    comparisons: int = 0
    personality_rows: int = 0
    evidence_rows: int = 0
    corrections: int = 0
    principles_reverted: list[UUID] = field(default_factory=list)
    blobs_deleted: int = 0
    blobs_kept: int = 0
    do_not_capture: list[str] = field(default_factory=list)
    #: Object keys to delete from storage once the transaction committed.
    object_keys: list[str] = field(default_factory=list)


def _rowcount(result: Any) -> int:
    """A DELETE/UPDATE's affected-row count (a ``CursorResult`` attribute)."""
    return int(getattr(result, "rowcount", 0) or 0)


async def _ids(db: AsyncSession, stmt: Select[Any]) -> set[UUID]:
    return {row[0] for row in (await db.execute(stmt)).all()}


async def _record_keys(
    db: AsyncSession,
    tenant_id: UUID,
    capture_ids: set[UUID],
    component_ids: set[UUID],
    page_ids: set[UUID],
) -> set[str]:
    keys: set[str] = set()
    if capture_ids:
        for row in (
            await db.execute(
                select(
                    Capture.screenshot_key,
                    Capture.structure_key,
                    Capture.styles_key,
                    Capture.a11y_key,
                ).where(Capture.tenant_id == tenant_id, Capture.id.in_(capture_ids))
            )
        ).all():
            keys.update(k for k in row if k)
    if component_ids:
        keys.update(
            k
            for (k,) in (
                await db.execute(
                    select(Component.crop_key).where(
                        Component.tenant_id == tenant_id,
                        Component.id.in_(component_ids),
                    )
                )
            ).all()
            if k
        )
    if page_ids:
        keys.update(
            k
            for (k,) in (
                await db.execute(
                    select(ReplayBundle.bundle_key).where(
                        ReplayBundle.tenant_id == tenant_id,
                        ReplayBundle.page_id.in_(page_ids),
                    )
                )
            ).all()
        )
        for (parts,) in (
            await db.execute(
                select(CaptureSource.parts).where(
                    CaptureSource.tenant_id == tenant_id,
                    CaptureSource.page_id.in_(page_ids),
                )
            )
        ).all():
            for part in (parts or {}).values():
                if isinstance(part, dict) and part.get("key"):
                    keys.add(str(part["key"]))
    return keys


async def takedown(
    db: AsyncSession,
    tenant_id: UUID,
    *,
    actor_id: str,
    reason: str,
    domain: str | None = None,
    target_kind: str | None = None,
    target_id: UUID | None = None,
) -> TakedownOutcome:
    """Remove a domain (every tier) or one record, and everything that
    names it. Runs in the caller's transaction; the caller commits, THEN
    deletes ``outcome.object_keys`` from storage (:func:`delete_objects`), so
    a rolled-back takedown never loses a blob.

    * Rows: the record tree (sites → pages, flows → captures, sources,
      bundles, components → fingerprints), their descriptions and corrections,
      and every judgement row targeting a removed site, page or component
      (ratings, comparisons, personality rows, the principle-evidence rows
      citing them). A flow keeps its other steps when one page goes.
    * Principles left with supporting evidence from fewer than two reference
      sites revert from ``approved`` to ``proposed``.
    * Blobs: reference-counted — a key no surviving record names loses its
      ``blob`` row and its object; one another record still names is kept.
    * The domain (or the page's domain + path) joins ``do_not_capture``.
    """
    out = TakedownOutcome()
    site_ids: set[UUID] = set()
    page_ids: set[UUID] = set()
    flow_ids: set[UUID] = set()
    component_ids: set[UUID] = set()
    dnc: list[tuple[str, str]] = []

    if domain is not None:
        host = normalise_domain(domain)
        site_ids = await _ids(
            db, select(Site.id).where(Site.tenant_id == tenant_id, Site.domain == host)
        )
        dnc.append((host, ""))
    elif target_kind == "site":
        rows = (
            await db.execute(
                select(Site.id, Site.domain).where(
                    Site.tenant_id == tenant_id, Site.id == target_id
                )
            )
        ).all()
        site_ids = {row[0] for row in rows}
        dnc.extend((row[1], "") for row in rows)
    elif target_kind == "page":
        rows = (
            await db.execute(
                select(Page.id, Page.url).where(
                    Page.tenant_id == tenant_id, Page.id == target_id
                )
            )
        ).all()
        page_ids = {row[0] for row in rows}
        dnc.extend(url_domain_and_path(row[1]) for row in rows)
    elif target_kind == "flow":
        flow_ids = await _ids(
            db, select(Flow.id).where(Flow.tenant_id == tenant_id, Flow.id == target_id)
        )
    elif target_kind == "component":
        component_ids = await _ids(
            db,
            select(Component.id).where(
                Component.tenant_id == tenant_id, Component.id == target_id
            ),
        )

    if site_ids:
        page_ids |= await _ids(
            db,
            select(Page.id).where(
                Page.tenant_id == tenant_id, Page.site_id.in_(site_ids)
            ),
        )
        flow_ids |= await _ids(
            db,
            select(Flow.id).where(
                Flow.tenant_id == tenant_id, Flow.site_id.in_(site_ids)
            ),
        )
    capture_ids: set[UUID] = set()
    if page_ids:
        component_ids |= await _ids(
            db,
            select(Component.id).where(
                Component.tenant_id == tenant_id, Component.page_id.in_(page_ids)
            ),
        )
        capture_ids = await _ids(
            db,
            select(Capture.id).where(
                Capture.tenant_id == tenant_id, Capture.page_id.in_(page_ids)
            ),
        )

    candidate_keys = await _record_keys(
        db, tenant_id, capture_ids, component_ids, page_ids
    )

    # ── judgement rows ──
    removed_by_kind = {"site": site_ids, "page": page_ids, "component": component_ids}
    rating_conditions = [
        and_(PerceptionRating.target_kind == kind, PerceptionRating.target_id.in_(ids))
        for kind, ids in removed_by_kind.items()
        if ids
    ]
    if page_ids:
        rating_conditions.append(PerceptionRating.context_page_id.in_(page_ids))
    rating_ids: set[UUID] = set()
    if rating_conditions:
        rating_ids = await _ids(
            db,
            select(PerceptionRating.id).where(
                PerceptionRating.tenant_id == tenant_id, or_(*rating_conditions)
            ),
        )
    comparison_conditions = [
        and_(
            Comparison.target_kind == kind,
            or_(Comparison.a_id.in_(ids), Comparison.b_id.in_(ids)),
        )
        for kind, ids in removed_by_kind.items()
        if ids
    ]
    comparison_ids: set[UUID] = set()
    if comparison_conditions:
        comparison_ids = await _ids(
            db,
            select(Comparison.id).where(
                Comparison.tenant_id == tenant_id, or_(*comparison_conditions)
            ),
        )

    evidence_conditions = []
    if rating_ids:
        evidence_conditions.append(
            and_(
                DesignPrincipleEvidence.evidence_kind == "perception_rating",
                DesignPrincipleEvidence.evidence_id.in_(rating_ids),
            )
        )
    if comparison_ids:
        evidence_conditions.append(
            and_(
                DesignPrincipleEvidence.evidence_kind == "comparison",
                DesignPrincipleEvidence.evidence_id.in_(comparison_ids),
            )
        )
    if site_ids:
        evidence_conditions.append(
            DesignPrincipleEvidence.site_ids.op("&&")(
                bindparam(
                    "removed_sites", list(site_ids), type_=ARRAY(PGUUID(as_uuid=True))
                )
            )
        )
    affected_principles: set[UUID] = set()
    if evidence_conditions:
        deleted_evidence = (
            await db.execute(
                delete(DesignPrincipleEvidence)
                .where(
                    DesignPrincipleEvidence.tenant_id == tenant_id,
                    or_(*evidence_conditions),
                )
                .returning(DesignPrincipleEvidence.principle_id)
            )
        ).all()
        out.evidence_rows = len(deleted_evidence)
        affected_principles = {row[0] for row in deleted_evidence}
    if rating_ids:
        out.ratings = _rowcount(
            await db.execute(
                delete(PerceptionRating).where(
                    PerceptionRating.tenant_id == tenant_id,
                    PerceptionRating.id.in_(rating_ids),
                )
            )
        )
    if comparison_ids:
        out.comparisons = _rowcount(
            await db.execute(
                delete(Comparison).where(
                    Comparison.tenant_id == tenant_id, Comparison.id.in_(comparison_ids)
                )
            )
        )
    personality_ids: set[UUID] = set()
    if site_ids:
        personality_ids = await _ids(
            db,
            select(SitePersonality.id).where(
                SitePersonality.tenant_id == tenant_id,
                SitePersonality.site_id.in_(site_ids),
            ),
        )
        out.personality_rows = _rowcount(
            await db.execute(
                delete(SitePersonality).where(
                    SitePersonality.tenant_id == tenant_id,
                    SitePersonality.site_id.in_(site_ids),
                )
            )
        )

    # ── descriptions and corrections of removed records ──
    described = [
        and_(Description.level == level, Description.target_id.in_(ids))
        for level, ids in (
            ("site", site_ids),
            ("page", page_ids),
            ("flow", flow_ids),
            ("component", component_ids),
        )
        if ids
    ]
    description_ids: set[UUID] = set()
    if described:
        description_ids = await _ids(
            db,
            select(Description.id).where(
                Description.tenant_id == tenant_id, or_(*described)
            ),
        )
        out.descriptions = _rowcount(
            await db.execute(
                delete(Description).where(
                    Description.tenant_id == tenant_id,
                    Description.id.in_(description_ids),
                )
            )
        )
    corrected = [
        and_(Correction.target_kind == kind, Correction.target_id.in_(ids))
        for kind, ids in (
            ("site", site_ids),
            ("page", page_ids),
            ("flow", flow_ids),
            ("component", component_ids),
            ("description", description_ids),
            ("site_personality", personality_ids),
        )
        if ids
    ]
    if corrected:
        out.corrections = _rowcount(
            await db.execute(
                delete(Correction).where(
                    Correction.tenant_id == tenant_id, or_(*corrected)
                )
            )
        )

    # ── the record rows (FKs cascade down the tree) ──
    if page_ids and not site_ids:
        # A surviving flow keeps its other steps.
        for flow in (
            await db.execute(
                select(Flow).where(
                    Flow.tenant_id == tenant_id,
                    Flow.id.not_in(flow_ids or {UUID(int=0)}),
                )
            )
        ).scalars():
            removed_pages = {str(p) for p in page_ids}
            kept = [
                step
                for step in flow.steps or []
                if not (
                    isinstance(step, dict) and str(step.get("page_id")) in removed_pages
                )
            ]
            if kept != (flow.steps or []):
                flow.steps = kept
    out.captures = len(capture_ids)
    out.components = len(component_ids)
    out.pages = len(page_ids)
    out.flows = len(flow_ids)
    out.sites = len(site_ids)
    if component_ids:
        await db.execute(
            delete(Component).where(
                Component.tenant_id == tenant_id, Component.id.in_(component_ids)
            )
        )
    if flow_ids:
        await db.execute(
            delete(Flow).where(Flow.tenant_id == tenant_id, Flow.id.in_(flow_ids))
        )
    if page_ids:
        await db.execute(
            delete(Page).where(Page.tenant_id == tenant_id, Page.id.in_(page_ids))
        )
    if site_ids:
        await db.execute(
            delete(Site).where(Site.tenant_id == tenant_id, Site.id.in_(site_ids))
        )
    await db.flush()

    # ── principles left below two reference sites revert ──
    for principle_id in sorted(affected_principles, key=str):
        principle = (
            await db.execute(
                select(DesignPrinciple).where(
                    DesignPrinciple.tenant_id == tenant_id,
                    DesignPrinciple.id == principle_id,
                )
            )
        ).scalar_one_or_none()
        if principle is None or principle.status != "approved":
            continue
        if len(await reference_support(db, tenant_id, principle_id)) >= 2:
            continue
        principle.status = "proposed"
        principle.approved_by = None
        principle.approved_at = None
        db.add(
            Correction(
                tenant_id=tenant_id,
                target_kind="design_principle",
                target_id=principle_id,
                field="status",
                from_value="approved",
                to_value="proposed",
                actor_kind="operator",
                actor_id=actor_id,
            )
        )
        out.principles_reverted.append(principle_id)

    # ── do-not-capture ──
    for host, path in dnc:
        existing = (
            await db.execute(
                select(DoNotCapture.id).where(
                    DoNotCapture.tenant_id == tenant_id,
                    DoNotCapture.domain == host,
                    DoNotCapture.path_prefix == ("" if path in ("", "/") else path),
                )
            )
        ).scalar()
        prefix = "" if path in ("", "/") else path
        if existing is None:
            db.add(
                DoNotCapture(
                    tenant_id=tenant_id,
                    domain=host,
                    path_prefix=prefix,
                    reason=reason,
                    created_by=actor_id,
                )
            )
        out.do_not_capture.append(host + prefix)
    await db.flush()
    if dnc:
        await _cancel_covered_jobs(db, tenant_id, actor_id)

    # ── blobs, reference-counted ──
    # Lock the candidate blob rows FOR UPDATE before counting references: a
    # record being created against one of them holds FOR SHARE on its row
    # (``_require_blobs``) until it commits, so this waits for it and the
    # count below (a new statement under READ COMMITTED) sees it. A record
    # that arrives after this lock finds the row deleted and is refused.
    if candidate_keys:
        await db.execute(
            select(Blob.key)
            .where(Blob.tenant_id == tenant_id, Blob.key.in_(sorted(candidate_keys)))
            .order_by(Blob.key)
            .with_for_update()
        )
    still = await referenced_keys(db, tenant_id, candidate_keys)
    orphaned = sorted(candidate_keys - still)
    out.blobs_kept = len(candidate_keys & still)
    if orphaned:
        await db.execute(
            delete(Blob).where(Blob.tenant_id == tenant_id, Blob.key.in_(orphaned))
        )
    out.blobs_deleted = len(orphaned)
    out.object_keys = orphaned
    logger.info(
        "design_refs_takedown",
        tenant_id=str(tenant_id),
        domain=domain,
        target_kind=target_kind,
        target_id=str(target_id) if target_id else None,
        sites=out.sites,
        pages=out.pages,
        blobs_deleted=out.blobs_deleted,
        blobs_kept=out.blobs_kept,
    )
    return out
