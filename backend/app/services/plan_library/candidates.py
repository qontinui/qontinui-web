"""The candidate read: the union population and its coord signals."""

import time
from datetime import UTC, datetime
from uuid import UUID

import structlog
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.bounded_read import KeysetPosition, ScopeFingerprint
from app.crud import work_artifact as crud
from app.crud import work_artifact_followups as followups_crud
from app.schemas.plan_library import (
    CandidateCoordLink,
    CandidateDependency,
    CandidatePromptLink,
    CorpusHealth,
    PlanCandidate,
    PlanCandidateResponse,
    WorkUnitPopulationState,
)
from app.services.plan_difficulty import MODEL_SELECTOR_VOCABULARY
from app.services.plan_library import coord_probe
from app.services.plan_library.coord_probe import (
    _candidate_units,
    _coord_links,
    _CoordProbe,
    _unit_population,
)
from app.services.plan_library.corpus_health import (
    _load_corpus_health,
    _rerate_best_effort,
)
from app.services.plan_library.cursors import _walk_meta
from app.services.plan_library.presenters import _currency, _work_unit_candidate
from app.services.plan_library_followup_view import open_followup
from app.services.plan_model_routing import load_model_routing
from app.services.plan_scan_root_health import status_currency_inputs

logger = structlog.get_logger(__name__)


