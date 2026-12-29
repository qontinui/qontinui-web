#!/usr/bin/env python3
"""Move ``plan_library.py``'s service logic into ``app/services/plan_library/``.

Usage (from anywhere)::

    python backend/restructure/plan_library_split.py

``Coord-Restructure: plan_library_split`` -- Phases 1-3 of plan
``2026-10-04-web-plan-library-and-memory-endpoints-hold-their-service-logic``.
The ``prepare`` edits cut the reconciliation and candidates routes at the line
between request handling (principal, cursor, tenant, status codes, headers) and
the read itself; everything else is a move (engine and refusals:
``module_split``). A second run is a no-op. Test targets and the fleet-noun
baseline are edited by hand in the same PR.
"""

from __future__ import annotations

import sys
from pathlib import Path

if __package__ in (None, ""):  # run as a script
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from restructure.module_split import SplitSpec, Target, run

PACKAGE = "app.services.plan_library"

RECONCILE = (
    (
        """    after = fingerprint.decode_param(cursor, surface="GET /plan-library/reconciliation")

""",
        '''    after = fingerprint.decode_param(cursor, surface="GET /plan-library/reconciliation")
    # Resolved here, in the request's own task: this is what captures the
    # caller's bearer, which every coord read below forwards.
    tenant_id: UUID | None = None
    if include_coord:
        with timer.stage("tenant"):
            tenant_id = await _soft_tenant_id(request, actor_kind=principal.kind)
    try:
        result = await reconcile(
            db,
            tenant_id=tenant_id,
            actor_kind=principal.kind,
            org_id=org_id,
            fingerprint=fingerprint,
            after=after,
            limit=limit,
            include_coord=include_coord,
            include_custody=include_custody,
            q=q,
            timer=timer,
        )
    except ReconciliationContractViolated as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={
                "error": "reconciliation_contract_violated",
                "violations": exc.violations,
            },
        ) from exc
    response.headers["Server-Timing"] = timer.server_timing()
    return result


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
''',
    ),
    (
        """    # other. The tenant is resolved HERE, not in the task, because that is what
    # captures the caller's bearer, and a ContextVar set inside a task is
    # invisible to the axis-C reads below.
    tenant_id: UUID | None = None
""",
        """    # other.
""",
    ),
    (
        """        with timer.stage("tenant"):
            tenant_id = await _soft_tenant_id(request, actor_kind=principal.kind)

        async def _timed_population()""",
        """
        async def _timed_population()""",
    ),
    (
        """                    actor_kind=principal.kind,
                    include_custody=include_custody,
""",
        """                    actor_kind=actor_kind,
                    include_custody=include_custody,
""",
    ),
    (
        "            async with _CoordProbe(tenant_id, actor_kind=principal.kind) as probe:",
        "            async with _CoordProbe(tenant_id, actor_kind=actor_kind) as probe:",
    ),
    (
        """        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={
                "error": "reconciliation_contract_violated",
                "violations": violations,
            },
        )
""",
        """        raise ReconciliationContractViolated(violations)
""",
    ),
    (
        """    response.headers["Server-Timing"] = timer.server_timing()
    logger.info(
""",
        """    logger.info(
""",
    ),
    (
        """        actor_kind=principal.kind,
        include_coord=include_coord,
        include_custody""",
        """        actor_kind=actor_kind,
        include_coord=include_coord,
        include_custody""",
    ),
    # Tests patch the page limits on ``coord_probe``: read them there.
    (
        """            f"coord's work-unit list did not end within {_COORD_UNIT_MAX_PAGES} "
            f"pages of {_COORD_UNIT_PAGE_LIMIT}, so the population is short by "
""",
        """            "coord's work-unit list did not end within "
            f"{coord_probe._COORD_UNIT_MAX_PAGES} pages of "
            f"{coord_probe._COORD_UNIT_PAGE_LIMIT}, so the population is short by "
""",
    ),
    (
        "        unit_cap=_COORD_UNIT_MAX_PAGES * _coord_unit_page_step(),\n",
        "        unit_cap=coord_probe._COORD_UNIT_MAX_PAGES * _coord_unit_page_step(),\n",
    ),
)

CANDIDATES = (
    (
        """    after = fingerprint.decode_param(cursor, surface="GET /plan-library/candidates")

    # The coord half of the POPULATION, read once, before the population query
    # that consumes it. ``None`` degrades the union to the artifact-only
    # population — never to an empty one.
    probe: _CoordProbe | None = None
""",
        '''    after = fingerprint.decode_param(cursor, surface="GET /plan-library/candidates")
    probe: _CoordProbe | None = None
    if include_coord:
        tenant_id = await _soft_tenant_id(request, actor_kind=principal.kind)
        probe = _CoordProbe(tenant_id, actor_kind=principal.kind)
    return await list_candidates(
        db, probe, org_id=org_id, fingerprint=fingerprint, after=after, limit=limit
    )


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
    # The coord half of the POPULATION, read once, before the population query
    # that consumes it. ``None`` degrades the union to the artifact-only
    # population — never to an empty one.
''',
    ),
    (
        """    if include_coord:
        tenant_id = await _soft_tenant_id(request, actor_kind=principal.kind)
        probe = _CoordProbe(tenant_id, actor_kind=principal.kind)
        async with probe:
            units,""",
        """    if probe is not None:
        async with probe:
            units,""",
    ),
    (
        """            f"coord's work-unit list did not end within {_COORD_UNIT_MAX_PAGES} "
            f"pages of {_COORD_UNIT_PAGE_LIMIT}; the work-unit half is a lower "
""",
        """            "coord's work-unit list did not end within "
            f"{coord_probe._COORD_UNIT_MAX_PAGES} pages of "
            f"{coord_probe._COORD_UNIT_PAGE_LIMIT}; the work-unit half is a lower "
""",
    ),
    (
        """        if not include_coord:
            coord_block = CandidateCoordLink(
""",
        """        if probe is None:
            coord_block = CandidateCoordLink(
""",
    ),
)

