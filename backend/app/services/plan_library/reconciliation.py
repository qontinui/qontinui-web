"""Three-way plan reconciliation: the classifier and its orchestration.

``reconcile`` returns the response model or raises
:class:`ReconciliationContractViolated`; the route owns the HTTP mapping.
"""

import asyncio
import time
from collections.abc import Callable, Iterable, Mapping
from uuid import UUID

import structlog
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ActorKind
from app.core.bounded_read import KeysetPosition, ScopeFingerprint
from app.core.stage_timer import StageTimer
from app.crud import work_artifact as crud
from app.schemas.plan_library import (
    DocumentState,
    ReconciliationAxisA,
    ReconciliationAxisB,
    ReconciliationAxisC,
    ReconciliationFacets,
    ReconciliationResponse,
    ReconciliationRow,
    ReconciliationVerdict,
    WorkUnitPopulationState,
)
from app.services import plan_status
from app.services.plan_library import coord_probe
from app.services.plan_library.coord_probe import (
    _coord_unit_page_step,
    _CoordProbe,
    _PopulationRead,
    _unit_population,
)
from app.services.plan_library.cursors import _walk_meta
from app.services.plan_library.types import _ReconcileDelivery, _ReconcileUnitExtras

logger = structlog.get_logger(__name__)

# ═════════ three-way status reconciliation (Phase 4) ═════════
#
# Plan ``2026-09-03-plan-status-three-way-reconciler-surface``. The operator
# half of a surface whose primary is a git-side CLI in qontinui-dev-notes: the
# operator "directs the fleet but does not read its code", so a capability only
# reachable from a shell is not reachable by the one audience whose acceptance
# the plan's exit criterion names (D1).
#
# Both surfaces share ONE classifier and ONE set of test vectors, vendored and
# digest-pinned (``app/services/plan_status``, D7). They differ in exactly one
# place — where axis B came from — and each DECLARES it.

#: The document-absence class of the vendored cascade.
#:
#: Named as a constant because this route rewrites its REASON (never its
#: class): the cascade's own sentence says "on the plans repo's origin/main",
#: which is true of the qontinui-dev-notes reconciler and false here. The class
#: is the shared contract and must not drift; the prose is this surface's, and
#: emitting another surface's provenance would be the exact confusion this
#: route exists to remove. ``tests/test_plan_library_reconciliation.py`` pins
#: the name against ``CLASS_ORDER``.
_DOC_ABSENT_CLASS = "UNKNOWN_NO_BODY_ON_MAIN"

#: Why axis C is unread on a row this request did not return.
#:
#: Settled in Phase 0.1 of the plan, NOT here: coord's delivery door is
#: per-unit (0.145 s median / 0.192 s p95 over 1421 units ≈ 4.5 min end to
#: end), and no HTTP request can make that many sequential calls. So axis C is
#: computed for the page — and every off-page row is classified
#: ``UNKNOWN_AXIS_UNREADABLE`` and COUNTED, rather than silently dropped out of
#: the denominator.
_AXIS_C_OFF_PAGE = (
    "axis C (coord's derived delivery verdict) is computed only for the page "
    "being returned — coord's delivery door is per-unit, so a corpus-wide read "
    "cannot be made inside one request. Page to this row to have it derived."
)

#: The adapter's byte-exact status-block test, verbatim.
#:
#: ``qontinui-runner`` ``plan_workunit_adapter/parser.rs`` trims each line's
#: leading whitespace and requires ``"> "`` then ``"**Status:"``, first match
#: wins, and SILENTLY defaults to ``draft`` when no line matches. That silent
#: default is a disagreement class of its own
#: (``DOC_STAMP_UNREADABLE_BY_ADAPTER``), which is why this reads the body
#: rather than trusting the stored status word.
_ADAPTER_STATUS_PREFIX = "> **Status:"


def _adapter_reads_status_block(body: str) -> bool:
    """Would the runner adapter find a status block in this body?

    The byte-exact test, applied line by line —
    ``line.lstrip().startswith("> **Status:")`` — matching
    ``check-plan-status-contract.py``'s ``ADAPTER_READS`` in qontinui-dev-notes
    rather than the linter's materially looser regex. The GAP between the two
    grammars is a finding, not a discrepancy to reconcile away: a human reads
    one status off the body and the adapter reads another.
    """
    return any(
        line.lstrip().startswith(_ADAPTER_STATUS_PREFIX) for line in body.splitlines()
    )


