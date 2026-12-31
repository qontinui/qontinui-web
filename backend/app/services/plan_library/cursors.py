"""Keyset fingerprints, positions and bound disclosure for the paged reads."""

from datetime import UTC, datetime
from uuid import UUID

from app.core import bounded_read
from app.core.bounded_read import (
    BoundedReadMeta,
    CursorScope,
    KeysetPosition,
    ScopeFingerprint,
)
from app.crud import work_artifact as crud
from app.models.work_artifact import WorkArtifact


def _since_scope(since: datetime | None) -> str | None:
    """``since`` as one canonical string for a cursor scope — UTC, micros."""
    if since is None:
        return None
    aware = since if since.tzinfo is not None else since.replace(tzinfo=UTC)
    return aware.astimezone(UTC).isoformat(timespec="microseconds")


def _walk_meta(
    *,
    shown: int,
    limit: int,
    total: int,
    last: KeysetPosition | None,
    fingerprint: ScopeFingerprint,
    lower_bound: bool = False,
) -> BoundedReadMeta:
    """The bounded-read keys for one page of a keyset walk.

    ``total`` is the count from the page's start position (exact unless
    ``lower_bound``: an upstream read stopped at its cap, so ``total`` only
    counts what was read and the bound is ``at_least`` / ``unknown``).
    ``last`` is the last served row's position, from which ``next_cursor`` is
    minted when rows remain.

    An empty page beside a positive count is a row that vanished between the
    count and the read: there is no position to resume from, so the bound did
    not resolve (``unknown``) rather than a cursor-less ``truncated: true``.
    """
    if last is None and total > shown:
        return bounded_read.unknown(shown, limit)
    cursor = fingerprint.encode(last) if last is not None else None
    if lower_bound:
        return bounded_read.from_lower_bound(
            shown, limit, more_read=total > shown, next_cursor=cursor
        )
    return bounded_read.from_count(
        shown, limit, total, next_cursor=cursor, enumerate_via=None
    )


def list_fingerprint(
    org_id: UUID | None,
    *,
    kind: str | None = None,
    status: str | None = None,
    repo: str | None = None,
    q: str | None = None,
    since: datetime | None = None,
    work_unit_slug: str | None = None,
    intent_ref: str | None = None,
    slug: str | None = None,
    spec_ref: str | None = None,
    tenant_id: UUID | None = None,
    tenant_source: str | None = None,
) -> ScopeFingerprint:
    """``GET /plan-library``'s cursor scope: the org and EVERY filter, as
    applied. A cursor minted under one filter set is refused under another."""
    return (
        CursorScope(crud.ARTIFACT_LIST_SORT_KEY)
        .opt_uuid("org", org_id)
        .opt_str("kind", kind)
        .opt_str("status", status)
        .opt_str("repo", repo)
        .opt_str("q", q)
        .opt_str("since", _since_scope(since))
        .opt_str("work_unit_slug", work_unit_slug)
        .opt_str("intent_ref", intent_ref)
        .opt_str("slug", slug)
        .opt_str("spec_ref", spec_ref)
        .opt_uuid("tenant_id", tenant_id)
        .opt_str("tenant_source", tenant_source)
        .finish()
    )


def candidates_fingerprint(
    org_id: UUID | None, *, include_coord: bool
) -> ScopeFingerprint:
    """``/candidates``' cursor scope — ``include_coord`` changes the population."""
    return (
        CursorScope(crud.CANDIDATE_SORT_KEY)
        .opt_uuid("org", org_id)
        .boolean("include_coord", include_coord)
        .finish()
    )


def followups_fingerprint(
    org_id: UUID | None,
    *,
    state: str = "open",
    repo: str | None = None,
    size_class: str | None = None,
    anchored: bool | None = None,
) -> ScopeFingerprint:
    """``/followups``' cursor scope: the org and EVERY filter, as applied — a
    cursor minted under one state or filter set is refused under another."""
    return (
        CursorScope(crud.FOLLOWUP_SORT_KEY)
        .opt_uuid("org", org_id)
        .opt_str("state", state)
        .opt_str("repo", repo)
        .opt_str("size_class", size_class)
        .opt_str(
            "anchored", None if anchored is None else ("true" if anchored else "false")
        )
        .finish()
    )


def reconciliation_fingerprint(
    org_id: UUID | None, *, include_coord: bool, q: str | None
) -> ScopeFingerprint:
    """``/reconciliation``'s cursor scope. ``include_custody`` is NOT in it:
    it annotates rows and never changes which stems the walk contains."""
    return (
        CursorScope(crud.RECONCILIATION_SORT_KEY)
        .opt_uuid("org", org_id)
        .boolean("include_coord", include_coord)
        .opt_str("q", q)
        .finish()
    )


def _artifact_position(row: WorkArtifact) -> KeysetPosition:
    """A list row's :data:`~app.crud.work_artifact.ARTIFACT_LIST_SORT_KEY`
    position."""
    return KeysetPosition(at=row.created_at, id=row.id)