async def list_candidates(
    db: AsyncSession,
    probe: _CoordProbe | None,
    *,
    org_id: UUID | None,
    fingerprint: ScopeFingerprint,
    after: KeysetPosition | None,
    limit: int,
) -> PlanCandidateResponse:
    """One page of candidates; the route documents the contract.

    ``probe`` is ``None`` for a coord-free read (``include_coord=false``).
    """
    # The coord half of the POPULATION, read before the population query that
    # consumes it, on the walk this caller's requests share (``_unit_population``).
    # Every field a work-unit-only candidate needs arrives in it, so those rows
    # never round-trip to coord again. ``None`` degrades the union to the
    # artifact-only population — never to an empty one.
    units: list[crud.CandidateWorkUnit] | None = None
    units_truncated = False
    population_reason: str | None = "not fetched (include_coord=false)"
    population_read_at: float | None = None
    if probe is not None:
        read, age_s, _ = await _unit_population(
            probe.tenant_id, actor_kind=probe.actor_kind, include_custody=False
        )
        population_reason = read.reason
        if read.degraded_reason is not None:
            # A coord that could not serve the list is not asked per slug.
            # A 4xx does not degrade: that is coord answering, and the
            # population state reports it on its own flag.
            probe._trip(read.degraded_reason)
        if read.population is not None:
            units = _candidate_units(read.population)
            units_truncated = read.population.truncated
            population_read_at = time.monotonic() - age_s
    population_state: WorkUnitPopulationState = "included"
    if units is None:
        population_state = "unavailable"
    elif units_truncated:
        population_state = "truncated"
        population_reason = (
            "coord's work-unit list did not end within "
            f"{coord_probe._COORD_UNIT_MAX_PAGES} pages of "
            f"{coord_probe._COORD_UNIT_PAGE_LIMIT}; the work-unit half is a lower "
            "bound, so this page's bound is not exact"
        )

    # Rate any plan whose rating predates the running rubric, so the
    # ``difficulty`` a sweep routes on is current. Best-effort: a failure
    # leaves the stored ratings (possibly NULL = unrated) and never takes the
    # candidates down.
    await _rerate_best_effort(db, org_id=org_id, route="candidates")

    rows, total = await crud.list_plan_candidates(
        db, org_id=org_id, after=after, limit=limit, work_units=units
    )

    artifacts = [row.artifact for row in rows if row.artifact is not None]
    ids = [artifact.id for artifact in artifacts]
    depends = await crud.load_depends_on(db, ids)
    chains = await crud.load_prompt_chains(db, ids)

    links: dict[str, CandidateCoordLink] = {}
    coord_available = True
    if probe is not None:
        # Per-slug reads are for the ARTIFACT-backed rows only. A work-unit-only
        # row was produced BY the population read and already carries every
        # coord field this route renders for it, so asking coord about it again
        # would multiply the fan-out by exactly the factor the widened
        # population unlocks. The artifact-backed rows keep the two-hop read
        # unchanged: their citations are not in the list payload, and a modern
        # coord fuses presence and citations into one round-trip anyway
        # (``?with_citations=true`` / the agent door's unconditional inline),
        # so serving their presence half from the list would save nothing and
        # would cost the inline-citation short-circuit.
        slugs = sorted({a.work_unit_slug for a in artifacts if a.work_unit_slug})
        async with probe:
            links = await _coord_links(slugs, probe)
        coord_available = not probe.degraded

    # Additive (Phase 7): work that has no plan yet. An unwritten follow-up is
    # not an artifact, so it can NEVER appear in ``items`` — and before this it
    # was invisible to the one read whose whole job is "what should I pick up
    # next". The FIRST page of the follow-up walk, bounded by the same
    # ``limit`` and reported alongside the whole queue's count;
    # ``GET /plan-library/followups`` walks the rest.
    followup_rows, followup_total = await crud.list_open_followups(
        db, org_id=org_id, limit=limit
    )
    followup_anchors = await followups_crud.load_anchors(
        db, (edge.id for edge, _ in followup_rows)
    )
    routing = await load_model_routing(db, org_id)

    # Report-only on THIS route: before it carried the block, /candidates read
    # neither the capture census nor the scan-root table, so a failure in
    # either must not take the candidates down. A savepoint contains the failed
    # statement; the block is then null with the reason beside it — UNKNOWN,
    # never a healthy-looking default.
    corpus_health: CorpusHealth | None = None
    corpus_health_unavailable_reason: str | None = None
    try:
        async with db.begin_nested():
            corpus_health = await _load_corpus_health(db, org_id=org_id)
    except SQLAlchemyError as exc:
        logger.warning(
            "plan_library.candidates_corpus_health_read_failed",
            error=type(exc).__name__,
            exc_info=True,
        )
        corpus_health_unavailable_reason = (
            f"read_failed: the corpus health block could not be read "
            f"({type(exc).__name__}); the candidates are unaffected, and a null "
            "block is UNKNOWN, not healthy."
        )
    # Every artifact-backed row's ``status_currency`` is a lookup into this
    # block's rendered scan-root rows — read once, BEFORE the items, and a
    # nulled block maps to ``unknown`` on every row with its reason.
    currency_inputs = status_currency_inputs(
        corpus_health.scan_roots if corpus_health is not None else None,
        unavailable_reason=corpus_health_unavailable_reason,
    )

    now = datetime.now(UTC)
    items: list[PlanCandidate] = []
    for candidate in rows:
        row = candidate.artifact
        if row is None:
            # ``PlanCandidateRow`` sets exactly one side, so no artifact means
            # the work-unit arm produced this row — a plan coord knows about
            # and the library has never captured.
            if candidate.work_unit is not None:
                items.append(_work_unit_candidate(candidate.work_unit, now))
            continue

        anchor = row.authored_at or row.created_at
        if anchor.tzinfo is None:  # pragma: no cover — the column is timestamptz
            anchor = anchor.replace(tzinfo=UTC)

        if probe is None:
            coord_block = CandidateCoordLink(
                work_unit_slug=row.work_unit_slug,
                work_unit_state="unavailable" if row.work_unit_slug else "unlinked",
                linked_prs_state="unavailable" if row.work_unit_slug else "unlinked",
                unavailable_reason=(
                    "not fetched (include_coord=false)" if row.work_unit_slug else None
                ),
            )
        elif row.work_unit_slug:
            coord_block = links.get(
                row.work_unit_slug,
                CandidateCoordLink(
                    work_unit_slug=row.work_unit_slug,
                    work_unit_state="unavailable",
                    linked_prs_state="unavailable",
                    unavailable_reason="coord unavailable",
                ),
            )
        else:
            coord_block = CandidateCoordLink()

        items.append(
            PlanCandidate(
                id=row.id,
                kind=row.kind,
                kind_locked=row.kind_locked,
                slug=row.slug,
                title=row.title,
                status=row.status,
                repos=list(row.repos or []),
                intent_refs=list(row.intent_refs or []),
                source_repo=row.source_repo,
                source_path=row.source_path,
                work_unit_slug=row.work_unit_slug,
                authored_at=row.authored_at,
                created_at=row.created_at,
                last_touched=row.updated_at,
                age_days=round((now - anchor).total_seconds() / 86400.0, 3),
                unmet_depends_on=[
                    CandidateDependency(
                        id=dep.id,
                        kind=dep.kind,
                        slug=dep.slug,
                        title=dep.title,
                        status=dep.status,
                    )
                    for dep in depends.get(row.id, [])
                    if not crud.is_terminal_status(dep.status)
                ],
                prompt_chain=[
                    CandidatePromptLink(
                        id=producer.id,
                        kind=producer.kind,
                        slug=producer.slug,
                        title=producer.title,
                        relation=relation,
                        depth=depth,
                    )
                    for producer, relation, depth in chains.get(row.id, [])
                ],
                coord=coord_block,
                document_state="present",
                difficulty=row.difficulty,
                difficulty_conceptual=row.difficulty_conceptual,
                difficulty_implementation=row.difficulty_implementation,
                difficulty_source=row.difficulty_source,
                content_sha256=row.content_sha256,
                status_currency=_currency(row, currency_inputs),
            )
        )

    meta = _walk_meta(
        shown=len(items),
        limit=limit,
        total=total,
        last=crud.candidate_position(rows[-1]) if rows else None,
        fingerprint=fingerprint,
        lower_bound=units_truncated,
    )
    return PlanCandidateResponse(
        **meta.model_dump(),
        items=items,
        coord_available=coord_available,
        work_unit_population_state=population_state,
        # ``None`` whenever the arm ran in full — a reason is paired with a
        # failure or a truncated walk, never with a whole result.
        work_unit_population_reason=population_reason,
        work_unit_population_age_s=(
            None
            if population_read_at is None
            else round(time.monotonic() - population_read_at, 1)
        ),
        open_followups=[
            open_followup(edge, origin, followup_anchors[edge.id], now)
            for edge, origin in followup_rows
        ],
        open_followup_total=followup_total,
        corpus_health=corpus_health,
        corpus_health_unavailable_reason=corpus_health_unavailable_reason,
        # Byte-identical on all three routes — one resolver, per organization.
        model_tiers=routing.tiers,
        model_selectors=dict(routing.selectors),
        model_selector_vocabulary=MODEL_SELECTOR_VOCABULARY,
    )