def _document_classification(status: str | None) -> str:
    """``ok`` / ``off_vocabulary`` / ``no_status_block`` for a stored status.

    The three values ``lint-plan-status.py --vocab=adapter --json`` emits,
    derived here from the artifact store's parsed word because that is what
    this side holds — the linter is a git-side tool and there is no checkout to
    run it against.

    The vocabulary is the Rust adapter's NINE phrases, not the linter's eleven
    spellings, exactly as the classifier's own docstring requires: the linter
    adds ``in_progress`` / ``not_started`` because they are the adapter's
    OUTPUT forms, and a stamp the linter calls ``ok`` on an underscore form is
    one the Rust tokenizer does not match. Collapsing the two here would erase
    the disagreement class ``DOC_STAMP_UNREADABLE_BY_ADAPTER`` exists to
    surface.

    An empty status reads ``no_status_block``: the scanner stores the word it
    parsed, so nothing parsed means nothing was there.
    """
    if status is None or not status.strip():
        return "no_status_block"
    return "ok" if plan_status.adapter_tokenizes(status) else "off_vocabulary"


def _reconcile_verdict(classification: str) -> ReconciliationVerdict:
    """Which of the three groups a class falls into.

    ``unknown`` is read off the vendored :data:`UNKNOWN_CLASSES`, never
    computed as "whatever is left" — D3: UNKNOWN is a first-class verdict, and
    a residual bucket is how "we could not tell" gets rendered as "the record
    is wrong".
    """
    if classification in plan_status.UNKNOWN_CLASSES:
        return "unknown"
    if classification in plan_status.AGREE_CLASSES:
        return "agree"
    return "disagree"