SPEC = SplitSpec(
    source="app.api.v1.endpoints.plan_library",
    prepare=(*RECONCILE, *CANDIDATES),
    extra_imports={
        "coord_probe": "from app.services.plan_library import coord_probe",
    },
    targets=(
        Target(
            module=f"{PACKAGE}.types",
            docstring="Value types more than one ``plan_library`` module uses. Imports no sibling.",
            names=(
                "_ReconcileUnitExtras",
                "_ReconcileUnits",
                "_ReconcileDelivery",
            ),
        ),
        Target(
            module=f"{PACKAGE}.export",
            docstring="Export filenames, provenance headers and archive names.",
            names=(
                "_EXPORT_MAX_ARTIFACTS",
                "_EXPORT_SAFE_CHARS",
                "_export_filename",
                "ARTIFACT_EXPORT_HEADERS",
                "CORPUS_EXPORT_HEADERS",
                "_EXPORT_ENUMERATE_VIA",
                "_artifact_export_provenance",
                "_corpus_export_meta",
                "_corpus_export_provenance",
                "_export_archive_name",
            ),
        ),
        Target(
            module=f"{PACKAGE}.presenters",
            docstring="Rows to response models for the list, detail and candidate reads.",
            names=(
                "_actor",
                "_CurrencyInputs",
                "_currency",
                "_summary",
                "_work_unit_candidate",
                "_detail",
            ),
        ),
        Target(
            module=f"{PACKAGE}.coord_answers",
            docstring="""\
What a coord response means: an answer, or a transport failure.

The classifier every coord read of this package shares, plus the mappers from
coord's payloads to the response models. No I/O.
""",
            names=(
                "_coord_pr",
                "_merged_is_degraded",
                "_citation_rows",
                "_REASON_MAX_CHARS",
                "_cap_reason",
                "_citation_error_text",
                "_coord_error_identifiers",
                "_delivery_error_text",
                "_CITATION_SURFACE_UNAVAILABLE",
                "_COORD_DB_ERROR",
                "_CITATION_ANSWERING_OPS",
                "_CoordAnswered",
                "_CITATION_ANSWERED",
                "_detail_text",
                "_parse_error_body",
                "_coord_error_field",
                "_coord_error_code",
                "_coord_error_op",
                "_safe_body_excerpt",
                "_is_transport_failure",
                "_coord_datetime",
                "_coord_uuid",
                "_coord_candidate_unit",
                "_coord_unit_rows",
                "_reconcile_work_unit",
                "_coord_custody",
                "_coord_live_sessions",
                "_STATUS_CLASSES",
                "_coord_status_class",
                "_reconcile_unit_extras",
            ),
        ),
        Target(
            module=f"{PACKAGE}.coord_probe",
            docstring="""\
Coord's work-unit reads, behind one fail-fast circuit per page.

The one module of this package that calls coord. ``_proxy_coord_get`` is imported
HERE and nowhere else in the package, so a test patches one target:
``app.services.plan_library.coord_probe._proxy_coord_get``.
""",
            names=(
                "_COORD_FANOUT",
                "_COORD_UNIT_PAGE_LIMIT",
                "_COORD_UNIT_MAX_PAGES",
                "_COORD_UNIT_PAGE_OVERLAP",
                "_coord_unit_page_step",
                "_RECONCILE_UNITS_TTL_S",
                "_RECONCILE_UNITS_MAX_ENTRIES",
                "_CoordUnitPage",
                "_CoordUnitWalk",
                "_CoordProbe",
                "_PopulationRead",
                "_reconcile_units_cache",
                "_reconciliation_population",
                "_coord_links",
            ),
        ),
        Target(
            module=f"{PACKAGE}.cursors",
            docstring="Keyset fingerprints, positions and bound disclosure for the paged reads.",
            names=(
                "_since_scope",
                "_walk_meta",
                "list_fingerprint",
                "candidates_fingerprint",
                "followups_fingerprint",
                "reconciliation_fingerprint",
                "_artifact_position",
            ),
        ),
        Target(
            module=f"{PACKAGE}.corpus_health",
            docstring="The corpus-health block, row currency and the best-effort re-rate.",
            names=(
                "_capture_health_response",
                "_load_corpus_health",
                "_load_scan_roots",
                "_row_currency",
                "_rerate_best_effort",
            ),
        ),
        Target(
            module=f"{PACKAGE}.reconciliation",
            docstring="""\
Three-way plan reconciliation: the classifier and its orchestration.

``reconcile`` returns the response model or raises
:class:`ReconciliationContractViolated`; the route owns the HTTP mapping.
""",
            names=(
                "_DOC_ABSENT_CLASS",
                "_AXIS_C_OFF_PAGE",
                "_ADAPTER_STATUS_PREFIX",
                "_adapter_reads_status_block",
                "_document_classification",
                "_reconcile_verdict",
                "_reconcile_row",
                "_reconciliation_contract_violations",
                "_tally_off_page",
                "ReconciliationContractViolated",
                "reconcile",
            ),
        ),
        Target(
            module=f"{PACKAGE}.candidates",
            docstring="The candidate read: the union population and its coord signals.",
            names=("list_candidates",),
        ),
    ),
)


if __name__ == "__main__":
    raise SystemExit(run(SPEC))
