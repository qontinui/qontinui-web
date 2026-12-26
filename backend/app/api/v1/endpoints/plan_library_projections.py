"""Projection provenance — ``GET /api/v1/plan-library/projections``.

Phase 5 (design decision D3) of
``2026-12-08-the-factory-rebuilds-a-component-from-intent-and-recorded-behaviour``.

The write half is ``POST /plan-library``'s optional ``projections``; this route
reads back what each producer build derived from each body.

Route order: ``plan_library.py`` declares ``GET /{artifact_id}`` under the same
prefix, so ``app/api/v1/api.py`` includes THIS router first — see the same note
in ``plan_library_scan_roots.py``.
"""

from datetime import UTC, datetime
from typing import cast
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_audit_actor_user
from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.plan_library import _CURSOR_DESCRIPTION, _resolve_org_id
from app.core import bounded_read
from app.core.bounded_read import CursorScope, KeysetPosition, ScopeFingerprint
from app.crud import work_artifact_projections as crud
from app.models.user import User
from app.schemas.plan_library_projections import (
    GitDirty,
    WorkArtifactProjectionListResponse,
    WorkArtifactProjectionRow,
)
from app.services.plan_scan_root_health import fresh_since

router = APIRouter(route_class=StrictQueryRoute)


def projections_fingerprint(
    org_id: UUID | None,
    *,
    kind: str | None = None,
    producer: str | None = None,
    git_sha: str | None = None,
    clean_only: bool = False,
) -> ScopeFingerprint:
    """This route's cursor scope: the org and EVERY filter, as applied."""
    return (
        CursorScope(crud.PROJECTION_SORT_KEY)
        .opt_uuid("org", org_id)
        .opt_str("kind", kind)
        .opt_str("producer", producer)
        .opt_str("git_sha", git_sha)
        .boolean("clean_only", clean_only)
        .finish()
    )


def _row(record: crud.ProjectionRecord) -> WorkArtifactProjectionRow:
    build, projection = record.build, record.projection
    return WorkArtifactProjectionRow(
        id=build.id,
        projection_id=projection.id,
        artifact_id=projection.artifact_id,
        kind=record.kind,
        slug=record.slug,
        source_repo=record.source_repo,
        content_sha256=projection.content_sha256,
        projection_sha256=projection.projection_sha256,
        projection=projection.projection,
        projection_first_seen_at=projection.first_seen_at,
        projection_last_seen_at=projection.last_seen_at,
        producer=build.producer,
        producer_src_hash=build.producer_src_hash,
        git_sha=build.git_sha,
        git_dirty=cast(GitDirty, build.git_dirty),
        rust_src_hash=build.rust_src_hash,
        writer_device_id=build.writer_device_id,
        writer_is_scan_root=record.writer_is_scan_root,
        first_seen_at=build.first_seen_at,
        last_seen_at=build.last_seen_at,
        push_count=build.push_count,
    )


@router.get(
    "/projections",
    response_model=WorkArtifactProjectionListResponse,
    summary="What each producer build derived from each artifact body",
)
async def list_work_artifact_projections(
    kind: str | None = Query(None, description="Exact artifact kind"),
    producer: str | None = Query(None, description="Exact producer name"),
    git_sha: str | None = Query(
        None, description="Exact build sha, as the producer's build stamped it"
    ),
    clean_only: bool = Query(
        False,
        description=(
            "Only rows whose build is clean (git_dirty exactly false, git_sha "
            "not unknown) AND whose writer is a device with a non-stale, "
            "non-superseded scan-root reading for the artifact's source_repo. "
            "The second half "
            "is judged NOW: when a device stops reporting, its rows leave this "
            "view and stay in the unfiltered one."
        ),
    ),
    cursor: str | None = Query(None, description=_CURSOR_DESCRIPTION),
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> WorkArtifactProjectionListResponse:
    """The caller's organization's provenance rows, oldest first.

    One item per (projection, producer build, writer). Same credentials as the
    plan-library list. A keyset walk on the immutable first-seen time, so rows
    that arrive during a walk are appended to it. The time is stamped before
    the push commits, so a push in flight as the cursor passes can be missed
    by this walk; the next walk returns it. A page of very large projections
    ends before ``limit`` rows; follow ``next_cursor`` as usual.

    ``clean_only`` narrows the CANDIDATES for evidence. Any session on a device
    can post with that device's token, so a row is evidence only once re-running
    the named producer at ``git_sha`` on the stored body gives the same
    ``projection_sha256``.
    """
    org_id = await _resolve_org_id(db, current_user)
    fingerprint = projections_fingerprint(
        org_id,
        kind=kind,
        producer=producer,
        git_sha=git_sha,
        clean_only=clean_only,
    )
    after = fingerprint.decode_param(cursor, surface="GET /plan-library/projections")
    cutoff = fresh_since(datetime.now(UTC))
    scan_root_devices = await crud.count_fresh_scan_root_devices(
        db, org_id=org_id, fresh_since=cutoff
    )
    kept: list[crud.ProjectionRecord] = []
    more = False
    # With no fresh device nothing can qualify; do not walk the store to say so.
    if scan_root_devices or not clean_only:
        kept, more = await crud.list_projections(
            db,
            org_id=org_id,
            kind=kind,
            producer=producer,
            git_sha=git_sha,
            clean_only=clean_only,
            after=after,
            limit=limit,
            fresh_since=cutoff,
        )
    # A page the byte budget ended early was bounded at the rows it holds.
    meta = bounded_read.from_probe(
        len(kept) + more,
        len(kept) if more else limit,
        next_cursor=(
            fingerprint.encode(
                KeysetPosition(at=kept[-1].build.first_seen_at, id=kept[-1].build.id)
            )
            if kept
            else None
        ),
        enumerate_via=None,
    )
    return WorkArtifactProjectionListResponse(
        **meta.model_dump(),
        items=[_row(record) for record in kept],
        fresh_scan_root_devices=scan_root_devices,
    )