def _reconcile_row(
    *,
    stem: str,
    artifact: crud.ReconcileArtifact | None,
    variant_count: int,
    unit: crud.CandidateWorkUnit | None,
    unit_extras: _ReconcileUnitExtras | None,
    custody_resolved: bool | None,
    units_readable: bool,
    population_reason: str | None,
    delivery: _ReconcileDelivery | None,
    body: str | None,
    on_page: bool,
) -> ReconciliationRow:
    """Read all three axes for one stem and run the vendored cascade.

    The axis values are assembled with the classifier's OWN builders
    (:func:`plan_status.axis_a` and friends), which validate their keys
    strictly — a typo is a loud error rather than a silently missing signal
    that would default to "readable".

    **The document axis can never reach agreement when it is incomplete.**
    A stem with no artifact is ``present=False`` on axis B, and arm 2 of the
    cascade sits above every AGREE arm, so the row classifies UNKNOWN
    mechanically rather than by a rule this function has to remember. The route
    additionally REFUSES a body in which any such row carried a non-``unknown``
    verdict (:func:`_reconciliation_contract_violations`) — belt and braces,
    because a comparator whose document axis reads an empty store manufactures
    fleet-wide FALSE AGREEMENT, which is the defect this whole surface exists
    to close.
    """
    if artifact is not None:
        document_state: DocumentState = "present"
    elif unit is not None and unit.source_path:
        # coord recorded a ``source_path``: a plan FILE exists and only the
        # body sync is missing (``QONTINUI_PLAN_LIBRARY_SYNC`` / the tenant
        # ``plan_capture`` dial — either missing is a near-silent no-op).
        document_state = "unsynced"
    else:
        document_state = "absent"
    document_complete = document_state == "present"

    # ── axis A — coord's STORED status column ──
    if units_readable:
        axis_a_value = plan_status.axis_a(
            readable=True,
            present=unit is not None,
            status=unit.status if unit is not None else None,
        )
        extras = unit_extras or _ReconcileUnitExtras()
        axis_a_model = ReconciliationAxisA(
            readable=True,
            present=unit is not None,
            status=unit.status if unit is not None else None,
            # coord's own class, forwarded — never re-derived here.
            status_class=extras.status_class if unit is not None else None,
            vet_state=extras.vet_state if unit is not None else None,
            vet_checked_at=extras.vet_checked_at if unit is not None else None,
            live_sessions=extras.live_sessions if unit is not None else None,
            custody_resolved=custody_resolved,
        )
    else:
        reason = population_reason or "coord's work-unit list could not be read"
        axis_a_value = plan_status.axis_a(
            readable=False, present=False, unreadable_reason=reason
        )
        axis_a_model = ReconciliationAxisA(
            readable=False, present=False, unreadable_reason=reason
        )

    # ── axis B — the DOCUMENT, from the artifact store ──
    if artifact is not None:
        classification = _document_classification(artifact.status)
        # ``None`` where this request did not load the body — UNKNOWN, and
        # neutral in the cascade, which only acts on an explicit ``False``.
        adapter_readable = None if body is None else _adapter_reads_status_block(body)
        axis_b_value = plan_status.axis_b(
            readable=True,
            present=True,
            status=artifact.status,
            classification=classification,
            adapter_readable=adapter_readable,
        )
        axis_b_model = ReconciliationAxisB(
            readable=True,
            present=True,
            status=artifact.status,
            classification=classification,
            adapter_readable=adapter_readable,
            document_state=document_state,
            complete=document_complete,
            variant_count=variant_count,
        )
    else:
        axis_b_value = plan_status.axis_b(readable=True, present=False)
        axis_b_model = ReconciliationAxisB(
            readable=True,
            present=False,
            document_state=document_state,
            complete=document_complete,
            unreadable_reason=None,
            variant_count=0,
        )

    # ── axis C — coord's DERIVED delivery verdict, forwarded ──
    if not on_page:
        axis_c_value = plan_status.axis_c(
            readable=False, present=False, unreadable_reason=_AXIS_C_OFF_PAGE
        )
        axis_c_model = ReconciliationAxisC(
            readable=False, present=False, unreadable_reason=_AXIS_C_OFF_PAGE
        )
    elif not units_readable:
        reason = population_reason or "coord could not be read"
        axis_c_value = plan_status.axis_c(
            readable=False, present=False, unreadable_reason=reason
        )
        axis_c_model = ReconciliationAxisC(
            readable=False, present=False, unreadable_reason=reason
        )
    elif unit is None:
        # No work unit, so there is nothing for coord to derive a verdict
        # from. An OBSERVATION of absence, not a failed read — and the cascade
        # has already classified the row ``UNKNOWN_NO_UNIT`` by this point.
        axis_c_value = plan_status.axis_c(readable=True, present=False)
        axis_c_model = ReconciliationAxisC(readable=True, present=False, computed=False)
    elif delivery is None or not delivery.readable:
        reason = (
            delivery.unreadable_reason
            if delivery is not None and delivery.unreadable_reason
            else "coord unavailable"
        )
        axis_c_value = plan_status.axis_c(
            readable=False, present=False, unreadable_reason=reason
        )
        axis_c_model = ReconciliationAxisC(
            readable=False,
            present=False,
            unreadable_reason=reason,
            computed=delivery is not None,
        )
    elif not delivery.unit_present:
        axis_c_value = plan_status.axis_c(readable=True, present=False)
        axis_c_model = ReconciliationAxisC(readable=True, present=False, computed=True)
    else:
        axis_c_value = plan_status.axis_c(
            readable=True,
            present=True,
            shipped=delivery.shipped,
            evidence_complete=delivery.evidence_complete,
            # VERBATIM. Never collapsed to a count or a boolean: two of coord's
            # three modelled gaps are visible nowhere else.
            evidence_gaps=delivery.evidence_gaps,
            citation_count=delivery.citation_count,
        )
        axis_c_model = ReconciliationAxisC(
            readable=True,
            present=True,
            shipped=delivery.shipped,
            evidence_complete=delivery.evidence_complete,
            evidence_gaps=list(delivery.evidence_gaps),
            citation_count=delivery.citation_count,
            computed=True,
        )

    classification_name, reason_text = plan_status.classify(
        axis_a_value, axis_b_value, axis_c_value
    )
    if classification_name == _DOC_ABSENT_CLASS:
        # Same CLASS, this surface's PROVENANCE. See ``_DOC_ABSENT_CLASS``.
        reason_text = (
            "the artifact store holds no plan body for this stem "
            f"(document_state: {document_state}), so the document axis has no "
            "value to compare. That is UNKNOWN, never agreement: the body sync "
            "is opt-in and off by default, so an empty store is "
            "indistinguishable from a corpus with nothing in it"
        )

    return ReconciliationRow(
        slug=stem,
        title=(
            artifact.title
            if artifact is not None
            else (unit.title if unit is not None else None)
        ),
        artifact_id=artifact.id if artifact is not None else None,
        source_repo=(
            artifact.source_repo
            if artifact is not None
            else (unit.repos[0] if unit is not None and unit.repos else None)
        ),
        source_path=(
            artifact.source_path
            if artifact is not None
            else (unit.source_path if unit is not None else None)
        ),
        document_state=document_state,
        document_axis_complete=document_complete,
        axis_a=axis_a_model,
        axis_b=axis_b_model,
        axis_c=axis_c_model,
        classification=classification_name,
        verdict=_reconcile_verdict(classification_name),
        reason=reason_text,
    )


