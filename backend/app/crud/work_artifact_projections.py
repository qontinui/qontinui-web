"""Projection provenance: the upsert's writes and the read's keyset walk.

Phase 5 (design decision D3) of
``2026-12-08-the-factory-rebuilds-a-component-from-intent-and-recorded-behaviour``.

The writes never commit: :func:`record_projections` runs inside
``crud.work_artifact.upsert_artifact``'s transaction, so an artifact revision
and the provenance pushed with it land together or not at all.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    DateTime,
    Text,
    Uuid,
    cast,
    func,
    literal,
    select,
    tuple_,
)
from sqlalchemy.dialects.postgresql import Insert, insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.dml import ReturningInsert

from app.core.bounded_read import KeysetPosition, SortKey
from app.models.plan_scan_root import PlanScanRootObservation
from app.models.work_artifact import NIL_ORGANIZATION_ID, WorkArtifact
from app.models.work_artifact_projection import (
    BUILD_IDENTITY,
    PROJECTION_IDENTITY,
    UNKNOWN_GIT_SHA,
    WorkArtifactProjection,
    WorkArtifactProjectionBuild,
)
from app.schemas.plan_library_projections import (
    WorkArtifactProjectionIn,
    compute_projection_sha256,
)

#: ``GET /plan-library/projections`` — oldest first. ``first_seen_at`` has no
#: UPDATE site: both statements below leave it out of their conflict arms.
PROJECTION_SORT_KEY = SortKey(
    "agent.work_artifact_projection_builds:first_seen_at,id asc"
)

#: Projection text one page may carry. A page ends early rather than exceed it,
#: but always holds at least one row, so a walk always advances.
PAGE_BYTES_MAX = 8 * 1024 * 1024

#: Rows fetched at a time, so a page that ends early leaves the rest unread. Low
#: because these rows are in memory before the budget sees them, and JSONB can
#: spell a value longer than the canonical text the write cap measured.
_FETCH_ROWS = 4


def projection_upsert_statement(
    *,
    artifact_id: UUID,
    content_sha256: str,
    projection_sha256: str,
    projection: dict[str, Any],
    seen_at: datetime,
) -> ReturningInsert[tuple[UUID]]:
    """Insert one distinct output, or touch its ``last_seen_at``."""
    stmt = insert(WorkArtifactProjection).values(
        artifact_id=artifact_id,
        content_sha256=content_sha256,
        projection_sha256=projection_sha256,
        projection=projection,
        first_seen_at=seen_at,
        last_seen_at=seen_at,
    )
    return stmt.on_conflict_do_update(
        constraint=PROJECTION_IDENTITY,
        set_={
            # Two servers' clocks: a touch never moves the time backwards.
            "last_seen_at": func.greatest(
                WorkArtifactProjection.last_seen_at, stmt.excluded.last_seen_at
            )
        },
    ).returning(WorkArtifactProjection.id)


def build_upsert_statement(
    *,
    projection_id: UUID,
    producer: str,
    producer_src_hash: str,
    git_sha: str,
    git_dirty: str,
    rust_src_hash: str,
    writer_device_id: UUID | None,
    seen_at: datetime,
) -> Insert:
    """Insert one build's row, or touch its time and count the push."""
    stmt = insert(WorkArtifactProjectionBuild).values(
        projection_id=projection_id,
        producer=producer,
        producer_src_hash=producer_src_hash,
        git_sha=git_sha,
        git_dirty=git_dirty,
        rust_src_hash=rust_src_hash,
        writer_device_id=writer_device_id,
        first_seen_at=seen_at,
        last_seen_at=seen_at,
        push_count=1,
    )
    return stmt.on_conflict_do_update(
        constraint=BUILD_IDENTITY,
        set_={
            "last_seen_at": func.greatest(
                WorkArtifactProjectionBuild.last_seen_at, stmt.excluded.last_seen_at
            ),
            "push_count": WorkArtifactProjectionBuild.push_count + 1,
        },
    )


async def record_projections(
    db: AsyncSession,
    *,
    artifact_id: UUID,
    content_sha256: str,
    projections: Sequence[WorkArtifactProjectionIn],
    writer_device_id: UUID | None,
) -> None:
    """Write or touch the rows for one push. Does NOT commit.

    Entries are written in digest order, so two concurrent pushes of the same
    outputs lock these rows in the same order. The artifact row stays out of
    that order: a new output's foreign key takes ``KEY SHARE`` on it, which the
    caller's ``FOR NO KEY UPDATE`` does not block (a ``FOR UPDATE`` would, and
    could deadlock).
    """
    seen_at = datetime.now(UTC)
    ordered = sorted(
        ((compute_projection_sha256(p.projection), p) for p in projections),
        key=lambda pair: (pair[0], pair[1].producer),
    )
    for digest, entry in ordered:
        projection_id = (
            await db.execute(
                projection_upsert_statement(
                    artifact_id=artifact_id,
                    content_sha256=content_sha256,
                    projection_sha256=digest,
                    projection=entry.projection,
                    seen_at=seen_at,
                )
            )
        ).scalar_one()
        await db.execute(
            build_upsert_statement(
                projection_id=projection_id,
                producer=entry.producer,
                producer_src_hash=entry.producer_src_hash,
                git_sha=entry.git_sha,
                git_dirty=entry.git_dirty,
                rust_src_hash=entry.rust_src_hash,
                writer_device_id=writer_device_id,
                seen_at=seen_at,
            )
        )


