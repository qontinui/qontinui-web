"""Rows to response models for the list, detail and candidate reads."""

from datetime import datetime

from app.crud import work_artifact as crud
from app.models.user import User
from app.models.work_artifact import WorkArtifact, WorkArtifactVersion
from app.schemas.plan_library import (
    CandidateCoordLink,
    PlanCandidate,
    StatusCurrency,
    WorkArtifactDetail,
    WorkArtifactEdgeRead,
    WorkArtifactSummary,
    WorkArtifactVersionRead,
)
from app.schemas.plan_library_scan_roots import ScanRootRow
from app.services.plan_library_followup_view import age_days
from app.services.plan_scan_root_health import status_currency_for


def _actor(user: User) -> str:
    """A stable human-readable author stamp for version/edge rows."""
    return getattr(user, "email", None) or str(user.id)


#: What :func:`_currency` needs, computed ONCE per response by
#: :func:`~app.services.plan_scan_root_health.status_currency_inputs`: the rendered scan-root rows grouped by
#: ``source_repo``, and the read-failure detail (``None`` when the read held).
_CurrencyInputs = tuple[dict[str, list[ScanRootRow]], str | None]


def _currency(row: WorkArtifact, inputs: _CurrencyInputs) -> StatusCurrency:
    """The row's :class:`StatusCurrency` against one response's readings."""
    rows_by_source_repo, read_failed_detail = inputs
    return status_currency_for(
        row, rows_by_source_repo, read_failed_detail=read_failed_detail
    )


def _summary(row: WorkArtifact, status_currency: StatusCurrency) -> WorkArtifactSummary:
    """The list-row shape — ``status_currency`` is REQUIRED, never defaulted.

    Every other field is read off the ORM row exactly as ``from_attributes``
    would; the currency is not a column, so it is passed in, and a caller that
    has not computed one cannot build a summary at all.
    """
    fields = {
        name: getattr(row, name)
        for name in WorkArtifactSummary.model_fields
        if name != "status_currency"
    }
    return WorkArtifactSummary.model_validate(
        {**fields, "status_currency": status_currency}
    )


def _work_unit_candidate(unit: crud.CandidateWorkUnit, now: datetime) -> PlanCandidate:
    """Project a candidate that exists ONLY as a coord work unit.

    The row the union added: a plan coord holds work for and the library never
    captured a body of. Everything it carries came out of the SINGLE population
    read (:meth:`~app.services.plan_library.coord_probe._CoordProbe.candidate_units`), so rendering it costs no
    further coord traffic.

    Three fields are the honest part of this projection:

    * ``id`` is ``None``. There is no artifact, so there is nothing to address
      the body routes with, and inventing an id would make a phantom look
      fetchable.
    * ``document_state`` separates ``unsynced`` — coord recorded a
      ``source_path``, so a plan FILE exists and only the body sync is missing
      — from ``absent``, meaning no document has been seen anywhere. The second
      is the subject of
      ``2026-09-02-bodyless-work-units-are-listed-and-spawnable-as-plans``, not
      of this route, and collapsing the two would hide that boundary.
    * ``unmet_depends_on`` and ``prompt_chain`` are empty because they are
      document-layer edges and there is no artifact to walk them from — UNKNOWN,
      not "unblocked". ``document_state`` is what tells a consumer to read them
      that way; coord's ``metadata.depends_on`` is deliberately not folded in,
      because "unmet" is a judgement about a target's status that only the
      artifact rows support.

    The ``coord`` block is ``linked`` on the work-unit half — the unit is
    exactly what this row came from — and ``unavailable`` on the PR half. The
    population read carries no citations, and reporting an empty list there
    would assert "this plan has no PRs" off a read that never asked.
    """
    return PlanCandidate(
        id=None,
        kind="plan",
        kind_locked=False,
        slug=unit.slug,
        title=unit.title or unit.slug,
        status=unit.status,
        repos=list(unit.repos),
        # No artifact row, so no citation to carry — an empty list here is
        # "there is no row to read it from", the same way ``kind_locked`` is.
        intent_refs=[],
        source_repo=unit.repos[0] if unit.repos else None,
        source_path=unit.source_path,
        work_unit_slug=unit.slug,
        authored_at=None,
        created_at=unit.created_at,
        last_touched=unit.updated_at,
        age_days=age_days(unit.order_key, now),
        coord=CandidateCoordLink(
            work_unit_slug=unit.slug,
            work_unit_state="linked",
            work_unit_status=unit.status,
            work_unit_title=unit.title,
            linked_prs_state="unavailable",
            unavailable_reason=(
                "not fetched: this candidate came from coord's work-unit list, "
                "which carries no PR citations"
            ),
        ),
        document_state="unsynced" if unit.source_path else "absent",
        # No artifact, so no body and no status whose currency a reading could
        # vouch for — ``document_state`` above says why. Null, not a verdict.
        content_sha256=None,
        status_currency=None,
    )


def _detail(
    row: WorkArtifact,
    versions: list[WorkArtifactVersion],
    edges: list[WorkArtifactEdgeRead],
    coord: CandidateCoordLink | None = None,
    *,
    status_currency: StatusCurrency,
) -> WorkArtifactDetail:
    """Assemble the single-artifact response.

    Built field-by-field rather than by ``model_validate(row)``: the ORM
    row's ``versions`` relationship is lazy, and letting pydantic touch it
    inside an async handler raises ``MissingGreenlet``. The version rows are
    already loaded by an explicit query — use those.
    """
    return WorkArtifactDetail(
        coord=coord if coord is not None else CandidateCoordLink(),
        id=row.id,
        organization_id=row.organization_id,
        created_by_user_id=row.created_by_user_id,
        kind=row.kind,
        kind_locked=row.kind_locked,
        slug=row.slug,
        spec_ref=row.spec_ref,
        title=row.title,
        status=row.status,
        content_sha256=row.content_sha256,
        source_path=row.source_path,
        source_repo=row.source_repo,
        work_unit_slug=row.work_unit_slug,
        repos=list(row.repos or []),
        intent_refs=list(row.intent_refs or []),
        authored_at=row.authored_at,
        captured_by=row.captured_by,
        # The tenant pair is easy to forget HERE and nowhere else, because
        # this is the one response assembled field-by-field rather than by
        # ``model_validate(row)``. Omitted, the route reported a confident
        # ``tenant_source: "unknown"`` for every artifact whatever the row
        # said. Dropping the schema default is what turned that into a mypy
        # error instead of a silent wrong answer -- which is the whole
        # argument for not defaulting a field that describes evidence.
        tenant_id=row.tenant_id,
        tenant_source=row.tenant_source,
        current_version=row.current_version,
        created_at=row.created_at,
        updated_at=row.updated_at,
        body=row.body,
        versions=[WorkArtifactVersionRead.model_validate(v) for v in versions],
        edges=edges,
        status_currency=status_currency,
    )