def _reconciliation_contract_violations(
    rows: list[ReconciliationRow], facets: ReconciliationFacets, total: int
) -> list[str]:
    """The D3 contract, checked on the body about to be returned.

    Modelled on coord's ``overview_contract_check`` (``mcp/tools.rs``), which
    REFUSES a facet-less body rather than reporting it as a success. The same
    reasoning applies here: a facet block that silently stopped being
    exhaustive, or a denominator that no longer matches its facets, is a
    surface reporting a number it did not measure — the defect class this whole
    plan is about.

    Five invariants, and the last is the plan's central claim on this side:

    1. ``by_class`` names EVERY member of the cascade, including the zeros.
    2. ``by_verdict`` names all three groups, including the zeros.
    3. Both sum to ``denominator``.
    4. ``denominator`` is the population, not the page.
    5. **No row whose document axis is incomplete carries a non-UNKNOWN
       verdict.** The cascade already guarantees it structurally (arm 2 sits
       above every AGREE arm); this is the assertion that the guarantee held.

    ``corpus_complete`` and its reasons are checked for mutual consistency
    too — a ``True`` beside a named blind spot, or a ``False`` beside none, is
    a flag that has stopped meaning anything.
    """
    violations: list[str] = []
    expected_classes = set(plan_status.CLASS_ORDER)
    if set(facets.by_class) != expected_classes:
        missing = sorted(expected_classes - set(facets.by_class))
        unknown = sorted(set(facets.by_class) - expected_classes)
        violations.append(
            f"by_class is not exhaustive (missing: {missing or 'none'}; "
            f"unrecognised: {unknown or 'none'})"
        )
    if set(facets.by_verdict) != {"agree", "disagree", "unknown"}:
        violations.append("by_verdict does not carry all three verdict groups")
    if sum(facets.by_class.values()) != facets.denominator:
        violations.append(
            f"sum(by_class)={sum(facets.by_class.values())} != "
            f"denominator={facets.denominator}"
        )
    if sum(facets.by_verdict.values()) != facets.denominator:
        violations.append(
            f"sum(by_verdict)={sum(facets.by_verdict.values())} != "
            f"denominator={facets.denominator}"
        )
    if facets.denominator != total:
        violations.append(
            f"denominator={facets.denominator} is not the population total={total}"
        )
    if facets.corpus_complete and facets.corpus_incomplete_reasons:
        violations.append("corpus_complete is true beside named blind spots")
    if not facets.corpus_complete and not facets.corpus_incomplete_reasons:
        violations.append("corpus_complete is false but no blind spot was named")
    bad = [
        row.slug
        for row in rows
        if not row.document_axis_complete and row.verdict != "unknown"
    ]
    if bad:
        violations.append(
            "rows with an incomplete document axis reported a verdict other "
            f"than UNKNOWN: {sorted(bad)[:5]}"
        )
    return violations