# ───────────────────────────── the read ─────────────────────────────


@dataclass(frozen=True, slots=True)
class ProjectionRecord:
    """One joined row: a build, the output it derived, and the artifact."""

    build: WorkArtifactProjectionBuild
    projection: WorkArtifactProjection
    kind: str
    slug: str
    source_repo: str | None
    writer_is_scan_root: bool


def _fresh_reading(
    org_id: UUID | None, *, fresh_since: datetime
) -> ColumnElement[bool]:
    """This organization's scan-root readings that still describe their device.

    Received after ``fresh_since`` (``services.plan_scan_root_health``: older
    ones are stale) AND the newest report was the one stored. A declined
    out-of-order report refreshes ``received_at`` over an older reading, which
    ``GET /scan-roots`` serves as ``unknown`` for the same reason.
    """
    return (
        (
            func.coalesce(PlanScanRootObservation.organization_id, NIL_ORGANIZATION_ID)
            == func.coalesce(org_id, NIL_ORGANIZATION_ID)
        )
        & (PlanScanRootObservation.received_at > fresh_since)
        & PlanScanRootObservation.last_report_applied.is_(True)
    )


def _writer_is_scan_root(
    org_id: UUID | None, *, fresh_since: datetime
) -> ColumnElement[bool]:
    """The row's writer is a device scanning the artifact's own source repo.

    NULL on either side matches nothing, so a caller that is not a device, and
    an artifact with no ``source_repo``, are never scan-root rows.
    """
    return (
        select(PlanScanRootObservation.id)
        .where(
            _fresh_reading(org_id, fresh_since=fresh_since),
            PlanScanRootObservation.device_id
            == WorkArtifactProjectionBuild.writer_device_id,
            PlanScanRootObservation.source_repo == WorkArtifact.source_repo,
        )
        .correlate(WorkArtifactProjectionBuild, WorkArtifact)
        .exists()
    )


async def list_projections(
    db: AsyncSession,
    *,
    org_id: UUID | None,
    kind: str | None,
    producer: str | None,
    git_sha: str | None,
    clean_only: bool,
    after: KeysetPosition | None,
    limit: int,
    fresh_since: datetime,
) -> tuple[list[ProjectionRecord], bool]:
    """One page of rows after ``after``, oldest first, and whether more follow.

    A page ends at ``limit`` rows or at ``PAGE_BYTES_MAX``, whichever is first.
    """
    scan_root = _writer_is_scan_root(org_id, fresh_since=fresh_since)
    stmt = (
        select(
            WorkArtifactProjectionBuild,
            WorkArtifactProjection,
            WorkArtifact.kind,
            WorkArtifact.slug,
            WorkArtifact.source_repo,
            scan_root.label("writer_is_scan_root"),
            func.octet_length(cast(WorkArtifactProjection.projection, Text)),
        )
        .join(
            WorkArtifactProjection,
            WorkArtifactProjection.id == WorkArtifactProjectionBuild.projection_id,
        )
        .join(WorkArtifact, WorkArtifact.id == WorkArtifactProjection.artifact_id)
        .where(
            func.coalesce(WorkArtifact.organization_id, NIL_ORGANIZATION_ID)
            == func.coalesce(org_id, NIL_ORGANIZATION_ID)
        )
        # The conflict arms write past the ORM, so a loaded row may be stale.
        .execution_options(populate_existing=True, yield_per=_FETCH_ROWS)
    )
    if kind is not None:
        stmt = stmt.where(WorkArtifact.kind == kind)
    if producer is not None:
        stmt = stmt.where(WorkArtifactProjectionBuild.producer == producer)
    if git_sha is not None:
        stmt = stmt.where(WorkArtifactProjectionBuild.git_sha == git_sha)
    if clean_only:
        stmt = stmt.where(
            WorkArtifactProjectionBuild.git_dirty == "false",
            WorkArtifactProjectionBuild.git_sha != UNKNOWN_GIT_SHA,
            scan_root,
        )
    walked = (
        WorkArtifactProjectionBuild.first_seen_at,
        WorkArtifactProjectionBuild.id,
    )
    if after is not None:
        stmt = stmt.where(
            tuple_(*walked)
            > tuple_(
                literal(after.at, DateTime(timezone=True)), literal(after.id, Uuid())
            )
        )
    page: list[ProjectionRecord] = []
    page_bytes = 0
    result = await db.stream(stmt.order_by(*walked).limit(limit + 1))
    try:
        async for *record, size in result:
            page_bytes += size
            if len(page) == limit or (page and page_bytes > PAGE_BYTES_MAX):
                return page, True
            page.append(ProjectionRecord(*record))
    finally:
        await result.close()
    return page, False


async def count_fresh_scan_root_devices(
    db: AsyncSession, *, org_id: UUID | None, fresh_since: datetime
) -> int:
    """How many devices could be a ``clean_only`` writer right now."""
    stmt = (
        select(func.count(func.distinct(PlanScanRootObservation.device_id)))
        .select_from(PlanScanRootObservation)
        .where(
            _fresh_reading(org_id, fresh_since=fresh_since),
            # A reading that names no source repo matches no artifact.
            PlanScanRootObservation.source_repo.is_not(None),
        )
    )
    return int((await db.execute(stmt)).scalar_one())
