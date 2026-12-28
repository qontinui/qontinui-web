"""The corpus-health block, row currency and the best-effort re-rate."""

from collections.abc import Sequence
from datetime import UTC, datetime
from typing import get_args
from uuid import UUID

import structlog
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud import plan_scan_root as scan_root_crud
from app.crud import work_artifact as crud
from app.models.work_artifact import WorkArtifact
from app.schemas.plan_library import (
    CapturedBy,
    CaptureDoorHealth,
    CaptureHealthResponse,
    CorpusHealth,
    StatusCurrency,
)
from app.schemas.plan_library_scan_roots import ScanRootListResponse
from app.services.plan_library.coord_answers import _cap_reason
from app.services.plan_library.presenters import _currency
from app.services.plan_scan_root_health import (
    scan_roots_health,
    scan_roots_read_failed,
    status_currency_inputs,
)

logger = structlog.get_logger(__name__)


def _capture_health_response(
    census: Sequence[crud.CaptureDoorCensus],
) -> CaptureHealthResponse:
    """Fold the crud census onto the schema vocabulary — zeros included.

    Every door in :data:`CapturedBy` appears, an unused one as an explicit
    ``0``; a door the CHECK constraint allows but this build does not
    recognise is appended with ``known: false`` rather than swallowed.
    Shared by ``/capture-health`` and the list page's ``corpus_health`` so
    the two renderings of one census are one function.
    """
    known_doors: tuple[str, ...] = get_args(CapturedBy)
    observed = {row.captured_by: row for row in census}

    doors = []
    for door in known_doors:
        row = observed.get(door)
        doors.append(
            CaptureDoorHealth(
                captured_by=door,
                count=row.count if row else 0,
                known=True,
                first_at=row.first_at if row else None,
                last_touched_at=row.last_touched_at if row else None,
            )
        )
    doors.extend(
        CaptureDoorHealth(
            captured_by=row.captured_by,
            count=row.count,
            known=False,
            first_at=row.first_at,
            last_touched_at=row.last_touched_at,
        )
        for row in census
        if row.captured_by not in known_doors
    )
    _, _, newest = crud.corpus_totals(census)
    return CaptureHealthResponse(
        total=sum(d.count for d in doors),
        doors=doors,
        newest_updated_at=newest,
    )


async def _load_corpus_health(db: AsyncSession, *, org_id: UUID | None) -> CorpusHealth:
    """The ``corpus_health`` block for ``org_id`` — list pages and ``/candidates``.

    One function so the two routes that carry the block cannot drift: the
    capture census is ``/capture-health``'s, and ``scan_roots`` is
    ``GET /plan-library/scan-roots``'s, each through that route's own builder.
    UNFILTERED by any page query, org-scoped like the page.

    The scan-root read is REPORT-ONLY beside a corpus read, so its failure
    must not fail the page: it runs in a savepoint (a failed statement would
    otherwise poison the request's transaction for everything after it) and
    degrades to ``scan_roots_read_failed`` — ``state: "unknown"``, never an
    empty list that reads as "no drift". ``GET /plan-library/scan-roots``
    itself does not degrade: the readings are its whole answer.

    The block's ``coverage`` is deliberately EMPTY here, with
    ``coverage_detail`` saying so — design decision D2 of
    ``2026-09-15-captured-vs-authored-coverage-is-a-set-difference``. This
    function rides every ``GET /plan-library`` page and ``/candidates``
    including the runner's loopback search, and the coverage set difference is
    an anti-join over every authored stem; it belongs to the one route whose
    whole answer the readings are. That is also why the read below is the
    DEFERRED ``list_observations``: the stem columns are never rendered here,
    and touching one after this savepoint has exited would raise
    ``MissingGreenlet`` and take down the page rather than degrade.
    """
    census = await crud.capture_health(db, org_id=org_id)
    scan_roots = await _load_scan_roots(db, org_id=org_id)
    artifact_count, plan_count, newest = crud.corpus_totals(census)
    return CorpusHealth(
        artifact_count=artifact_count,
        plan_count=plan_count,
        newest_updated_at=newest,
        capture=_capture_health_response(census),
        scan_roots=scan_roots,
    )


async def _load_scan_roots(
    db: AsyncSession, *, org_id: UUID | None
) -> ScanRootListResponse:
    """``corpus_health.scan_roots`` alone — the degrading scan-root read.

    Degrades on BOTH halves: a failed read (inside a savepoint) and a failed
    rendering of what was read — every route that serves the block, list pages
    included, reads ``unknown`` with a ``read_failed:`` detail rather than 500.

    Split out of :func:`_load_corpus_health` so a single-artifact route can
    judge its row's ``status_currency`` against the SAME rendering (readings
    AND refusals, so retirement liveness matches the list route's) without
    also paying for the corpus-wide capture census it never serves.
    """
    try:
        async with db.begin_nested():
            observations = await scan_root_crud.list_observations(db, org_id=org_id)
            # Same savepoint: a refused device must read ``refused:`` here
            # exactly as on ``GET /plan-library/scan-roots``, and a failed
            # refusal read degrades the block like a failed reading read.
            refusals = await scan_root_crud.list_refusals(db, org_id=org_id)
    except SQLAlchemyError as exc:
        # The page names only the class; the log carries the traceback, so a
        # missing migration and a timeout stay distinguishable to an operator —
        # and so does a session-misuse bug this broad catch would otherwise
        # hide as a report-only degradation.
        logger.warning(
            "plan_library.corpus_health_scan_roots_read_failed",
            error=type(exc).__name__,
            exc_info=True,
        )
        return scan_roots_read_failed(exc)
    try:
        return scan_roots_health(observations, now=datetime.now(UTC), refusals=refusals)
    except Exception as exc:  # noqa: BLE001 — degraded to unknown, logged below
        # Report-only, like the read above: a rendering defect must degrade the
        # block, never fail the response — on the upsert and PATCH routes this
        # runs AFTER the write committed, so a 500 here would report a landed
        # write as failed. Broad on purpose; the log keeps the traceback.
        logger.warning(
            "plan_library.corpus_health_scan_roots_render_failed",
            error=type(exc).__name__,
            exc_info=True,
        )
        return scan_roots_read_failed(exc, rendering=True)


async def _row_currency(
    db: AsyncSession, row: WorkArtifact, *, org_id: UUID | None
) -> StatusCurrency:
    """One row's currency, for the routes that return a single artifact."""
    scan_roots = await _load_scan_roots(db, org_id=org_id)
    return _currency(row, status_currency_inputs(scan_roots))


async def _rerate_best_effort(
    db: AsyncSession, *, org_id: UUID | None, route: str
) -> tuple[crud.RerateOutcome | None, str | None]:
    """Run :func:`crud.rerate_stale_plan_difficulty`; never raise.

    Returns ``(outcome, None)``, or ``(None, reason)`` when the pass failed.
    The rating is derived data a read may fill in, not the read's subject, so
    a failure is logged and reported beside the answer rather than failing it.
    """
    try:
        return await crud.rerate_stale_plan_difficulty(db, org_id=org_id), None
    except SQLAlchemyError as exc:
        await db.rollback()
        logger.warning(
            "plan_library.difficulty_rerate_failed",
            route=route,
            error=str(exc),
            detail="serving the ratings stored before this read",
        )
        return None, f"{type(exc).__name__}: {_cap_reason(str(exc))}"