def _tally_off_page(
    stems: Iterable[str],
    *,
    chosen: Mapping[str, crud.ReconcileArtifact],
    unit_by_stem: Mapping[str, crud.CandidateWorkUnit],
    build: Callable[[str], ReconciliationRow],
) -> list[tuple[ReconciliationRow, int]]:
    """``(representative row, how many stems it stands for)`` for off-page stems.

    Off the page a row has no body and no axis C, so the document's status and
    the unit's status are all that can differ between two stems. (With axis C
    unread the cascade answers UNKNOWN today whatever they are; keying on them
    keeps the tally exact if that changes.) One row per distinct pair, built by
    the page's own ``build``, answers for every stem with that pair. That keeps the facets
    whole-population without building (and discarding) a full row per stem.
    """
    counts: dict[object, int] = {}
    representatives: dict[object, str] = {}
    for stem in stems:
        artifact = chosen.get(stem)
        unit = unit_by_stem.get(stem)
        shape = (
            None if artifact is None else (artifact.status,),
            None if unit is None else (unit.status,),
        )
        counts[shape] = counts.get(shape, 0) + 1
        representatives.setdefault(shape, stem)
    return [(build(stem), counts[shape]) for shape, stem in representatives.items()]


class ReconciliationContractViolated(Exception):
    """The facet block stopped meaning what it says; nothing may be served."""

    def __init__(self, violations: list[str]) -> None:
        super().__init__("; ".join(violations))
        self.violations = violations


async def reconcile(
    db: AsyncSession,
    *,
    tenant_id: UUID | None,
    actor_kind: ActorKind,
    org_id: UUID | None,
    fingerprint: ScopeFingerprint,
    after: KeysetPosition | None,
    limit: int,
    include_coord: bool,
    include_custody: bool,
    q: str | None,
    timer: StageTimer,
) -> ReconciliationResponse:
    """One page of the three-way reconciliation; the route documents the contract.

    The caller must already have captured the request's bearer: the coord walk
    runs in a task of its own, and a ContextVar set there is invisible here.
    """
    # ── coord's work-unit list (axis A's population), whole ──
    #
    # Started before the document read and awaited after it: neither needs the
    # other.
    population_task: asyncio.Task[tuple[_PopulationRead, float, bool]] | None = None
    if include_coord:

        async def _timed_population() -> tuple[_PopulationRead, float, bool]:
            with timer.stage("coord_walk"):
                read, age_s, walked = await _unit_population(
                    tenant_id,
                    actor_kind=actor_kind,
                    include_custody=include_custody,
                )
            # As an instant, not an age: the document read may still be running,
            # and the answer's age has to count that wait.
            return read, time.monotonic() - age_s, walked

        population_task = asyncio.create_task(_timed_population())

    # ── the document layer (axis B), whole ──
    try:
        with timer.stage("artifact_read"):
            (
                artifacts,
                artifacts_truncated,
            ) = await crud.list_plan_artifacts_for_reconciliation(db, org_id=org_id)
            # Give the pooled connection back before the wait on coord below:
            # the walk may take the whole of its budget, and nothing here has
            # written. The later reads open a transaction of their own.
            await db.commit()
    except BaseException:
        if population_task is not None:
            population_task.cancel()
        raise

    units: list[crud.CandidateWorkUnit] | None = None
    unit_extras: dict[str, _ReconcileUnitExtras] = {}
    custody_resolved: bool | None = None
    units_truncated = False
    population_reason: str | None = "not fetched (include_coord=false)"
    population_degraded: str | None = None
    population_read_at: float | None = None
    walk_page_ms: tuple[float, ...] = ()
    if population_task is not None:
        read, read_at, walked = await population_task
        population_reason = read.reason
        population_degraded = read.degraded_reason
        if read.population is not None:
            units = read.population.units
            unit_extras = read.population.extras
            custody_resolved = read.population.custody_resolved
            units_truncated = read.population.truncated
            population_read_at = read_at
            if walked:
                walk_page_ms = read.population.page_ms
    population_state: WorkUnitPopulationState = (
        "unavailable"
        if units is None
        else "truncated"
        if units_truncated
        else "included"
    )

    # ── the join, on the STEM ──
    #
    # The scanner writes a plan's own stem into ``work_unit_slug`` for every
    # row it captures (``body_push.rs``), so that column is the join key when
    # it is set and the artifact's own slug is the fallback. Both are the same
    # value for a scanned row; the fallback is what lets a hand-POSTed artifact
    # still join.
    build_began = time.perf_counter()
    by_stem: dict[str, list[crud.ReconcileArtifact]] = {}
    for artifact in artifacts:
        by_stem.setdefault(artifact.work_unit_slug or artifact.slug, []).append(
            artifact
        )
    unit_by_stem = {unit.slug: unit for unit in (units or ())}

    positions = {
        stem: crud.stem_position(stem) for stem in set(by_stem) | set(unit_by_stem)
    }
    stems = sorted(positions, key=lambda stem: (positions[stem].at, positions[stem].id))
    timer.record("row_build", (time.perf_counter() - build_began) * 1000)
    if q:
        # The list route's own ``q``, applied to the STEM population before
        # paging (see the docstring): slug arm in memory, full-text arm in SQL.
        with timer.stage("q_match"):
            matching_ids = await crud.plan_artifact_ids_matching_q(
                db, org_id=org_id, q=q
            )
        stems = [
            stem
            for stem in stems
            if crud.stem_matches_q(q, stem)
            or any(artifact.id in matching_ids for artifact in by_stem.get(stem, ()))
        ]
    total = len(stems)
    remaining = (
        stems
        if after is None
        else [
            stem
            for stem in stems
            if (positions[stem].at, positions[stem].id) > (after.at, after.id)
        ]
    )
    page = remaining[:limit]

    # Newest wins where a stem has divergent copies, ties broken on id so the
    # pick is deterministic. The count rides on the row (``variant_count``) so
    # the collapse is visible rather than silent; ``GET /plan-library/divergent``
    # is the surface that adjudicates it.
    chosen: dict[str, crud.ReconcileArtifact] = {
        stem: max(copies, key=lambda row: (row.updated_at, row.id))
        for stem, copies in by_stem.items()
    }

    # Bodies for the PAGE only — ``body`` is the one unbounded column on the
    # table, and the byte-exact adapter test is the only thing that needs it.
    with timer.stage("page_bodies"):
        bodies = await crud.load_artifact_bodies(
            db, [chosen[stem].id for stem in page if stem in chosen]
        )

    # ── axis C, for the page ──
    deliveries: dict[str, _ReconcileDelivery] = {}
    coord_available = population_degraded is None
    # Only rows that HAVE a work unit, and only on the page. A stem coord does
    # not know about has nothing to derive a verdict from, so asking would spend
    # a round-trip to be told what the population read already said. A coord
    # that could not serve the population is not asked per row either.
    wanted = [stem for stem in page if stem in unit_by_stem]
    if wanted and population_degraded is None:
        # The probe's own fail-fast circuit means a coord outage costs ONE
        # timeout for the whole page rather than one per row.
        with timer.stage("axis_c"):
            async with _CoordProbe(tenant_id, actor_kind=actor_kind) as probe:
                results = await asyncio.gather(
                    *(probe.delivery_for(stem) for stem in wanted)
                )
        deliveries = dict(zip(wanted, results, strict=True))
        coord_available = not probe.degraded

    def _row(stem: str, *, on_page: bool) -> ReconciliationRow:
        artifact = chosen.get(stem)
        return _reconcile_row(
            stem=stem,
            artifact=artifact,
            variant_count=len(by_stem.get(stem, ())),
            unit=unit_by_stem.get(stem),
            unit_extras=unit_extras.get(stem),
            custody_resolved=custody_resolved,
            units_readable=units is not None,
            population_reason=population_reason,
            delivery=deliveries.get(stem),
            body=(
                bodies.get(artifact.id) if on_page and artifact is not None else None
            ),
            on_page=on_page,
        )

    # ── the D3 facet block, over the WHOLE population ──
    with timer.stage("row_build"):
        items = [_row(stem, on_page=True) for stem in page]
        page_set = set(page)
        off_page = _tally_off_page(
            (stem for stem in stems if stem not in page_set),
            chosen=chosen,
            unit_by_stem=unit_by_stem,
            build=lambda stem: _row(stem, on_page=False),
        )
        by_class = dict.fromkeys(plan_status.CLASS_ORDER, 0)
        by_verdict: dict[str, int] = {"agree": 0, "disagree": 0, "unknown": 0}
        document_present = 0
        for row, count in (*((item, 1) for item in items), *off_page):
            by_class[row.classification] += count
            by_verdict[row.verdict] += count
            if row.document_axis_complete:
                document_present += count

    response_began = time.perf_counter()
    document_missing = total - document_present
    axis_c_computed = sum(1 for row in items if row.axis_c.computed)

    incomplete: list[str] = []
    if artifacts_truncated:
        incomplete.append(
            f"the document-layer read stopped at its "
            f"{crud.RECONCILE_MAX_ARTIFACTS}-artifact cap, so the population "
            "is short by an unknown amount"
        )
    if units_truncated:
        incomplete.append(
            "coord's work-unit list did not end within "
            f"{coord_probe._COORD_UNIT_MAX_PAGES} pages of "
            f"{coord_probe._COORD_UNIT_PAGE_LIMIT}, so the population is short by "
            "an unknown amount"
        )
    if units is None:
        incomplete.append(
            "coord's work-unit list could not be read, so axis A is UNKNOWN "
            f"for every row ({population_reason})"
        )
    if axis_c_computed < total:
        incomplete.append(
            f"axis C was derived for {axis_c_computed} of {total} rows — the "
            "page — and the rest classify UNKNOWN_AXIS_UNREADABLE"
        )
    if document_missing:
        incomplete.append(
            f"the artifact store holds no plan body for {document_missing} of "
            f"{total} stems, so those rows could not be compared on the "
            "document axis (the body sync is opt-in and off by default)"
        )
    if not coord_available:
        incomplete.append("at least one coord read degraded on this page")

    facets = ReconciliationFacets(
        denominator=total,
        by_class=by_class,
        by_verdict=by_verdict,
        corpus_complete=not incomplete,
        corpus_incomplete_reasons=incomplete,
    )

    # One row per tallied shape stands for every stem counted under it, so this
    # still checks the whole population.
    violations = _reconciliation_contract_violations(
        [*items, *(row for row, _ in off_page)], facets, total
    )
    if violations:  # pragma: no cover — asserted directly in the test suite
        # REFUSE rather than report a facet block that stopped meaning what it
        # says. coord's ``overview_contract_check`` does the same, for the same
        # reason: a surface that quietly returns an unmeasured number is worse
        # than one that fails loudly.
        logger.error(
            "plan_library.reconciliation_contract_violated", violations=violations
        )
        raise ReconciliationContractViolated(violations)

    meta = _walk_meta(
        shown=len(items),
        limit=limit,
        total=len(remaining),
        last=positions[page[-1]] if page else None,
        fingerprint=fingerprint,
        lower_bound=artifacts_truncated or units_truncated,
    )
    result = ReconciliationResponse(
        **meta.model_dump(),
        items=items,
        q=q,
        document_axis_complete=document_missing == 0,
        document_present_count=document_present,
        document_missing_count=document_missing,
        coord_available=coord_available,
        work_unit_population_state=population_state,
        # ``None`` whenever the arm ran — the reader pairs a reason with a
        # failure and never with a result.
        work_unit_population_reason=population_reason,
        work_unit_population_age_s=(
            None
            if population_read_at is None
            else round(time.monotonic() - population_read_at, 1)
        ),
        axis_c_computed_count=axis_c_computed,
        facets=facets,
    )
    timer.record("response_build", (time.perf_counter() - response_began) * 1000)
    logger.info(
        "plan_library.reconciliation_timing",
        **timer.as_log_fields(),
        actor_kind=actor_kind,
        include_coord=include_coord,
        include_custody=include_custody,
        has_q=bool(q),
        limit=limit,
        stem_count=total,
        # Beside their caps, so an approaching truncation is visible first.
        artifact_count=len(artifacts),
        artifact_cap=crud.RECONCILE_MAX_ARTIFACTS,
        unit_count=len(units) if units is not None else None,
        unit_cap=coord_probe._COORD_UNIT_MAX_PAGES * _coord_unit_page_step(),
        coord_walk_pages=len(walk_page_ms),
        coord_walk_page_ms=[round(ms, 1) for ms in walk_page_ms],
        population_age_s=result.work_unit_population_age_s,
        axis_c_reads=len(deliveries),
    )
    return result
