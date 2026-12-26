"""Plan & Prompt Library API — ``/api/v1/plan-library``.

Phase 1 of ``2026-08-10-plan-and-prompt-library-in-web``: a read/write
surface over ``agent.work_artifacts`` so the plans, prompts, reports and
handoffs the fleet writes to disk become queryable, versioned and linkable
instead of living only as markdown in a dozen checkouts.

Routes
------
``GET   /plan-library``            list + filter (kind/status/repo/q/since/work_unit/intent_ref/slug) + corpus_health
``GET   /plan-library/divergent``  same (kind, slug) differing digests + kind forks
``GET   /plan-library/reconciliation`` three-way plan-status agreement (Phase 4)
``GET   /plan-library/capture-health`` corpus census by capture door (Phase 5)
``GET   /plan-library/candidates`` unshipped plans + ranking INPUTS (Phase 6)
``GET   /plan-library/followups``  follow-ups by state (open by default), repo, size class, anchoring
``GET   /plan-library/vocabulary`` every closed field the write doors accept + how a wrong write is corrected
``GET   /plan-library/export``     the filtered corpus as a zip of verbatim .md
``GET   /plan-library/{id}``       body + version log (metadata only) + edges BOTH directions
``GET   /plan-library/{id}/export`` one artifact's verbatim body (head or version)
``POST  /plan-library``            upsert by (org, kind, slug, source_repo)
``PATCH /plan-library/edges/{id}`` claim an open follow-up (Phase 7)
``PATCH /plan-library/{id}/kind``  correct the kind and LOCK it against re-scans
``POST  /plan-library/{id}/edges`` add a provenance edge in either direction

The follow-up closure and anchor doors (``PUT /edges/{id}/anchors``,
``POST /edges/{id}/resolution``, ``POST /followups/match``,
``POST /followups/reconcile``) live in the sibling
``app.api.v1.endpoints.plan_library_followups``, mounted under the same prefix
BEFORE this router (``app/api/v1/api.py``) so ``/{artifact_id}`` never
captures them.

Invariants this module is responsible for
-----------------------------------------
1. **``organization_id`` is never read from the request body.** It is derived
   from the authenticated principal's personal organization. The request
   schemas do not even declare the field, so there is nothing to trust.
2. **``status`` is opaque.** No vocabulary, no validation, no 422. An unknown
   status filters to an empty page; an unknown status on write is stored.
3. **``work_unit_slug`` may dangle.** It is a soft link to a coord work unit
   with no FK and no resolution step. A missing work unit NEVER 404s a read.
4. **No direct reads of coord's schema.** Nothing here touches coord's
   Postgres tables; every coord-owned field on ``/candidates`` is fetched over
   coord's HTTP API via ``operations._proxy_coord_get`` (house rule — see
   ``agent_sessions.py`` / ``prompt_injections.py``, enforced by
   ``tests/test_coord_schema_boundary_guard.py``).
5. **An unavailable coord is UNKNOWN, never empty.** ``/candidates`` degrades
   to the local signals with the coord-sourced fields explicitly flagged
   ``unavailable`` rather than failing the whole read — and never renders an
   unreachable coord as "this plan has no PRs".

   Since ``2026-09-03-vet-imp-sweep-selects-from-the-sparse-document-layer``
   this covers the POPULATION as well as the fields. ``/candidates`` selects
   from the union of ``agent.work_artifacts`` and coord's non-terminal
   work units, so an unreadable coord would otherwise silently shrink the
   candidate set rather than flag it. It degrades to the artifact-only
   population — the one this route had before the union, so it can never
   return FEWER rows than it used to — and says so in
   ``work_unit_population_state``. That flag is distinct from
   ``coord_available`` because a 4xx on the population door is coord ANSWERING
   and must not trip the page-wide circuit.
6. **``/candidates`` emits no score.** Design decision D6: the read exposes
   the ranking inputs, the agent ranks. A hardcoded criticality score would be
   a guess frozen into SQL.
6b. **A null ``to_id`` is legal for exactly ONE relation.** Phase 7 of
   ``2026-08-16-plan-corpus-authority-and-run-provenance`` added
   ``spawned_followup`` — work a plan surfaced and deliberately did not do,
   recorded as a ONE-ENDED edge because the follow-up has no artifact yet.
   ``POST /{id}/edges`` rejects a null target for the other five relations with
   a 422 that names the relation, **before** the request reaches the database:
   ``ck_work_artifact_edges_open_target`` is the backstop, not the user-facing
   error, and the reason it exists at all is that ``/candidates`` walks
   ``depends_on`` through ``to_id`` — a null target there would drop the row
   out of the join and report a blocked plan as ready.
6a. **Export is verbatim, and one-way.** The two ``/export`` routes emit the
   stored body's bytes unmodified — no re-rendered status block, no normalized
   headings. Fidelity is the product: plan
   ``2026-08-16-plan-corpus-authority-and-run-provenance`` Phase 4 gates on
   exporting a plan and re-scanning it with an unchanged ``content_sha256``,
   which any cosmetic transformation would break. Provenance rides in headers
   and a ``manifest.json``, never inside the bodies. There is deliberately no
   import half: copies flow OUT of the authority, and a bidirectional git sync
   would rebuild the divergent-corpus problem the plan exists to close.
7. **Two credentials open this surface; one route takes only the first.**
   Every route except ``PATCH /{id}/kind`` authenticates with EITHER a Cognito
   user JWT or a coord-issued device-token JWT, via
   :func:`~app.api.deps.get_audit_actor_user`.

   This is not a convenience. The deterministic capture backbone is the runner
   scan (``plan_workunit_adapter/body_push.rs``, which POSTs the upsert and its
   edges) and the agent write door is ``mcp/plan_library.rs`` (which POSTs the
   same two and reads the list + ``/candidates``); both hold ONLY the runner's
   device JWT, attached by ``crate::auth::attach_device_auth``. Cognito-only
   routes therefore 401 every one of those calls, and the corpus quietly fills
   from nothing but a human clicking in the browser — a silent failure, because
   an empty library is indistinguishable from a library nobody wrote to.

   Widening changes NO scoping. A device resolves to its paired operator and
   the org still comes from that principal's personal organization, so
   invariant 1 holds unchanged — and it is exactly why the org must come from a
   credential the runner owns rather than from the request body.

   ``PATCH /{id}/kind`` stays Cognito-only ON PURPOSE. It is the operator's
   override of a heuristic, and it sets ``kind_locked``, whose entire job is to
   stop the next runner scan from putting the guess back. A door the scan could
   call to lock in its own guess would cancel out the only mechanism that
   constrains it. The runner does not call it (it logs the route as operator
   guidance on the ambiguous-kind path and leaves it alone), so the narrower
   dependency costs nothing and keeps the correction a human assertion.

8. **Which credential authenticated is load-bearing for the coord hop.** The
   two routes that read coord (``/candidates`` and ``GET /{id}``) forward the
   caller's captured bearer VERBATIM, and coord's two door tiers reject each
   other's credential: its ``/coord/work-units/...`` reads resolve a tenant
   from a Cognito ``OperatorContext`` (403 ``tenant_not_resolved`` for a device
   JWT), while its ``/coord/agent-work-units/...`` twins lift the tenant from a
   verified device JWT (and reject a Cognito bearer). Those two routes
   therefore depend on :func:`~app.api.deps.get_audit_actor_principal`, which
   carries WHICH arm authenticated alongside the ``User``, and pass that kind
   to ``_CoordProbe``. Every other route needs only the ``User`` and keeps
   :func:`~app.api.deps.get_audit_actor_user`.
"""

import asyncio
import io
import json
import re
import time
import zipfile
from collections.abc import Awaitable, Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from types import TracebackType
from typing import Self, cast, get_args
from urllib.parse import quote
from uuid import UUID

import httpx
import structlog
from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    ActorKind,
    ActorPrincipal,
    DeviceTokenContext,
    current_active_user,
    get_async_db,
    get_audit_actor_context,
    get_audit_actor_principal,
    get_audit_actor_user,
)
from app.api.strict_query import StrictQueryRoute
from app.api.v1.endpoints.operations import (
    _proxy_coord_get,
    capture_caller_bearer,
    forwarded_identity_digest,
    get_tenant_id,
)
from app.core import bounded_read
from app.core.bounded_read import (
    BoundedReadMeta,
    CursorScope,
    KeysetPosition,
    ScopeFingerprint,
)
from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.core.single_flight_cache import SingleFlightCache
from app.core.stage_timer import StageTimer
from app.crud import plan_scan_root as scan_root_crud
from app.crud import work_artifact as crud
from app.crud import work_artifact_followup_identity as identity_crud
from app.crud import work_artifact_followups as followups_crud
from app.models.user import User
from app.models.work_artifact import (
    RELATIONS_ALLOWING_OPEN_TARGET,
    SPAWNED_FOLLOWUP_RELATION,
    WorkArtifact,
    WorkArtifactEdge,
    WorkArtifactVersion,
)
from app.schemas.plan_library import (
    ArtifactTenantSource,
    CandidateCoordLink,
    CandidateDependency,
    CandidateLinkedPr,
    CandidatePromptLink,
    CapturedBy,
    CaptureDoorHealth,
    CaptureHealthResponse,
    ContestedTenantRow,
    CorpusHealth,
    DivergentGroup,
    DivergentResponse,
    DivergentVariant,
    DocumentState,
    KindForkGroup,
    ModelFamilyOption,
    ModelRoutingResponse,
    ModelRoutingUpdate,
    PlanCandidate,
    PlanCandidateResponse,
    PlanDifficultyItem,
    PlanDifficultyResponse,
    PlanLibraryVocabularyResponse,
    ReconciliationAxisA,
    ReconciliationAxisB,
    ReconciliationAxisC,
    ReconciliationCustody,
    ReconciliationFacets,
    ReconciliationLiveSession,
    ReconciliationResponse,
    ReconciliationRow,
    ReconciliationStatusClass,
    ReconciliationVerdict,
    StatusCurrency,
    WorkArtifactDetail,
    WorkArtifactEdgeClaim,
    WorkArtifactEdgeCreate,
    WorkArtifactEdgeRead,
    WorkArtifactKindPatch,
    WorkArtifactListResponse,
    WorkArtifactSummary,
    WorkArtifactUpsert,
    WorkArtifactUpsertResponse,
    WorkArtifactVersionRead,
    WorkUnitPopulationState,
)
from app.schemas.plan_library_followups import (
    CLAIM_FOLLOWUP_RESPONSES,
    CREATE_EDGE_RESPONSES,
    FollowupAlreadyClaimedBody,
    FollowupDuplicateOwnedBody,
    FollowupExistsUnownedBody,
    FollowupFilters,
    FollowupResolvedBody,
    FollowupSizeClassFilter,
    FollowupStateFilter,
    OpenFollowupResponse,
    is_blank,
    normalize_repo,
)
from app.schemas.plan_library_scan_roots import ScanRootListResponse, ScanRootRow
from app.services import plan_status
from app.services.permissions import resolve_personal_organization
from app.services.plan_difficulty import (
    DEFAULT_MODEL_SELECTORS,
    MODEL_FAMILY_DISPLAY,
    MODEL_SELECTOR_VOCABULARY,
    RUBRIC_VERSION,
)
from app.services.plan_library_followup_view import (
    age_days,
    edge_read,
    open_followup,
)
from app.services.plan_library_vocabulary import build_vocabulary
from app.services.plan_model_routing import (
    ModelRouting,
    load_model_routing,
    reset_model_routing,
    save_model_routing,
)
from app.services.plan_scan_root_health import (
    scan_roots_health,
    scan_roots_read_failed,
    status_currency_for,
    status_currency_inputs,
)

logger = structlog.get_logger(__name__)

#: ``StrictQueryRoute`` (Phase 4 of plan
#: ``2026-09-03-coord-agent-doors-honour-or-refuse-every-parameter``): a query
#: key no handler on this router declares is a ``422 unknown_query_parameter``
#: naming the accepted set, not a silently unfiltered ``200``. This router is
#: the first adopter in ``backend/app`` — the plan library is read by agents
#: whose conclusions are counts and pages, exactly the class that a discarded
#: filter corrupts. The accepted set per route is derived from each handler's
#: signature (``app/api/strict_query.py``), so adding a ``Query(...)`` below
#: needs no registration here.
router = APIRouter(route_class=StrictQueryRoute)

#: How many coord reads ``/candidates`` runs at once. Coord is a shared
#: service and a page of candidates can reference many distinct work units;
#: this bounds the fan-out without serialising it.
_COORD_FANOUT = 6

#: Page size for the POPULATION read (:meth:`_CoordProbe.candidate_units`).
#: coord clamps its work-unit list to ``[1, 500]`` server-side, so this asks
#: for the largest page it will serve — the read is paged to exhaustion and a
#: smaller page would only multiply round-trips.
_COORD_UNIT_PAGE_LIMIT = 500

#: Hard ceiling on pages of that read, so a coord whose paging never
#: terminates cannot hold this request open indefinitely. At
#: :data:`_COORD_UNIT_PAGE_LIMIT` it admits about 19,000 work units, against 5,125
#: rows after the ``shepherd-*`` exclusion on 2026-12-23 (1,550 on
#: 2026-09-03, so the population grows by roughly 1,000 a month).
#:
#: Reaching it is a TRUNCATED population, and it is DISCLOSED on the wire, not
#: just logged (plan ``2026-09-05-every-bounded-read-…`` Phase 4): the route
#: reads ``work_unit_population_state: "truncated"`` and its bound drops to
#: ``at_least`` / ``unknown`` with ``total: null``. It used to be absorbed —
#: the partial population served with an exact-looking ``total`` — and a count
#: that quietly stopped counting is the defect class that plan is about.
_COORD_UNIT_MAX_PAGES = 40

#: Rows each page of that read repeats from the page before it. The list is
#: ``updated_at DESC`` under an offset and pages are read concurrently, so a
#: unit restamped between two reads moves every row after it down one place and
#: can push an UNRELATED row across a page boundary, onto neither page. The
#: overlap absorbs up to this many such moves per boundary; the de-duplication
#: on coord's ``id`` drops the repeats.
_COORD_UNIT_PAGE_OVERLAP = 25


def _coord_unit_page_step() -> int:
    """Offset from one page to the next: the page size less its overlap."""
    return _COORD_UNIT_PAGE_LIMIT - min(
        _COORD_UNIT_PAGE_OVERLAP, _COORD_UNIT_PAGE_LIMIT // 10
    )


#: How long ``/reconciliation`` may reuse one walk of coord's work-unit list.
#: The walk is the same ~11 requests for every page of a corpus walk and every
#: ``q``, so without this a 50-page walker pays it 50 times. Short, because a
#: unit restamped in coord stays invisible here for up to this long; the age is
#: on the wire as ``work_unit_population_age_s``.
_RECONCILE_UNITS_TTL_S = 30.0

#: Distinct (caller identity, door, custody) walks held at once per process.
#: One walk is ~5,000 projected units, so this bounds memory, not correctness.
_RECONCILE_UNITS_MAX_ENTRIES = 16

#: Hard ceiling on artifacts in one bulk export (Phase 4 of plan
#: ``2026-08-16-plan-corpus-authority-and-run-provenance``). The zip is built in
#: memory, so the bound exists to keep one request from pinning the process; at
#: the measured corpus size (~1000 plans across two directories) it is generous
#: rather than binding. It is NEVER applied silently — ``list_for_export``
#: reports truncation and the route states it in the shared bounded-read
#: envelope (the ``X-Bounded-Read`` header and ``manifest.json``), because an
#: export that stopped short reads exactly like a corpus that is short.
_EXPORT_MAX_ARTIFACTS = 5000

#: Characters allowed in an exported filename. Slugs are scanner-derived from
#: real filenames and are normally already safe, but they are NOT validated on
#: write (``slug`` is opaque TEXT), so everything else is folded to ``-``. This
#: also drops path separators and ``..`` segments, which is what keeps a hostile
#: slug from writing outside its archive directory on extraction (zip-slip).
_EXPORT_SAFE_CHARS = re.compile(r"[^A-Za-z0-9._-]+")


def _export_filename(slug: str) -> str:
    """A safe ``<slug>.md`` filename for a single-artifact download."""
    cleaned = _EXPORT_SAFE_CHARS.sub("-", slug).strip("-.") or "artifact"
    # Leave room for the extension inside common 255-byte filename limits.
    return f"{cleaned[:200]}.md"


#: The custom response headers ``GET /{artifact_id}/export`` carries.
#:
#: Spelled ONCE for the same reason
#: :data:`app.api.v1.endpoints.session_repository.EXPORT_PROVENANCE_HEADERS` is:
#: :func:`_artifact_export_provenance` builds the response from this tuple and
#: :data:`app.main.CORS_EXPOSE_HEADERS` publishes it in
#: ``Access-Control-Expose-Headers``, and the two must not drift.
#:
#: Until this constant existed the set was published only in PART. ``#1177``
#: added ``X-Content-Sha256`` to the CORS list because the session-repository
#: export happens to send a header of the same name, so this route's digest
#: became browser-readable as a side effect while the three headers that say
#: WHICH artifact and WHICH VERSION the digest is over stayed invisible. A
#: verifiable digest that cannot be attributed to a version is a worse answer
#: than no digest, because it looks complete.
ARTIFACT_EXPORT_HEADERS: tuple[str, ...] = (
    "X-Content-Sha256",
    "X-Artifact-Kind",
    "X-Artifact-Slug",
    "X-Artifact-Version",
    # The tenant axis travels BESIDE the bytes, never inside them — the body
    # is byte-verbatim and re-scannable, which is the property the export
    # exists to guarantee. ``X-Artifact-Tenant`` is the empty string when the
    # row names no tenant; the SOURCE header always carries a value, so an
    # empty tenant reads as "unattributed" rather than as a dropped header.
    "X-Artifact-Tenant",
    "X-Artifact-Tenant-Source",
)

#: The custom response headers the whole-corpus ZIP export carries.
#:
#: ONE header, :data:`~app.core.bounded_read.BOUNDED_READ_HEADER`: the
#: archive's bound in the shared ``BoundedReadMeta`` vocabulary (plan
#: ``2026-09-05-every-bounded-read-is-a-page-that-reads-as-a-corpus``
#: Phase 4), which replaced the bespoke ``X-Export-Truncated`` /
#: ``X-Export-Artifact-Count`` pair. It is the reason this set must be
#: CORS-published rather than merely sent: it is emitted on BOTH branches
#: precisely so a reader cannot mistake its absence for "nothing went wrong",
#: and a cross-origin browser reads ``null`` for an unpublished header — the
#: absence that reasoning rules out. Unpublished, an INCOMPLETE archive reads
#: as complete.
CORPUS_EXPORT_HEADERS: tuple[str, ...] = (bounded_read.BOUNDED_READ_HEADER,)

#: The walk an export that hit its bound points at: the list route takes the
#: same filters and pages the same corpus by keyset, while the archive itself
#: is one sorted slice with no cursor.
_EXPORT_ENUMERATE_VIA = "GET /api/v1/plan-library"


def _artifact_export_provenance(
    row: WorkArtifact, *, digest: str, exported_version: int
) -> dict[str, str]:
    """The single-artifact export's headers, keyed by :data:`ARTIFACT_EXPORT_HEADERS`.

    The route's sole producer of them, so the tuple CORS publishes and the
    names actually sent have one spelling between them.
    """
    return {
        "X-Content-Sha256": digest,
        "X-Artifact-Kind": row.kind,
        "X-Artifact-Slug": row.slug,
        "X-Artifact-Version": str(exported_version),
        "X-Artifact-Tenant": str(row.tenant_id) if row.tenant_id else "",
        "X-Artifact-Tenant-Source": row.tenant_source,
    }


def _corpus_export_meta(
    *, artifact_count: int, truncated: bool, limit: int
) -> BoundedReadMeta:
    """The archive's bound: a ``limit + 1`` probe over a sorted slice that
    has no cursor, so a cut archive is ``truncated: true`` with
    ``enumerate_via`` naming the keyset walk over the same filters."""
    return bounded_read.not_pageable(
        artifact_count + (1 if truncated else 0),
        limit,
        _EXPORT_ENUMERATE_VIA,
    )


def _corpus_export_provenance(meta: BoundedReadMeta) -> dict[str, str]:
    """The ZIP export's headers, keyed by :data:`CORPUS_EXPORT_HEADERS`.

    Explicit on BOTH branches. A header present only when something went wrong
    trains readers to ignore its absence.
    """
    return {bounded_read.BOUNDED_READ_HEADER: bounded_read.header_value(meta)}


def _export_archive_name(row: WorkArtifact, used: set[str]) -> str:
    """A unique ``<kind>/<slug>.md`` path for one entry in a bulk archive.

    Grouped by ``kind`` so an extracted archive lands as ``plan/…``,
    ``prompt/…`` and so on rather than one flat heap of a thousand files.

    Uniqueness matters and is not free: the store's identity is
    ``(org, kind, slug, source_repo)``, so the SAME slug legitimately appears
    more than once — that is design decision D7 (source-qualified identity),
    which keeps both copies of a forked plan instead of destroying one. Six such
    forks exist in this fleet's corpus today. Collapsing them onto one archive
    entry would silently discard exactly the divergence the operator is meant to
    review, so a collision gets the source repo appended, then a numeric suffix.
    """
    kind = _EXPORT_SAFE_CHARS.sub("-", row.kind).strip("-.") or "unknown"
    base = _export_filename(row.slug)
    candidate = f"{kind}/{base}"
    if candidate in used:
        repo = _EXPORT_SAFE_CHARS.sub("-", row.source_repo or "").strip("-.")
        if repo:
            candidate = f"{kind}/{base[:-3]}__{repo}.md"
    suffix = 2
    while candidate in used:
        candidate = f"{kind}/{base[:-3]}__{suffix}.md"
        suffix += 1
    used.add(candidate)
    return candidate


async def _resolve_org_id(db: AsyncSession, user: User) -> UUID | None:
    """Derive the caller's organization scope — NEVER from the request body.

    Returns the personal organization's id, or ``None`` when the principal
    has no personal organization row. ``None`` is a real scope (the
    NULL bucket, which the functional unique index folds onto the nil UUID),
    not an error: ``agent.work_artifacts.organization_id`` is nullable so
    that unprovisioned/bootstrap principals can still capture artifacts.

    Reviewer note: two principals that BOTH lack a personal organization
    share the NULL bucket. Every registered user gets a personal org at
    signup, so this is a degenerate local/bootstrap case — but it is the
    reason this returns ``None`` rather than inventing a per-user sentinel.

    Which is exactly why the lookup FAILING may not fall through to that same
    bucket. ``resolve_personal_organization`` is used rather than the
    swallowing ``get_personal_organization``: a statement timeout or a pool
    blip during the org read on a fully-provisioned operator would otherwise
    be indistinguishable from genuine absence, and would silently write the
    artifact into a scope shared with every other principal that degraded the
    same way. That is this module's own "an unavailable dependency is
    UNKNOWN, never empty" invariant (#5) applied to authorization scope, so
    it fails CLOSED with a 503 and the caller retries.
    """
    try:
        org = await resolve_personal_organization(db, user.id)
    except Exception as exc:  # noqa: BLE001 — re-raised as 503 below
        logger.error(
            "plan_library.org_scope_lookup_failed",
            user_id=str(user.id),
            error=str(exc),
            detail="failing closed rather than scoping to the NULL bucket",
        )
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Could not resolve the caller's organization scope. This is a "
                "transient dependency failure, not an authorization decision — "
                "retry. (Proceeding would scope this request to the shared "
                "NULL organization bucket.)"
            ),
        ) from exc

    if org is None:
        logger.info(
            "plan_library.no_personal_organization",
            user_id=str(user.id),
            detail="scoping this caller to the NULL organization bucket",
        )
        return None
    # ``Organization`` is a legacy-style model, so mypy types ``id`` as
    # ``Column[UUID]`` rather than ``UUID``.
    return org.id  # type: ignore[return-value]


def _actor(user: User) -> str:
    """A stable human-readable author stamp for version/edge rows."""
    return getattr(user, "email", None) or str(user.id)


#: What :func:`_currency` needs, computed ONCE per response by
#: :func:`status_currency_inputs`: the rendered scan-root rows grouped by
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
    read (:meth:`_CoordProbe.candidate_units`), so rendering it costs no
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


# ─────────────────── coord-owned signals (HTTP only) ───────────────────


async def _soft_tenant_id(request: Request, *, actor_kind: ActorKind) -> UUID | None:
    """Resolve the caller's coord tenant WITHOUT letting a coord outage 403.

    ``get_tenant_id`` is the fleet's normal dependency, but it raises 403
    ``tenant_not_resolved`` when coord cannot answer — which for
    ``/candidates`` would turn "coord is slow" into "you cannot see your own
    local plans". Resolution is therefore best-effort here.

    Calling it on that arm still runs its load-bearing side effect: the
    caller's bearer is captured into the request-scoped ContextVar BEFORE
    identity resolution and independently of its outcome, so
    ``_proxy_coord_get`` can forward the bearer even when the tenant came back
    ``None``.

    **A DEVICE caller skips the resolution entirely** — it cannot succeed, and
    the value it would produce is not used. ``get_tenant_id`` resolves identity
    through coord's ``GET /admin/coord/me``, an OPERATOR door: it lifts a
    tenant from a Cognito ``OperatorContext`` and answers a coord device JWT
    401/403, exactly as ``/coord/work-units/...`` does (the asymmetry that
    forced ``actor_kind`` into :class:`_CoordProbe` in the first place). So on
    the agent path that call was a coord round-trip whose only possible outcome
    was the ``except`` branch below — one guaranteed-failing request, on a 5s
    timeout budget, in front of every runner-originated ``/candidates`` and
    by-id read. The returned tenant would not have changed anything either:
    ``_tenant_headers`` has not put a tenant on the wire since Phase T2b, and
    coord's ``agent-`` doors lift it from the verified device JWT themselves.

    What a device caller DOES still need is the bearer capture, so that is
    taken directly (:func:`capture_caller_bearer`) rather than as a side effect
    of the resolution. Dropping it would not merely lose the tenant — it would
    send coord a header dict with no ``Authorization`` and turn every row of
    the page ``unavailable``, which is the bug this whole read exists to close.

    ``actor_kind`` is REQUIRED, for the same reason it is on
    :class:`_CoordProbe`: a default would quietly hand the next call site the
    arm it forgot to ask for, and the symptom is a slow read rather than an
    exception.
    """
    if actor_kind == "device":
        capture_caller_bearer(request)
        return None
    try:
        return await get_tenant_id(request)
    except Exception as exc:  # noqa: BLE001 — any failure degrades, none 403s
        logger.info(
            "plan_library.tenant_unresolved",
            detail="continuing with local signals only",
            error=str(exc),
        )
        return None


def _coord_pr(raw: object, *, merged_is_degraded: bool = False) -> CandidateLinkedPr:
    """Project one coord citation onto :class:`CandidateLinkedPr`.

    Defensive about shape: coord's citation projection is
    ``{repo, pr_number, merged, branch, cited_at, sources}`` today, but this
    read must not 500 on a coord that grew or lost a field.

    ``merged_is_degraded`` — coord answered with ``merged_degraded_reason``,
    meaning its ``merged`` predicate is running in its DEGRADED form: the
    durable ``merge_commit_sha`` arm is dropped (a column it needs has not
    been migrated yet) and **every PR coord ff-landed reads ``merged: false``**.
    A ``false`` under that flag is UNKNOWN, not an observation, and coord
    ff-lands PRs routinely — so it is projected as ``state: "unknown"`` with
    ``merged: None`` rather than rendered as the fact "unmerged". A ``true`` is
    unaffected: the degraded arm narrows the disjunction, so it can only
    produce false NEGATIVES.

    This is the same "absence is UNKNOWN, not zero" discipline the enclosing
    block applies to the citation list, one level down — on the individual
    row's merged state.
    """
    if not isinstance(raw, dict):
        return CandidateLinkedPr()

    merged = raw.get("merged")
    merged_bool = merged if isinstance(merged, bool) else None
    if merged_is_degraded and merged_bool is False:
        merged_bool = None
    pr_number = raw.get("pr_number")
    sources = raw.get("sources")
    return CandidateLinkedPr(
        repo=raw.get("repo") if isinstance(raw.get("repo"), str) else None,
        pr_number=pr_number if isinstance(pr_number, int) else None,
        state=(
            "unknown"
            if merged_bool is None
            else ("merged" if merged_bool else "unmerged")
        ),
        merged=merged_bool,
        branch=raw.get("branch") if isinstance(raw.get("branch"), str) else None,
        cited_at=str(raw["cited_at"]) if raw.get("cited_at") is not None else None,
        sources=[str(s) for s in sources] if isinstance(sources, list) else [],
    )


def _merged_is_degraded(payload: object) -> bool:
    """Did coord flag its ``merged`` predicate as running DEGRADED?

    ``merged_degraded_reason`` is coord's own admission that the durable
    ``merge_commit_sha`` arm of the predicate is dropped (a column it needs is
    unmigrated), so every PR coord ff-landed reads ``merged: false``. Its
    presence is the whole signal; the body is prose.

    It rides on BOTH of coord's citation-bearing payloads on the same terms —
    the citations sub-resource and the by-slug response behind
    ``/coord/work-units/:slug`` and ``/coord/agent-work-units/:slug`` — which
    is why one probe serves both branches of :meth:`_CoordProbe.link_for`.

    One field name, one predicate, one place. Degradation is deliberately NOT
    re-derived here from ``delivery.evidence_complete`` (it goes false for
    evidence gaps that have nothing to do with the merged arm) nor by
    string-matching ``evidence_gaps`` prose (a brittle coupling to coord's
    wording). A second implementation in web would drift from coord's own.
    """
    return (
        isinstance(payload, dict) and payload.get("merged_degraded_reason") is not None
    )


def _citation_rows(payload: object) -> list[object]:
    """Pull the citation list out of whatever envelope coord returned."""
    if isinstance(payload, list):
        return list(payload)
    if isinstance(payload, dict):
        for key in ("citations", "prs", "items"):
            value = payload.get(key)
            if isinstance(value, list):
                return list(value)
    return []


#: Cap on every rendered coord-error line, applied through :func:`_cap_reason`.
#: The whitelist is the PRIVACY control; this is the LENGTH one, and it is
#: load-bearing rather than belt-and-braces. The whitelisted ``error`` field is
#: not a closed set of short codes: coord builds it as free text at many call
#: sites (``json!({"error": format!("PG: {e}")})``, ``format!("query failed:
#: {e}")``, …), so a whitelisted field can arrive carrying a whole Postgres
#: error chain. None of those sites is on the two routes this read calls today,
#: which makes it latent rather than live — but "latent" rests on a property of
#: OTHER coord handlers that nothing on this side enforces, so BOTH renderers
#: (:func:`_citation_error_text` and :func:`_safe_body_excerpt`) cap.
_REASON_MAX_CHARS = 300


def _cap_reason(text: str) -> str:
    """Bound one rendered reason line at :data:`_REASON_MAX_CHARS`.

    Shared by both renderers so the cap cannot drift between the inline
    (``citations_error``) path and the status-code path.
    """
    if len(text) > _REASON_MAX_CHARS:
        return text[: _REASON_MAX_CHARS - 1] + "…"
    return text


def _citation_error_text(raw: object) -> str:
    """Render coord's ``citations_error`` object as one reason line.

    coord emits a structured body — ``{"error": "citation_surface_unavailable",
    "pg_code": "42P01", "message": …}`` for the pre-migration window, or a
    ``pg_error`` context object — ``to_safe_body(op)`` since coord's
    crate-wide narrowing, the wide ``to_body()`` on a coord predating it — and
    this read must survive any of them without 500ing, so the shape is probed
    rather than assumed.

    Only the STRUCTURED identifiers cross the boundary: the ``error`` code, the
    ``op`` token naming WHICH read failed (:func:`_coord_error_op`), and the
    SQLSTATE (:func:`_coord_error_code`, which finds it at ``pg_code`` or at
    ``pg.code``). The free-text fields are deliberately NOT echoed —
    ``message``, ``context`` and everything under ``pg`` are where coord's
    Postgres internals live, and ``pg.detail`` routinely carries ROW VALUES
    (``Key (tenant_id)=(…) is not present in table …``), constraint names and
    table names. This string is returned to this API's caller, so free text
    from another service's database is not something it may forward; the full
    body stays in coord's own logs, where it belongs.

    An object carrying neither identifier is DESCRIBED by its field names
    rather than dumped — names are schema, not data, and they are what says
    which of coord's error paths answered.
    """
    return f"coord could not read citations: {_coord_error_identifiers(raw)}"


def _coord_error_identifiers(raw: object) -> str:
    """The whitelisted identifiers of one coord error object, capped.

    The body of :func:`_citation_error_text`, lifted out so the sibling
    ``delivery_error`` renderer (:func:`_delivery_error_text`) shares the SAME
    whitelist rather than growing a second one. coord emits both fields through
    the same two constructors, so two renderers that could disagree about what
    may cross the boundary would be a defect, not a convenience.
    """
    text: str
    if isinstance(raw, dict):
        parts = [
            part
            for part in (
                _coord_error_field(raw),
                _coord_error_op(raw),
                _coord_error_code(raw),
            )
            if part
        ]
        if parts:
            text = ": ".join(parts)
        else:
            keys = ", ".join(sorted(str(key) for key in raw)[:6]) or "none"
            text = f"unrecognised coord error body (keys: {keys})"
    else:
        text = f"unrecognised coord error body ({type(raw).__name__})"
    return _cap_reason(text)


def _delivery_error_text(raw: object) -> str:
    """Render coord's ``delivery_error`` object as one reason line.

    coord's by-slug doors emit ``delivery_error`` on exactly the terms they
    emit ``citations_error``: a **200** carrying the unit, with the value key
    OMITTED and this field in its place. Its presence means the delivery
    verdict was not derived — so it is UNKNOWN, never "coord declined to say
    this shipped", and the reconciler classifies the row's axis C UNREADABLE
    rather than reading anything into the missing verdict.

    Same whitelist as the citation renderer (:func:`_coord_error_identifiers`)
    and for the same reason: this string is returned to this API's caller, and
    coord's free-text error fields carry another service's Postgres internals.
    """
    return f"coord could not derive delivery: {_coord_error_identifiers(raw)}"


#: coord's error code for ``CitationListing::SurfaceUnavailable`` — *the unit
#: is yours, and the relation backing the citation join is absent* (``42P01``,
#: a pre-migration window). It is the value of the ``error`` field of the 503
#: body, and it is what tells this read that a 503 on the citation sub-resource
#: is coord ANSWERING rather than coord being unreachable.
_CITATION_SURFACE_UNAVAILABLE = "citation_surface_unavailable"

#: coord's error code for a Postgres failure it CAUGHT and rendered itself.
#: On the citation sub-resource that is a transient fault on ONE slug's SELECT,
#: and coord declaring it is coord ANSWERING, exactly as the 503 above is.
#:
#: **It survived coord's error-body narrowing unchanged, and that is the
#: property this carve-out rests on.** coord swept every production body onto
#: ``PgErrorContext::to_safe_body(op)`` — ``{error, pg_code, op}`` plus the
#: schema identifiers PG named — leaving the wide ``to_body()`` with zero
#: production callers (``#[cfg(test)]`` on coord's ``main``, so it cannot
#: reach a wire at all). Both spellings write ``error: "db_error"``, so the
#: discriminator moved not at all while the body around it was rewritten.
#:
#: Worth stating rather than assuming: the SQLSTATE moved once already under
#: exactly this kind of narrowing, to a key this side never looked at, and was
#: fixed at source only because someone checked. A coord that renamed THIS
#: field would leave the pairing below matching nothing — and a per-slug PG
#: fault would go back to tripping the page-wide circuit, silently, with this
#: suite green. ``TestCoordServiceUnavailableOnTheCitationRead`` pins the
#: carve-out against BOTH shapes for that reason.
_COORD_DB_ERROR = "db_error"

#: The ``op`` tokens that mean *this 5xx is about the CITATIONS sub-resource*.
#:
#: The ``(status, error code)`` pairing that carries this set
#: (:data:`_CITATION_ANSWERED`, below) keys on ``error``, and coord's crate-wide
#: sweep took away that field's ability to name a door. ``to_safe_body`` writes
#: ``"error": "db_error"`` UNCONDITIONALLY — a literal in the constructor, identical
#: for every ``SafeOp`` — so ``(500, db_error)`` no longer says "the query THIS
#: hop asked for failed"; it says "a query somewhere inside coord failed", and
#: ``tenant_scope.resolve`` and ``work_unit.list`` say it in exactly the same
#: words. :func:`_is_transport_failure` already records that as the carve-out's
#: cost: *"``db_error`` is coord's GENERIC renderer for every failed query … so
#: the code itself does not separate per-slug from fleet-wide."*
#:
#: The same sweep shipped the field that DOES separate them. ``op`` is drawn
#: from ``SafeOp``, a closed set of compile-time literals, and names the
#: operation coord was performing (:func:`_coord_error_op`). This read already
#: parses it — #1046 admitted it through the egress whitelist, #1055 pinned it
#: there — but only ever to RENDER it. Here it decides.
#:
#: **A guard, not a bug fix, and worth being exact about why.** No foreign ``op``
#: reaches this door on coord's ``main`` today, on either tier: both route their
#: whole 500 path through one handler that names ``work_unit.citations.read``,
#: and neither tier's tenant resolution can answer a 5xx at all — the operator
#: tier 403s ``tenant_not_resolved``, and the agent tier's ``caller_tenant``
#: swallows even a Postgres fault on its ``coord.devices`` fallback into a 400.
#: So ``tenant_scope.resolve``, the token whose ``Db`` arm IS a 500, cannot
#: arrive here from that coord.
#:
#: What this closes is the gap between what the exception CHECKS and what it
#: MEANS — it was written when ``error`` was the only discriminator there was,
#: and it has been granting itself to a predicate that stopped being equivalent
#: to its own docstring. One coord handler is all that stands between that and
#: being live, and the standing subject of this module is that "landed" is not
#: "everywhere": this read runs against whatever coord actually answered.
#:
#: Used to REFUSE the exception, never to grant it — the only reading safe in
#: both deploy directions:
#:
#: * an ``op`` in this set — coord answered about the citation read. Carved out
#:   exactly as before.
#: * an ``op`` naming something ELSE — coord answered about a different
#:   operation, which says nothing about this slug and everything about coord.
#:   Trips. Fails CLOSED on an unrecognised token for the same reason the
#:   status/code pairing does.
#: * NO ``op`` at all — a coord PREDATING the sweep, and the hand-rolled 503
#:   body on every coord. Granted, unchanged. Requiring the field would delete
#:   the carve-out against exactly the coord it was written for.
#:
#: ``work_unit.citations.delivery`` is admitted although it is NOT reachable
#: here today — this door's reduction cannot fail, so only the by-slug door
#: still emits ``delivery_error``, and there on a 200 rather than a 5xx. It is
#: coord's name for a failure ABOUT THESE ROWS, so a coord that grew that arm
#: here would be answering about the sub-resource. Admitting it widens nothing:
#: this set only ever subtracts from an exception that already exists.
_CITATION_ANSWERING_OPS = frozenset(
    {"work_unit.citations.read", "work_unit.citations.delivery"}
)


@dataclass(frozen=True, slots=True)
class _CoordAnswered:
    """One hop's carve-out: which 5xx are *coord answering* about its subject.

    ONE value rather than two keyword arguments, and that is the whole reason
    the type exists. The carve-out has two halves — the ``(status, error code)``
    pairs, and the ``op`` tokens that keep them — and they are not independent.
    The codes ALONE are precisely what this module granted BEFORE the op test,
    which is to say the over-granting the op test was written to remove: coord
    writes ``db_error`` at every narrowed door, so a hop admitting the code and
    not the token inherits every other door's 500 as an answer about its own
    subject.

    Handing those to a call site as two optional parameters makes that
    regression an OMISSION rather than a decision, and a silent one — the
    symptom is ``coord_available: true`` reported through a fleet-wide outage,
    not an exception, and nothing in this module's own suite would go red. It
    is the same failure shape ``actor_kind`` is REQUIRED for on
    :class:`_CoordProbe` and :func:`_soft_tenant_id`: *a default would quietly
    hand the next call site the arm it forgot to ask for*. A constructor that
    demands both halves leaves only the carve-out AS A WHOLE forgettable, and
    omitting that is the safe direction — an unguarded hop trips.
    """

    #: ``{status: {coord error code, …}}``. Pairs, not a flat set of codes, so
    #: an unexpected pairing fails CLOSED — see :data:`_CITATION_ANSWERED`.
    codes: Mapping[int, frozenset[str]]
    #: The ``op`` tokens that keep the pairing. Used only to REFUSE it, never
    #: to grant it — see :data:`_CITATION_ANSWERING_OPS`.
    ops: frozenset[str]


#: The ``(status, coord error code)`` pairs that mean *coord answered about the
#: citations sub-resource*, rather than *coord is unreachable* — together with
#: the ``op`` tokens that keep that reading (:data:`_CITATION_ANSWERING_OPS`),
#: because the two halves are one decision and passing either without the
#: other is the pre-op-test over-granting (:class:`_CoordAnswered`). Passed
#: ONLY on the citations hop (:meth:`_CoordProbe.link_for`), so the presence
#: hop keeps its unguarded reading — see :func:`_is_transport_failure` for why
#: that asymmetry is what makes the carve-out safe.
#:
#: Pairs rather than a flat set of codes: coord answers the surface-unavailable
#: code with 503 and ``db_error`` with 500, and pinning each code to the status
#: coord actually uses fails CLOSED — an unexpected pairing keeps today's
#: tripping behaviour rather than inheriting the carve-out.
_CITATION_ANSWERED = _CoordAnswered(
    codes={
        503: frozenset({_CITATION_SURFACE_UNAVAILABLE}),
        500: frozenset({_COORD_DB_ERROR}),
    },
    ops=_CITATION_ANSWERING_OPS,
)


def _detail_text(detail: object) -> str:
    """coord's response body as text, however ``_proxy_coord_get`` wrapped it.

    That helper raises ``HTTPException(status_code=resp.status_code,
    detail=resp.text)``, so the body is already in hand — but its own transport
    mapping raises a plain string instead, and a caller must not have to know
    which.
    """
    if isinstance(detail, str):
        return detail
    return str(detail)


def _parse_error_body(body: str) -> object | None:
    """coord's error body as JSON, or ``None`` when it is not JSON at all.

    An infrastructure 503 is an HTML page from a load balancer or a plain-text
    line from the proxy's own transport mapping; coord's own errors are JSON
    objects. Which of the two this is decides BOTH how the status is classified
    (:func:`_is_transport_failure`) and how much of the body may be echoed
    (:func:`_safe_body_excerpt`), so it is parsed ONCE here and the result
    handed to both — two parses could disagree.
    """
    try:
        parsed: object = json.loads(body)
    except (ValueError, TypeError):
        return None
    return parsed


def _coord_error_field(parsed: object) -> str | None:
    """coord's own error CODE — the ``error`` field of a JSON error body.

    It is matched by EQUALITY wherever it decides control flow. A substring
    test against the whole body would also fire on a body that merely QUOTES
    the code — a coord 500 whose Postgres error text names the failing query,
    say — and the one thing the 503 carve-out must never do is read an
    infrastructure failure as coord answering.
    """
    if isinstance(parsed, dict):
        error = parsed.get("error")
        if isinstance(error, str) and error:
            return error
    return None


def _coord_error_code(parsed: object) -> str | None:
    """The Postgres SQLSTATE coord attached, from either place it puts it.

    Both of coord's CURRENT bodies put it at the TOP level: the hand-rolled
    ``citation_surface_unavailable`` body, and — since the crate-wide sweep —
    ``PgErrorContext::to_safe_body(op)``, which chose the ``pg_code`` spelling
    precisely because this function is the only structural reader of coord
    error bodies that exists and looks in exactly two places.

    ``pg.code`` is the LEGACY one. The wide ``to_body()`` nested it there, and
    that constructor is ``#[cfg(test)]`` on coord's ``main`` today — it has no
    production caller left. It is still read for the same reason the two-hop
    citation fallback is still taken: landing is a fact about coord's ``main``,
    while this read runs against whatever coord actually answered — a
    deployment mid-roll, a pinned environment, a local coord.

    Either way the SQLSTATE is the field that tells an operator whether to wait
    for a migration (``42P01``) or to page someone.
    """
    if not isinstance(parsed, dict):
        return None
    code = parsed.get("pg_code")
    if isinstance(code, str) and code:
        return code
    pg = parsed.get("pg")
    if isinstance(pg, dict):
        nested = pg.get("code")
        if isinstance(nested, str) and nested:
            return nested
    return None


def _coord_error_op(parsed: object) -> str | None:
    """WHICH coord read failed — the ``op`` token of a safe error body.

    coord narrowed every production error body onto
    ``PgErrorContext::to_safe_body(op)``, which emits
    ``{error, pg_code, op}`` (plus the schema identifiers PG named). ``op`` is
    the operation that broke, drawn from a CLOSED set of compile-time literals
    (``SafeOp``, whose ``ALL`` is exhaustiveness-checked in coord's own tests
    precisely because "a free-text token is a disclosure surface").

    It is read because on one live arm it is the ONLY diagnostic left. When the
    failure never reached Postgres — a pool timeout, a connection refused —
    there is no SQLSTATE to attach and coord spells that ``pg_code: null``
    deliberately. Without this field the whole reason line an operator gets is
    ``db_error``: true, and useless. With it, ``work_unit.citations.read`` and
    ``work_unit.read`` are distinguishable, which is the difference between
    "the citation join is sick" and "the by-slug read is sick" — and that is
    the whole decision this line exists to inform.

    Same admission test as :func:`_coord_error_field` and
    :func:`_coord_error_code`, and for the same reason: it is a STRUCTURED
    identifier, not free text out of another service's database. The
    :data:`_REASON_MAX_CHARS` cap still applies to the rendered line, because
    what makes a whitelist safe is naming the field — never trusting its
    length.

    Deliberately NOT read: ``pg_constraint`` / ``pg_table`` / ``pg_column``.
    coord judges them safe to EMIT and it is right — they are schema, not row
    values — but this boundary is stricter than coord's by choice, and it may
    be: nothing on this side needs a constraint name to act. The point of a
    whitelist is that a field crosses because it was named, so a field coord
    added is not admitted merely by being safe.
    """
    if not isinstance(parsed, dict):
        return None
    op = parsed.get("op")
    if isinstance(op, str) and op:
        return op
    return None


def _safe_body_excerpt(body: str, parsed: object) -> str:
    """What of coord's error body may ride out in ``unavailable_reason``.

    A WHITELIST, not a redaction: the ``error`` code, coord's ``op`` token and
    the SQLSTATE, and nothing else. Never the body, never an excerpt of it.

    ``unavailable_reason`` is returned to THIS api's caller, and — because the
    page-wide circuit stores the first tripping reason and repeats it on every
    remaining row (:meth:`_CoordProbe._trip`) — it is returned STICKILY, on
    rows that never talked to coord at all. coord's wide ``pg_error.to_body()``
    carries the full anyhow chain plus structured Postgres fields, and
    ``pg.detail`` routinely contains ROW VALUES (``Key (tenant_id)=(…) is not
    present in table …``), constraint names and table names — the shape a coord
    predating the crate-wide narrowing still answers with. Capping such a
    body at N characters does not make it safe — the row value is in the first
    N — so the fix is to name the fields that may cross rather than to trim the
    ones that may not.

    Those three identifiers are enough to act on: they separate "wait for the
    migration" (``42P01``) from "page someone", which is the whole decision an
    operator makes here, and ``op`` says which read to look at — the one thing
    left when the failure never reached Postgres and coord answers
    ``pg_code: null`` (see :func:`_coord_error_op`). The rest of the body is in
    coord's own logs.

    A body that does not parse as JSON is not a coord error object at all, and
    it has no identifiers to lift — so it is DESCRIBED (its size) rather than
    echoed. An ALB's HTML page carries nothing an operator needs that the 502
    or 503 beside it does not already say.

    The whitelist is still not a LENGTH bound, and it must not be mistaken for
    one: ``error`` is a coord-authored string, not a closed set of short codes
    (see :data:`_REASON_MAX_CHARS`), so what the whitelist admits is capped by
    :func:`_cap_reason` as well as filtered. Capping is not what makes the line
    safe — naming the fields is — but an unbounded whitelisted field would
    still let a whole Postgres chain ride out stickily on every row.
    """
    if parsed is not None:
        identifiers = [
            part
            for part in (
                _coord_error_field(parsed),
                _coord_error_op(parsed),
                _coord_error_code(parsed),
            )
            if part
        ]
        if identifiers:
            return _cap_reason(": ".join(identifiers))
        # JSON, but with nothing this read recognises as an identifier. Naming
        # the FIELDS beats both silence (which loses the only breadcrumb) and
        # dumping a body whose fields are unknown to this read — unknown fields
        # are exactly the ones that might carry values. Names are schema.
        if isinstance(parsed, dict):
            keys = ", ".join(sorted(str(key) for key in parsed)[:6]) or "none"
            return _cap_reason(f"unrecognised coord error body (keys: {keys})")
        return f"unrecognised coord error body ({type(parsed).__name__})"

    stripped = body.strip()
    if not stripped:
        return ""
    return f"non-JSON body ({len(stripped)} bytes)"


def _is_transport_failure(
    http_status: int,
    *,
    body_error: str | None = None,
    body_op: str | None = None,
    answered: _CoordAnswered | None = None,
) -> bool:
    """Is this status evidence that COORD ITSELF is unreachable/broken?

    Only 5xx qualifies, and that covers both sources: the proxy's own
    transport mapping (``httpx.ConnectError`` → 502,
    ``httpx.TimeoutException`` → 504, in ``operations._proxy_coord_get``) and
    coord answering with a server error of its own.

    A 4xx is deliberately NOT a transport failure. 401/403 is coord's auth
    layer rejecting the forwarded credential for that route, 404 is "no such
    work unit", 405 is "wrong method for this path" — each is coord
    *answering about one route*, and none of them predicts anything about the
    next slug's read. Tripping a page-wide circuit on them is how
    ``coord_available`` ended up false on every request.

    ``answered`` — the ONE exception, and it is granted on the BODY, not on
    the status. Its ``codes`` map a status to the coord error codes that, AT
    that status, mean coord answered about the sub-resource being read:

    * ``503`` + ``citation_surface_unavailable`` — the unit is yours and the
      relation backing the citation join is absent (a pre-migration window).
    * ``500`` + ``db_error`` — coord caught a Postgres failure on THIS slug's
      citation SELECT and rendered it itself: today through
      ``to_safe_body(SafeOp::WorkUnitCitationsRead)``, on a coord predating the
      narrowing through the wide ``pg_error::to_body()``. The pairing is keyed
      on the ``error`` code, which is ``db_error`` in BOTH — so the carve-out
      came through the narrowing untouched (see :data:`_COORD_DB_ERROR`).

    ``answered.ops`` NARROWS that exception and can only ever refuse it,
    because the ``error`` code above is no longer able to name a door: coord
    writes ``db_error`` for every failed query it renders, and only ``op`` says
    which read broke. A body naming an operation outside the set is coord
    answering about something that is not this sub-resource, so it keeps its
    ordinary transport reading and trips; a body carrying NO ``op`` is granted
    the carve-out exactly as before. :data:`_CITATION_ANSWERING_OPS` carries the
    full reasoning and the deploy-direction argument for it.

    The two arrive as ONE value rather than two parameters, and that is a
    property of the classifier and not a convenience: the codes without the ops
    ARE the reading this narrowing removed, so :class:`_CoordAnswered` exists so
    that a caller cannot ask for it by forgetting an argument.

    Both are the same class as the 401/403/405 above, one status band up: coord
    answering *about one sub-resource*. Each must land as a per-slug
    ``unavailable`` and must NOT trip the page-wide circuit, or one bad slug
    blanks the work-unit half of every remaining row — rows whose own presence
    hop already succeeded — and reports the whole of coord as down.

    The 500 arm is also what makes the two principals agree. The SAME coord
    fault reaches a DEVICE caller as ``200`` + ``citations_error`` (coord's
    agent by-slug ``Err`` arm inlines it), i.e. already per-slug with
    ``coord_available`` untouched. Without this arm the operator page collapses
    where the device page degrades one row — one coord fault, two materially
    different pages.

    **How "coord answered 500" is told apart from "something between us
    returned 500", and where that distinction is imperfect.** There is no
    header or hop counter that proves provenance, so this rests on two pieces
    of evidence — and they are NOT of equal strength:

    1. *The body is one coord itself emits.* ``body_error`` is the ``error``
       field lifted out of a PARSED JSON object (:func:`_coord_error_field`),
       and it must EQUAL a code in the set for that status. Not contain it: a
       substring test over the raw body also passes for a body that merely
       QUOTES the code — coord's own Postgres error text naming the failing
       query is enough — and "the body mentions this string" is not the claim
       "coord declared this error". Everything that sits between this service
       and coord fails that test by construction: an ALB emits an HTML page, a
       proxy emits a plain-text line, and ``_proxy_coord_get``'s own transport
       mapping raises a bare string at 502/504. None parse to an object with an
       ``error`` field, so none can match.
    2. *An unguarded presence PHASE runs first* — the WEAKER item, and it is a
       phase, not a concurrent canary. ``answered`` is passed only on the
       citations hop, which is never reached until this slug's
       ``{base}/{slug}`` returned 200. The fan-out serialises the two harder
       than that: :meth:`_CoordProbe._get` acquires ``self._gate`` once per
       hop, and asyncio's semaphore wakes waiters FIFO, so every hop-2 acquire
       queues behind every remaining hop-1 acquire — EVERY presence hop of a
       page precedes EVERY citations hop. A coord-wide fault already underway
       when the page starts therefore fails in the unguarded phase and trips
       there.

       Where that stops holding, stated plainly: the guarded hops are a
       contiguous window at the END of a page's coord traffic, up to
       ``ceil(N / _COORD_FANOUT) × RTT`` after the last unguarded read. A
       coord-wide fault that BEGINS inside that window lands only on guarded
       hops, each answers a typed ``500 db_error``, none trips, and
       ``coord_available`` reports ``true`` through a real outage until the
       next request. So "coord's database just served a query for this request"
       is true but temporally weak, and item (1) plus the device-parity
       argument above — not this one — is what the carve-out rests on. What
       this item does still buy: an untyped 5xx from a deploy, an ECS rotation
       or an ALB target drain declares no error, yields ``None``, and trips
       wherever it lands, guarded window included.

    What this cannot rule out, and it is more than a corner case: ``db_error``
    is coord's GENERIC renderer for every failed query (``pg_error::opaque()``
    included), so the code itself does not separate per-slug from fleet-wide.
    Two known occupants of that bucket. A pool exhausted mid-page — transient,
    and it lands in the window described above. And a MISSING COLUMN
    (``42703``) on the citation relations: coord maps only ``42P01`` to
    ``SurfaceUnavailable``, so a 42703 falls through to ``500 db_error`` for
    EVERY slug, for the whole length of a deploy-ordering window. Read
    per-slug, that costs ``2N`` coord round-trips per request instead of
    ``N+1`` and a trip, and leaves ``coord_available`` true throughout.

    ``answered.ops`` does NOT rescue those two, and it is worth being exact
    about which axis it narrows. Both of them ARE the citation read failing —
    coord's citation-500 handler renders them, so both arrive naming
    ``work_unit.citations.read`` — and both are fleet-wide anyway. The op test
    separates WHICH DOOR answered, not per-slug from fleet-wide WITHIN one
    door, so the paragraph above stands unchanged for the operations it names.
    What it removes is a different, wider bucket the ``error`` field alone
    could not keep out: every OTHER narrowed door in coord writing the same
    ``db_error`` at the same 500.

    That is the deliberate trade, and it is a trade rather than a clean win.
    The alternative is today's behaviour: ONE transient per-slug PG error
    blanks a whole page of otherwise-good rows and repeats one row's reason
    across all of them. That is both more likely and strictly less honest, and
    a fleet-wide fault stays legible either way — every row reads
    ``unavailable`` carrying ``db_error`` plus its own SQLSTATE, which is more
    diagnostic than a single flag, just less conspicuous.

    Scope worth knowing: this arm only ever fires on a hop no caller already
    short-circuited. A device caller never reaches the citations hop at all —
    the agent by-slug read inlines them — and coord's operator opt-in has since
    LANDED (``?with_citations=true``, ``_CoordProbe._presence_params``), so an
    operator page reaching this arm means the coord it talked to did not honour
    the parameter. So the carve-out is insurance rather than steady-state
    behaviour.

    That is not a reason to delete it, and "landed" is not "everywhere":
    landing is a fact about coord's ``main``, while this arm fires against
    whatever coord actually answered — a deployment mid-roll, a pinned
    environment, a local coord. The window it covers is exactly the one where
    this service is ahead of the coord in front of it.
    """
    if answered is not None and body_error is not None:
        declared = answered.codes.get(http_status)
        if declared is not None and body_error in declared:
            # ``op`` only ever REFUSES. Absent, the carve-out is granted as it
            # always was (a coord predating the sweep, and the hand-rolled 503
            # on every coord); present and foreign, coord is answering about
            # another operation and this falls through to the 5xx reading.
            #
            # There is no "codes but no ops" arm to write, and that is the
            # point of :class:`_CoordAnswered`: a carve-out that granted every
            # token would be the pre-op-test behaviour, so it is not a state a
            # call site can reach by omission.
            if body_op is None or body_op in answered.ops:
                return False
    return http_status >= 500


def _coord_datetime(raw: object) -> datetime | None:
    """Parse one RFC 3339 timestamp out of coord's JSON, or ``None``.

    coord serialises ``DateTime<Utc>``, so the ``Z`` suffix is the normal
    shape and :meth:`datetime.fromisoformat` has accepted it since 3.11. A
    value that does not parse is treated as ABSENT rather than raised on: this
    is a projection of another service's payload, and one unreadable timestamp
    must not 500 a read whose whole job is to survive coord's weather.

    Anything returned is tz-aware, because the candidate ordering compares it
    against ``timestamptz`` columns.
    """
    if not isinstance(raw, str) or not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _coord_uuid(raw: object) -> UUID | None:
    """Parse coord's ``work_units.id`` off a list row; ``None`` when absent or
    unparsable — treated like an unparsable ``created_at`` (the row cannot be
    placed in a stable page), never raised on."""
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return UUID(raw)
    except ValueError:
        return None


def _coord_candidate_unit(raw: object) -> crud.CandidateWorkUnit | None:
    """Project ONE row of coord's work-unit list onto the candidate arm.

    ``None`` means *this row is not a plan candidate*, and it is deliberately
    the only rejection channel — there are four reasons, and none of them is
    an error:

    * the row is not an object, or carries no usable ``slug``;
    * the slug is not plan-shaped (:func:`~app.crud.work_artifact.is_plan_shaped_slug`
      — date-slugged, and not one of coord's own ``shepherd-*`` merge
      escalations);
    * it carries no ``created_at`` or ``id`` this read can parse, leaving
      nothing to order it by;
    * its status reads as terminal.

    The terminal test is :func:`~app.crud.work_artifact.is_terminal_status` —
    the SAME ``normalize_status`` / ``TERMINAL_STATUSES`` pair the artifact arm
    uses, deliberately rather than a coord-specific vocabulary. coord's status
    column is as opaque as the library's and considerably wilder: 59 distinct
    strings on 2026-09-03, including ``d1``, ``fix``, ``all``, ``code``,
    ``phases`` and a backtick-quoted ``needs_rework``, with 492 rows holding
    the empty string. An unrecognised word counts as NOT-yet-terminal on both
    sides, which is the artifact half's own stated rule: an unknown word must
    not silently hide a plan.

    ``metadata`` is probed rather than assumed — it is free-form JSON coord
    writes from several producers — and only two keys are lifted:
    ``source_path`` (the plan file the unit was scanned from, and the only
    evidence this read has that a document exists at all) and ``repo``.
    """
    if not isinstance(raw, dict):
        return None
    slug = raw.get("slug")
    if not isinstance(slug, str) or not crud.is_plan_shaped_slug(slug):
        return None

    status = raw.get("status")
    status = status if isinstance(status, str) else ""
    if crud.is_terminal_status(status):
        return None

    created_at = _coord_datetime(raw.get("created_at"))
    unit_id = _coord_uuid(raw.get("id"))
    if created_at is None or unit_id is None:
        # The walk is keyed on ``(created_at, id)`` (``CANDIDATE_SORT_KEY``),
        # so a row missing either cannot be placed in a stable page at all.
        # coord's ``WorkUnitRow`` declares both non-optional.
        return None

    metadata = raw.get("metadata")
    metadata = metadata if isinstance(metadata, dict) else {}
    source_path = metadata.get("source_path")
    repo = metadata.get("repo")

    title = raw.get("title")
    return crud.CandidateWorkUnit(
        id=unit_id,
        slug=slug,
        status=status,
        title=title if isinstance(title, str) else None,
        source_path=source_path if isinstance(source_path, str) else None,
        repos=(repo,) if isinstance(repo, str) and repo else (),
        created_at=created_at,
        updated_at=_coord_datetime(raw.get("updated_at")) or created_at,
        # coord derives ``first_in_progress_at`` from its status history and
        # reports it ABSENT — not zero — when no transition was recorded, so
        # the fallback is spelled here. Display only (``age_days``).
        order_key=_coord_datetime(raw.get("first_in_progress_at")) or created_at,
    )


def _coord_unit_rows(payload: object) -> list[object] | None:
    """The ``work_units`` list out of coord's list envelope.

    ``None`` for a payload this read does not recognise — which must not be
    read as an empty population. coord answers
    ``{work_units, limit, offset}``; a body missing the key is a coord this
    read cannot parse, and reporting that as "no work units" is precisely the
    absence-is-zero mistake the module's invariant 5 forbids.
    """
    if not isinstance(payload, dict):
        return None
    rows = payload.get("work_units")
    if not isinstance(rows, list):
        return None
    return list(rows)


def _reconcile_work_unit(raw: object) -> crud.CandidateWorkUnit | None:
    """Project ONE row of coord's work-unit list onto the RECONCILIATION arm.

    :func:`_coord_candidate_unit`'s twin, and the difference between them is
    one rejection: this one keeps a unit whose status reads TERMINAL.

    That is not a relaxation, it is the point. ``/candidates`` answers "what
    still needs work?", so dropping a shipped unit is correct there.
    ``/reconciliation`` answers "does the record agree with reality?", and the
    plan's headline row — coord stored ``shipped``, the document still stamped
    ``draft``, the live delivery predicate reading ``shipped: false`` under an
    incomplete evidence read — is a TERMINAL unit. Reusing the candidate
    projection here would silently delete the finding from the denominator.

    Every other rejection is kept verbatim, because each is "this row is not a
    plan at all" rather than "this plan is done": a row that is not an object
    or carries no usable ``slug``; a slug that is not plan-shaped
    (:func:`~app.crud.work_artifact.is_plan_shaped_slug`); and a row with no
    parsable ``created_at``.
    """
    if not isinstance(raw, dict):
        return None
    slug = raw.get("slug")
    if not isinstance(slug, str) or not crud.is_plan_shaped_slug(slug):
        return None

    created_at = _coord_datetime(raw.get("created_at"))
    if created_at is None:
        return None

    status = raw.get("status")
    metadata = raw.get("metadata")
    metadata = metadata if isinstance(metadata, dict) else {}
    source_path = metadata.get("source_path")
    repo = metadata.get("repo")
    title = raw.get("title")
    return crud.CandidateWorkUnit(
        # Kept when absent: this walk keys on the STEM (``stem_position``).
        id=_coord_uuid(raw.get("id")),
        slug=slug,
        # OPAQUE, and the empty string is a REAL value here rather than a
        # missing one: coord accepted it silently (its Free transition tier)
        # and 410 units held it on 2026-09-03. The cascade has a member for
        # exactly that — ``UNKNOWN_UNIT_STATUS_EMPTY`` — so it must survive
        # the projection rather than being folded into "absent".
        status=status if isinstance(status, str) else "",
        title=title if isinstance(title, str) else None,
        source_path=source_path if isinstance(source_path, str) else None,
        repos=(repo,) if isinstance(repo, str) and repo else (),
        created_at=created_at,
        updated_at=_coord_datetime(raw.get("updated_at")) or created_at,
        order_key=_coord_datetime(raw.get("first_in_progress_at")) or created_at,
    )


@dataclass(frozen=True, slots=True)
class _ReconcileUnitExtras:
    """Axis-A annotations read off ONE coord list row, beside its projection.

    Kept out of :class:`~app.crud.work_artifact.CandidateWorkUnit` because only
    reconciliation reads them, and that type is the CRUD layer's shape for
    both candidate arms. Every field is coord's, forwarded; ``None`` is
    UNKNOWN throughout (see :class:`ReconciliationAxisA`).
    """

    status_class: ReconciliationStatusClass | None = None
    vet_state: str | None = None
    vet_checked_at: datetime | None = None
    live_sessions: list[ReconciliationLiveSession] | None = None


@dataclass(frozen=True, slots=True)
class _CoordUnitPage:
    """One page read of coord's work-unit list: :meth:`_CoordProbe._get`'s answer."""

    payload: object | None
    http_status: int | None
    error: str | None
    #: Set when the read failed at the transport. The walk trips the probe's
    #: circuit on it only if it CONSUMES this page.
    transport_failure: str | None
    elapsed_ms: float


@dataclass(frozen=True, slots=True)
class _CoordUnitWalk:
    """One walk of coord's work-unit list (:meth:`_CoordProbe._unit_rows`)."""

    #: The raw rows, de-duplicated on coord's ``id``; ``None`` when coord could
    #: not be read (UNKNOWN, never an empty population).
    rows: list[object] | None
    #: Why ``rows`` is ``None``; ``None`` whenever the walk read.
    reason: str | None = None
    custody_echoed: bool = False
    #: The walk hit :data:`_COORD_UNIT_MAX_PAGES` with coord still serving
    #: full pages: ``rows`` is a LOWER BOUND on the population.
    truncated: bool = False
    #: Wall-clock ms of each page read, in offset order.
    page_ms: tuple[float, ...] = ()


@dataclass(frozen=True, slots=True)
class _ReconcileUnits:
    """Axis A's population plus the per-slug annotations and the custody echo."""

    units: list[crud.CandidateWorkUnit]
    extras: dict[str, _ReconcileUnitExtras]
    #: ``None`` when custody was not requested; otherwise whether coord echoed
    #: ``resolve_session_names: true`` on every page read.
    custody_resolved: bool | None
    #: Whether the walk stopped at :data:`_COORD_UNIT_MAX_PAGES` with coord
    #: still serving full pages — the population is then a LOWER BOUND.
    truncated: bool = False
    #: Wall-clock ms of each page of the walk that built this population.
    page_ms: tuple[float, ...] = ()


def _coord_custody(raw: object) -> ReconciliationCustody | None:
    """coord's ``custody`` object for one live session, or ``None`` (UNKNOWN).

    Faithful to ``work_unit_custody.rs`` ``Custody::to_value``: ``sole``
    carries ``session_name`` (a ``null`` there is an UNNAMED session, kept as
    ``None``), ``declared`` carries ``session_id`` plus ``session_name`` (same
    null rule) for a row stamped with its declaring session, ``ambiguous``
    carries ``live_session_count``, ``unresolved`` carries nothing. A missing
    object, a state outside those four, an ``ambiguous`` with no integer count,
    or a ``declared`` whose ``session_id`` is not a valid UUID string is NOT
    coerced into one of them — it is ``None``, and the console renders it
    UNKNOWN.
    """
    if not isinstance(raw, dict):
        return None
    state = raw.get("state")
    if state == "sole":
        name = raw.get("session_name")
        return ReconciliationCustody(
            state="sole", session_name=name if isinstance(name, str) else None
        )
    if state == "declared":
        raw_id = raw.get("session_id")
        if not isinstance(raw_id, str):
            return None
        try:
            session_id = UUID(raw_id)
        except ValueError:
            return None
        name = raw.get("session_name")
        return ReconciliationCustody(
            state="declared",
            session_id=session_id,
            session_name=name if isinstance(name, str) else None,
        )
    if state == "ambiguous":
        count = raw.get("live_session_count")
        if isinstance(count, bool) or not isinstance(count, int):
            return None
        return ReconciliationCustody(state="ambiguous", live_session_count=count)
    if state == "unresolved":
        return ReconciliationCustody(state="unresolved")
    return None


def _coord_live_sessions(
    raw: object, *, custody_resolved: bool = True
) -> list[ReconciliationLiveSession] | None:
    """A unit row's ``live_sessions`` list, or ``None`` when it is UNKNOWN.

    coord attaches the key ONLY when the join was asked for and succeeded
    (``WorkUnitRow::live_sessions`` is ``skip_serializing_if = is_none``), so
    an absent key is UNKNOWN and ``[]`` is a real zero. A list holding any
    entry this read cannot parse (no string ``device_id``) is also ``None``
    rather than the parseable remainder: a partial list would undercount the
    sessions and read as a smaller, confident answer.

    ``custody_resolved=False`` keeps every session row but drops its
    ``custody`` to ``None``: when coord did not echo name resolution on EVERY
    page, no custody object in the response may read as resolved — the
    response-level ``custody_resolved: false`` is then true of every row.
    """
    if not isinstance(raw, list):
        return None
    sessions: list[ReconciliationLiveSession] = []
    for entry in raw:
        if not isinstance(entry, dict):
            return None
        device_id = entry.get("device_id")
        if not isinstance(device_id, str) or not device_id:
            return None
        topic = entry.get("correlation_topic")
        sessions.append(
            ReconciliationLiveSession(
                device_id=device_id,
                correlation_topic=topic if isinstance(topic, str) else None,
                updated_at=_coord_datetime(entry.get("updated_at")),
                expires_at=_coord_datetime(entry.get("expires_at")),
                custody=(
                    _coord_custody(entry.get("custody")) if custody_resolved else None
                ),
            )
        )
    return sessions


#: coord's five ``status_class`` words, read off the schema's own ``Literal``.
_STATUS_CLASSES: frozenset[str] = frozenset(get_args(ReconciliationStatusClass))


def _coord_status_class(raw: dict[str, object]) -> ReconciliationStatusClass | None:
    """coord's ``status_class`` for one list row, or ``None`` (UNKNOWN).

    Forwarded, never computed: coord's ``WorkUnitRow`` carries the class on
    every list row, derived by its own ``work_unit_status_class::classify``.
    A row with no ``status`` string, a missing ``status_class``, or a word
    outside the five is ``None`` — a coord that predates the field or a value
    this build does not know is UNKNOWN, never coerced into a confident class.
    """
    if not isinstance(raw.get("status"), str):
        return None
    status_class = raw.get("status_class")
    if isinstance(status_class, str) and status_class in _STATUS_CLASSES:
        return cast(ReconciliationStatusClass, status_class)
    return None


def _reconcile_unit_extras(
    raw: object, *, include_custody: bool, custody_resolved: bool = True
) -> _ReconcileUnitExtras:
    """The axis-A annotations on one raw coord list row.

    ``status_class`` is coord's own (:func:`_coord_status_class`).
    ``vet_state`` / ``vet_checked_at`` are on every list row coord serves
    (``WorkUnitRow``, filled by ``attach_vet_state``); a coord predating them,
    or a page whose freshness surface was unreadable, yields ``None``.
    ``live_sessions`` is read only when this request asked for custody — a key
    coord sent unasked would be another caller's concern, not this one's —
    and ``custody_resolved=False`` (coord did not echo name resolution on
    every page) nulls each session's ``custody`` while keeping the rows.
    """
    if not isinstance(raw, dict):
        return _ReconcileUnitExtras()
    vet_state = raw.get("vet_state")
    return _ReconcileUnitExtras(
        status_class=_coord_status_class(raw),
        vet_state=vet_state if isinstance(vet_state, str) else None,
        vet_checked_at=_coord_datetime(raw.get("vet_checked_at")),
        live_sessions=(
            _coord_live_sessions(
                raw.get("live_sessions"), custody_resolved=custody_resolved
            )
            if include_custody
            else None
        ),
    )


@dataclass(frozen=True, slots=True)
class _ReconcileDelivery:
    """Coord's answer about ONE stem, projected onto axis C.

    Built ONLY by :meth:`_CoordProbe.delivery_for`. Every field is coord's own
    — nothing here is derived on this side (D4).

    ``readable`` is the honesty flag: ``False`` means this read could not
    establish the verdict at all, and the row's axis C is then UNKNOWN with
    ``unreadable_reason`` naming why. ``unit_present`` distinguishes "coord
    answered 404 for this slug" (an observation) from "we could not ask".
    """

    unit_present: bool = False
    unit_status: str | None = None
    readable: bool = True
    shipped: bool | None = None
    evidence_complete: bool | None = None
    evidence_gaps: tuple[str, ...] = ()
    citation_count: int | None = None
    unreadable_reason: str | None = None


class _CoordProbe:
    """One page's coord reads, with a fail-fast circuit.

    A page of candidates can reference many work units. If coord is down, the
    FIRST transport failure is enough to know the rest will fail too — every
    subsequent slug is marked ``unavailable`` without paying another timeout.
    That keeps a coord outage costing one 5s timeout for the whole page
    instead of one per row, which is what makes "degrade gracefully" actually
    graceful.

    "Transport failure" is narrow on purpose (:func:`_is_transport_failure`):
    a per-route 4xx leaves the circuit closed, because it is coord answering,
    not coord being unreachable.

    ``degraded`` is sticky and is what the response's ``coord_available: false``
    reports.

    ``actor_kind`` picks WHICH of coord's two door tiers the reads go to, and
    it is not a preference — each tier rejects the other's credential. This
    probe forwards the caller's captured bearer verbatim
    (``_proxy_coord_get(..., forward_bearer=True)``), and that bearer is a
    Cognito user JWT for the operator page but the runner's coord DEVICE JWT
    for a request that arrived through ``mcp/plan_library.rs``. coord's
    ``/coord/work-units/...`` reads resolve their tenant from an
    ``OperatorContext`` and answer a device JWT with 403 ``tenant_not_resolved``;
    its ``/coord/agent-work-units/...`` twins lift the tenant from the verified
    device JWT and reject a Cognito bearer. Sending every caller to one tier is
    exactly why a runner-originated ``/candidates`` read reported
    ``unavailable`` for every linked row.

    The kind comes from the DEPENDENCY that authenticated the request
    (:class:`~app.api.deps.ActorPrincipal`), never from inspecting the token
    here: the dependency has already decided which arm answered, and a second
    guess in the probe could only drift from the first. Nor is it discovered by
    trying the operator door and falling back on 403 — a 403 is also what a
    genuine cross-tenant read returns, so that fallback would paper over a
    tenant-boundary error, and it doubles the round-trips on the hot path.

    It is REQUIRED rather than defaulted: a default would silently reinstate
    exactly this bug at the next call site that forgets the argument, and the
    failure mode is a quiet ``unavailable`` rather than an exception.
    """

    def __init__(self, tenant_id: UUID | None, *, actor_kind: ActorKind) -> None:
        self.tenant_id = tenant_id
        self.actor_kind: ActorKind = actor_kind
        #: The coord door tier this probe's reads go to. Both hops use it —
        #: the presence read is on the same operator/agent split as the
        #: citations read, so routing only the citations hop would leave a
        #: device caller reading ``work_unit_state: "unavailable"`` on every
        #: row: the same bug, one level up.
        self._coord_base = (
            "/coord/agent-work-units" if actor_kind == "device" else "/coord/work-units"
        )
        #: Query parameters for the PRESENCE hop. ``?with_citations=true``
        #: asks coord's OPERATOR by-slug door to embed the citations it
        #: otherwise omits, collapsing an operator page to ONE coord
        #: round-trip per slug instead of two — across up to 100 candidates a
        #: page. (Spelled ``true`` here and everywhere, for the reason set out
        #: at the end of this comment; the plan's own literal ``=1`` is the one
        #: thing about it that must NOT be copied.)
        #:
        #: Operator only, and not an oversight: the agent door already passes
        #: ``with_citations = true`` unconditionally, so the parameter would be
        #: pure noise there and the device request stays byte-identical to what
        #: it sends today.
        #:
        #: OPT-IN, never a contract. A coord that predates the parameter
        #: ignores an unknown query key and answers the same lean body — one
        #: carrying no ``citations`` key at all — so :meth:`_inline_citations`
        #: returns ``None`` and :meth:`link_for` makes the second hop exactly
        #: as it does today. That test is EXACT (a key is present or it is
        #: not), not a heuristic, which is what makes either deploy order of
        #: the two services safe and why the sub-resource fallback stays.
        #:
        #: **The VALUE is load-bearing — send ``true``, never ``1``.** coord
        #: has two query-parse conventions and they behave oppositely. The
        #: permissive one (``gate_routes.rs``'s ``exclude_orphans``) takes
        #: ``Option<String>`` and matches ``"1" | "true" | "yes" | "on"``. The
        #: strict one takes ``Option<bool>``, which axum deserializes through
        #: serde_urlencoded, whose ``bool`` is ``FromStr`` and accepts ONLY
        #: ``true``/``false`` — under it ``?with_citations=1`` fails the whole
        #: ``Query`` extractor with a **400**, and a 400 on the PRESENCE hop
        #: carries no ``answered`` carve-out, so every row on the page
        #: would read ``unavailable``: a blank page. ``true`` is truthy under
        #: BOTH, so this side stays correct whichever way coord's half is
        #: written. That matters because this service ships FIRST: the value
        #: is the one part of the contract web can pick unilaterally.
        self._presence_params: dict[str, str] | None = (
            None if actor_kind == "device" else {"with_citations": "true"}
        )
        self.degraded = False
        self.reason: str | None = None
        self._gate = asyncio.Semaphore(_COORD_FANOUT)
        self._client: httpx.AsyncClient | None = None

    async def __aenter__(self) -> Self:
        """Hold ONE coord connection pool for every read this probe makes.

        Optional: a probe used without ``async with`` works, and pays a new
        client (TLS context plus handshake) per read.
        """
        self._client = httpx.AsyncClient()
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        client, self._client = self._client, None
        if client is not None:
            await client.aclose()

    def _trip(self, reason: str) -> None:
        self.degraded = True
        if self.reason is None:
            self.reason = reason

    async def _get(
        self,
        path: str,
        *,
        params: dict[str, str] | None = None,
        answered: _CoordAnswered | None = None,
        on_transport_failure: Callable[[str], None] | None = None,
    ) -> tuple[object | None, int | None, str | None]:
        """``(payload, http_status, error)`` — never raises.

        ``http_status`` is coord's status when it answered with one (404 is a
        real answer: "no such work unit"); ``error`` is set when the call
        could not be completed at all.

        The circuit trips on TRANSPORT-CLASS failures only — see
        :func:`_is_transport_failure`. A 4xx is coord answering *about this
        route*, which says nothing about whether the next slug's read will
        work, and tripping on one made ``coord_available`` permanently false:
        against a coord that has not yet shipped the citation GET, a read
        there NEVER 404s — it 401/403s (the ``require_jwt`` layer in front of
        the ``post``/``delete`` registration rejects the forwarded bearer) or
        405s (method mismatch). That is the same reasoning :meth:`link_for`
        already applies to the citations hop itself ("absence of a route is
        not evidence of an absence of PRs"); the circuit obeys it too, or the
        one flag whose job is signalling a real coord outage can never do so.

        ``params`` rides the query string — ``_proxy_coord_get`` hands it to
        httpx, which does the encoding. It is how the presence hop opts in to
        coord's inline citations (see ``_presence_params``); the citations hop
        takes none.

        ``answered`` forwards to :func:`_is_transport_failure` and extends that
        same reading to the typed 5xx coord answers ON the citations
        sub-resource — ``503 citation_surface_unavailable`` when the relation is
        unreadable, ``500 db_error`` when that one slug's SELECT failed — but
        only when coord's own declared error code is in the body, so an untyped
        5xx from a load balancer still trips. It is passed on the citations hop
        ONLY: the presence hop stays unguarded on purpose, which is what keeps a
        coord-wide failure tripping (see :func:`_is_transport_failure`).

        Its ``ops`` half rides in the same value and can only narrow it, and
        rides there rather than beside it because the ``codes`` half alone is
        the over-granting the ``op`` test removed (:class:`_CoordAnswered`). The
        ``op`` token is lifted from the SAME parse (:func:`_coord_error_op`)
        that renders it into the reason line, so what the operator is shown and
        what the classifier acted on cannot disagree — one read of the body
        decides the classification, the reason and, now, which door the 5xx was
        about.

        ``on_transport_failure`` replaces the trip for a caller that reads
        speculatively and must decide later whether a failure counts
        (:meth:`_unit_rows`). Default ``None`` trips at once.

        The ``degraded`` short-circuit is checked INSIDE the semaphore, not
        before it. Checked outside, tasks 7+ of a fan-out have already passed
        it by the time they park in ``acquire``, so a trip could never
        actually shorten the page: 100 linked slugs against a hung coord cost
        ceil(100/6) × 5s ≈ 85s, holding the request-scoped session and six
        httpx connections the whole time. Inside, a trip is observed by every
        task still queued.
        """
        fail = on_transport_failure or self._trip
        async with self._gate:
            if self.degraded:
                return None, None, self.reason or "coord unavailable"
            try:
                payload = await _proxy_coord_get(
                    path,
                    params=params,
                    tenant_id=self.tenant_id,
                    forward_bearer=True,
                    client=self._client,
                )
            except HTTPException as exc:
                # coord's body is already in hand (``_proxy_coord_get`` puts
                # ``resp.text`` in ``detail``), and it is what separates a typed
                # answer from an infrastructure failure — so it decides the
                # classification AND supplies the reason, rather than the
                # status being discarded into a bare "coord returned 503".
                #
                # It is parsed once. Reading it and ECHOING it are separate
                # concerns and only the echo is dangerous: ``detail`` becomes
                # ``self.reason`` on a trip and is then repeated on every
                # remaining row of the page, so an excerpt of coord's error body
                # would egress another service's Postgres internals — row values
                # included — stickily, into this API's response. So the body
                # decides the classification in full, while only its whitelisted
                # identifiers cross into the reason
                # (:func:`_safe_body_excerpt`).
                body = _detail_text(exc.detail)
                parsed = _parse_error_body(body)
                detail = f"coord returned {exc.status_code}"
                excerpt = _safe_body_excerpt(body, parsed)
                if excerpt:
                    detail = f"{detail}: {excerpt}"
                if _is_transport_failure(
                    exc.status_code,
                    body_error=_coord_error_field(parsed),
                    body_op=_coord_error_op(parsed),
                    answered=answered,
                ):
                    fail(detail)
                return None, exc.status_code, detail
            except Exception as exc:  # noqa: BLE001 — degrade, never 500
                detail = f"coord read failed: {exc}"
                fail(detail)
                return None, None, detail
        return payload, 200, None

    async def candidate_units(
        self,
    ) -> tuple[list[crud.CandidateWorkUnit] | None, str | None, bool]:
        """coord's whole plan-shaped, non-terminal work-unit population.

        The OTHER half of the candidate population, and the reason this plan
        exists: ``agent.work_artifacts`` holds only the plans whose BODY was
        synced (18 on 2026-09-03, against 635 non-terminal date-slugged work
        units), and the body sync is opt-in and off by default. Selection asks
        *which plan still needs work?*, which is answered by fields the
        operational layer owns, so the population is read from there too.

        Returns ``(units, reason, truncated)``. ``units is None`` means coord
        could not be read and the caller must degrade to the artifact-only
        population — **UNKNOWN, never an empty population**; ``reason`` then
        says what happened, in the same whitelisted form the per-row
        ``unavailable_reason`` carries. ``truncated`` is :meth:`_unit_rows`'
        page-cap flag, and the route DISCLOSES it on the wire.

        ONE read per page, not one per row. It is paged to exhaustion against
        coord's own cap (:data:`_COORD_UNIT_PAGE_LIMIT`), filtered
        SERVER-side on ``exclude_slug_prefix`` — it has to be, because the
        list is ``updated_at DESC`` under a page cap and coord's 839
        ``shepherd-*`` rows share an ``updated_at``, so a client-side filter
        over one page can see almost nothing else. Every field a work-unit-only
        candidate needs arrives here, so those rows never round-trip to coord
        again: widening the population must not multiply the per-slug fan-out,
        which stays bounded by the PAGE (:data:`_COORD_FANOUT` over at most
        ``limit`` artifact-backed slugs) exactly as it was before.

        The read goes through :meth:`_get`, so a transport failure trips the
        page-wide circuit here — before any per-slug read pays its own
        timeout — and ``coord_available`` reports it. A 4xx does not trip
        (coord answering is not coord being down), which is why the population
        state is reported as its own flag rather than inferred from
        ``coord_available``: a 403 on this door would otherwise degrade the
        population silently.

        A short page ends the paging: coord clamps ``limit`` itself and
        returns what it has, so fewer rows than asked for is the last page.
        """
        walk = await self._unit_rows()
        if walk.rows is None:
            return None, walk.reason, False
        units = [
            unit
            for raw in walk.rows
            if (unit := _coord_candidate_unit(raw)) is not None
        ]
        return units, None, walk.truncated

    async def _unit_rows(self, *, include_custody: bool = False) -> _CoordUnitWalk:
        """Coord's whole work-unit list, paged to exhaustion and UNPROJECTED.

        The paging half of :meth:`candidate_units`, lifted out because
        :meth:`reconciliation_units` needs the SAME read with a DIFFERENT
        projection — reconciliation must keep the terminal rows the candidate
        projection drops, since a plan coord stored as ``shipped`` while its
        document still says ``draft`` is that surface's headline finding.

        ``rows is None`` means coord could not be read — **UNKNOWN, never an
        empty population** — and ``reason`` says what happened, in the same
        whitelisted form the per-row ``unavailable_reason`` carries.

        **The walk is coord's, and so is its paging parameter.** coord's
        work-unit list pages by ``limit``/``offset`` over ``updated_at DESC,
        id DESC`` and has no keyset cursor (plan
        ``2026-09-05-every-bounded-read-is-a-page-that-reads-as-a-corpus`` D2
        lists that ``list_work_units`` offset as coord's own deletion). Until
        it serves one, a unit coord restamps mid-walk moves to the front and
        shifts the rows behind it across page boundaries. Pages therefore
        OVERLAP (:data:`_COORD_UNIT_PAGE_OVERLAP`) and rows are DE-DUPLICATED
        on coord's ``id``. Two gaps remain, which no client-side walk can see:
        the restamped unit itself may be skipped, and so may a boundary row if
        more units than the overlap are restamped during one walk. Web's own walks over this population are
        keyset (``CANDIDATE_SORT_KEY``), so nothing web serves pages by offset.

        A short page ends the paging: coord clamps ``limit`` itself and returns
        what it has, so fewer rows than asked for is the last page. Reaching
        :data:`_COORD_UNIT_MAX_PAGES` with coord still serving full pages is a
        TRUNCATED population: ``truncated`` is set and every route that reads
        this walk DISCLOSES it on the wire (``work_unit_population_state:
        "truncated"`` and a non-exact bound) — a log line is not a disclosure.

        ``include_custody`` forwards ``include_live_sessions=true`` and
        ``resolve_session_names=true`` so each row carries its
        ``live_sessions`` annotated with coord's ``custody`` object.
        ``custody_echoed`` is whether coord ECHOED ``resolve_session_names:
        true`` on EVERY page read — coord sets that echo only when it actually
        resolved names, so an older coord (or a page whose live-session join
        failed) reads ``False`` and its custody is UNKNOWN, never "no holder".
        It is ``False`` whenever ``include_custody`` was not asked for.

        **The first page is read alone, the rest in waves** of
        :data:`_COORD_FANOUT`. Most tenants fit in one page and pay one
        request; a large one pays round-trips proportional to waves, not
        pages. Pages are consumed in offset order and consumption stops at the
        first short one. A wave can read past the end of the list, and what
        happens to those unconsumed pages is not evidence about the walk: a
        transport failure trips the circuit only on a page that is consumed.
        """
        rows_all: list[object] = []
        seen_ids: set[str] = set()
        custody_echoed = include_custody
        page_ms: list[float] = []
        page_no = 0
        while page_no < _COORD_UNIT_MAX_PAGES:
            wave = (
                1
                if page_no == 0
                else min(_COORD_FANOUT, _COORD_UNIT_MAX_PAGES - page_no)
            )
            pages = await asyncio.gather(
                *(
                    self._unit_page(
                        (page_no + index) * _coord_unit_page_step(),
                        include_custody=include_custody,
                    )
                    for index in range(wave)
                )
            )
            page_no += wave
            page_ms.extend(page.elapsed_ms for page in pages)
            for page in pages:
                payload = page.payload
                if payload is None:
                    if page.transport_failure is not None:
                        self._trip(page.transport_failure)
                    return _CoordUnitWalk(
                        rows=None,
                        reason=page.error
                        or f"coord returned {page.http_status} for work units",
                    )
                rows = _coord_unit_rows(payload)
                if rows is None:
                    return _CoordUnitWalk(
                        rows=None,
                        reason=(
                            "coord's work-unit list carried no `work_units` array; "
                            "the candidate population could not be read"
                        ),
                    )
                if include_custody and not (
                    isinstance(payload, dict)
                    and payload.get("resolve_session_names") is True
                ):
                    custody_echoed = False
                for raw in rows:
                    raw_id = raw.get("id") if isinstance(raw, dict) else None
                    if isinstance(raw_id, str):
                        if raw_id in seen_ids:
                            continue
                        seen_ids.add(raw_id)
                    rows_all.append(raw)
                if len(rows) < _COORD_UNIT_PAGE_LIMIT:
                    return _CoordUnitWalk(
                        rows=rows_all,
                        custody_echoed=custody_echoed,
                        page_ms=tuple(page_ms),
                    )

        logger.warning(
            "plan_library.candidate_population_truncated",
            pages=_COORD_UNIT_MAX_PAGES,
            page_limit=_COORD_UNIT_PAGE_LIMIT,
            kept=len(rows_all),
            detail="coord's work-unit list did not terminate within the page cap; "
            "the population is disclosed as truncated on the wire",
        )
        return _CoordUnitWalk(
            rows=rows_all,
            custody_echoed=custody_echoed,
            truncated=True,
            page_ms=tuple(page_ms),
        )

    async def _unit_page(self, offset: int, *, include_custody: bool) -> _CoordUnitPage:
        """One page of coord's work-unit list, never tripping the circuit itself."""
        params = {
            "limit": str(_COORD_UNIT_PAGE_LIMIT),
            "offset": str(offset),
            "exclude_slug_prefix": crud.COORD_SHEPHERD_SLUG_PREFIX,
        }
        if include_custody:
            # ``true``, never ``1`` — see ``_presence_params`` for why the
            # value is the one coord's two flag grammars both accept.
            params["include_live_sessions"] = "true"
            params["resolve_session_names"] = "true"
        failures: list[str] = []
        begin = time.perf_counter()
        payload, http_status, error = await self._get(
            self._coord_base, params=params, on_transport_failure=failures.append
        )
        return _CoordUnitPage(
            payload=payload,
            http_status=http_status,
            error=error,
            transport_failure=failures[0] if failures else None,
            elapsed_ms=(time.perf_counter() - begin) * 1000,
        )

    async def reconciliation_units(
        self, *, include_custody: bool = False
    ) -> tuple[_ReconcileUnits | None, str | None]:
        """Axis A's population: coord's plan-shaped work units, ALL statuses.

        The same list read :meth:`candidate_units` makes, projected through
        :func:`_reconcile_work_unit` instead — which keeps the TERMINAL rows.
        That difference is the whole reason this method exists: selection asks
        "what still needs work?" and is right to drop a shipped unit;
        reconciliation asks "does the record agree?", and a unit coord stored
        as ``shipped`` beside a document still stamped ``draft`` is precisely
        the row the surface exists to find.

        ``None`` means coord could not be read, and axis A is then UNKNOWN for
        every row — never "coord holds no work units".

        Beside the projected units it carries, per slug, the axis-A
        annotations coord's list row already holds — ``vet_state`` /
        ``vet_checked_at`` and, under ``include_custody``, the
        ``live_sessions`` with their ``custody`` objects — read off the SAME
        raw row, so no second coord read is made for them.
        """
        walk = await self._unit_rows(include_custody=include_custody)
        if walk.rows is None:
            return None, walk.reason
        custody_echoed = walk.custody_echoed
        units: list[crud.CandidateWorkUnit] = []
        extras: dict[str, _ReconcileUnitExtras] = {}
        for raw in walk.rows:
            unit = _reconcile_work_unit(raw)
            if unit is None:
                continue
            units.append(unit)
            extras[unit.slug] = _reconcile_unit_extras(
                raw,
                include_custody=include_custody,
                # One page without coord's echo makes the whole read
                # unresolved: no custody object may survive from the pages
                # that did echo, or ``custody_resolved: false`` would be
                # contradicted row by row.
                custody_resolved=custody_echoed,
            )
        return (
            _ReconcileUnits(
                units=units,
                extras=extras,
                custody_resolved=custody_echoed if include_custody else None,
                truncated=walk.truncated,
                page_ms=walk.page_ms,
            ),
            None,
        )

    async def delivery_for(self, slug: str) -> _ReconcileDelivery:
        """Axis C for ONE stem: coord's DERIVED delivery verdict, forwarded.

        One hop — ``{base}/{slug}`` on the door tier the caller's credential
        opens, carrying ``?with_citations=true`` on the operator tier — because
        that is the body coord attaches ``delivery`` to
        (``by_slug_response``: ``delivery`` is derived from the citation read
        it already made, and the operator twin makes that read only when
        asked). There is no bulk delivery door and no delivery sub-resource, so
        this is the read, and it is why axis C is per-page (Phase 0.1).

        **Nothing here re-derives the verdict.** ``shipped``,
        ``evidence_complete`` and ``evidence_gaps`` are coord's own fields,
        forwarded verbatim; web deliberately does not reduce the citation rows
        itself (D4, and the ``ONE field name, ONE predicate, ONE place`` rule
        at :func:`_merged_is_degraded`). The citations are read only for their
        COUNT — the one input the cascade needs that the verdict does not
        carry.

        Every branch that cannot establish the verdict returns
        ``readable=False`` with a named reason, so the cascade classifies the
        row ``UNKNOWN_AXIS_UNREADABLE`` rather than reading a missing verdict
        as a negative one. That includes a ``delivery`` whose ``shipped`` or
        ``evidence_complete`` is not a bool: below an unread evidence flag,
        ``shipped`` is not an observation, and a silent ``None`` there would
        let the cascade fall through to an arm that reads it.
        """
        encoded = quote(slug, safe="")
        payload, http_status, error = await self._get(
            f"{self._coord_base}/{encoded}", params=self._presence_params
        )

        if http_status == 404:
            # The soft link dangles — coord answered, and its answer is "no
            # such work unit". There is nothing to derive a verdict from, and
            # that is an observation rather than a failure.
            return _ReconcileDelivery(unit_present=False, readable=True)
        if not isinstance(payload, dict):
            return _ReconcileDelivery(
                readable=False,
                unreadable_reason=(
                    error
                    or (
                        f"coord returned {http_status} with a body this read "
                        "does not recognise"
                    )
                ),
            )

        delivery_error = payload.get("delivery_error")
        delivery = payload.get("delivery")
        if delivery_error is not None:
            return _ReconcileDelivery(
                readable=False, unreadable_reason=_delivery_error_text(delivery_error)
            )
        if not isinstance(delivery, dict):
            # A coord predating the inline-delivery arm, or an operator door
            # that ignored ``?with_citations=true``. Absence is UNKNOWN: there
            # is no second door to ask, so the row's axis C stays unread.
            return _ReconcileDelivery(
                readable=False,
                unreadable_reason=(
                    "coord's by-slug body carried no `delivery` verdict and no "
                    "`delivery_error`; this coord does not serve the derived "
                    "delivery predicate on this door"
                ),
            )

        shipped = delivery.get("shipped")
        evidence_complete = delivery.get("evidence_complete")
        if not isinstance(shipped, bool) or not isinstance(evidence_complete, bool):
            return _ReconcileDelivery(
                readable=False,
                unreadable_reason=(
                    "coord's `delivery` verdict carried a non-boolean "
                    f"`shipped` ({type(shipped).__name__}) or "
                    f"`evidence_complete` ({type(evidence_complete).__name__}); "
                    "neither may be guessed"
                ),
            )

        raw_gaps = delivery.get("evidence_gaps")
        gaps = tuple(str(gap) for gap in raw_gaps) if isinstance(raw_gaps, list) else ()

        # The citation COUNT only. ``None`` where coord said the citation read
        # did not happen (or answered a shape this read does not recognise),
        # because a zero there would be indistinguishable from an observation
        # of zero — and the cascade's ``NO_CITATIONS_CAPTURED`` arm turns
        # exactly on that number.
        inline = self._inline_citations(payload)
        citation_count: int | None = None
        if inline is not None and inline[1] is None:
            citation_count = len(inline[0])

        raw_unit = payload.get("work_unit")
        raw_status = raw_unit.get("status") if isinstance(raw_unit, dict) else None
        return _ReconcileDelivery(
            unit_present=True,
            unit_status=raw_status if isinstance(raw_status, str) else None,
            readable=True,
            shipped=shipped,
            evidence_complete=evidence_complete,
            evidence_gaps=gaps,
            citation_count=citation_count,
        )

    @staticmethod
    def _inline_citations(payload: object) -> tuple[list[object], str | None] | None:
        """Citations coord already attached to the PRESENCE payload, if any.

        coord's AGENT by-slug read returns ``citations`` (and, when the read
        did not happen, ``citations_error``) inline unconditionally. Its
        operator twin keeps the dashboard payload lean by default and inlines
        them when ASKED — which is what ``?with_citations=true`` asks
        (``_presence_params``), and that arm has landed on coord's ``main``.
        So this is an opportunistic short-circuit, not a contract: ``None``
        means the payload carried no citation key at all, which is exactly
        what a coord PREDATING the parameter answers, and the caller must make
        the second hop.

        **Two clauses below are load-bearing, and both are pinned by
        ``TestInlineCitationErrorIsNeverAnEmptyList``.** Both principals take
        this arm against a coord carrying the opt-in, so this function is the
        ONLY thing standing between a ``42P01`` window and a page asserting "no
        PRs" for every candidate — the sub-resource's typed 503, which no
        caller could reach past by ignoring a field, is not in that path any
        more. The two:

        * The DETECTION must keep testing ``citations_error`` as well as
          ``citations``. Narrowed to ``citations`` alone it returns ``None``
          for a body that omits the value key, the caller makes a second hop,
          and a successful sub-resource read there overwrites a known failure
          with an observation of zero.
        * The ``citations_error`` READ must stay AHEAD of the list. Deleted,
          the empty list beside it is reported as an observation of zero.

        See D4 of
        ``2026-08-20-coord-work-unit-read-door-inline-citations-and-safe-error-bodies``.

        Otherwise ``(rows, error)``. A non-``None`` ``error`` means coord told
        us the read did not happen — ``citations_error`` sits beside an EMPTY
        list precisely so that list cannot be mistaken for an observation of
        zero, and flattening the two would destroy the one property this whole
        block exists to protect. The error field alone is enough to detect the
        block: coord's sibling ``delivery``/``delivery_error`` pair OMITS the
        value key entirely when the read failed, so keying only on ``citations``
        would miss the shape its own neighbour already uses.

        A ``citations`` that is present but is NOT a list is likewise an error,
        not an empty list. This method shape-sniffs by design, so the one thing
        it must never do with an unrecognised shape is report it as an
        observation of zero.
        """
        if not isinstance(payload, dict):
            return None
        if "citations" not in payload and "citations_error" not in payload:
            return None

        error = payload.get("citations_error")
        if error is not None:
            return [], _citation_error_text(error)

        raw = payload.get("citations")
        if not isinstance(raw, list):
            # Built here rather than routed through :func:`_citation_error_text`:
            # this sentence is OURS, not coord's body, so the whitelist that
            # function applies to another service's error object does not apply
            # — and the observed type is the whole diagnostic.
            return [], (
                "coord could not read citations: unrecognised_citations_shape: "
                f"coord returned `citations` as {type(raw).__name__}, not a list"
            )
        return list(raw), None

    async def link_for(self, slug: str) -> CandidateCoordLink:
        """Resolve one work-unit slug into its coord block.

        Two hops, both over coord's HTTP API, and both on the door tier the
        CALLER's credential can actually open (``self._coord_base`` —
        ``/coord/work-units`` for an operator, ``/coord/agent-work-units`` for
        a device; see the class docstring for why that is not a preference):

        1. ``{base}/{slug}`` — presence, carrying ``?with_citations=true`` on
           the operator tier (``_presence_params``). A coord that has the
           opt-in arm answers it by embedding the citations, and hop 2 never
           runs; one PREDATING it ignores the key and hop 2 runs as it always
           has. Both are live readings: the arm landed on coord's ``main``
           after this consumer shipped, so which one applies is a property of
           the coord actually answering. A 404 here is the NORMAL dangling
           case (the link is FK-less by design), and it also settles the PR
           question: citations hang off the work unit by a hard FK, so no unit
           really does mean no citations.
        2. ``{base}/{slug}/citations`` — the PR citations, with the live
           merged state coord's own ``shipped`` predicate reduces (coord
           projects each row to
           ``{repo, pr_number, merged, branch, cited_at, sources}``).

        Hop 2 is SKIPPED when hop 1 already answered it
        (:meth:`_inline_citations`). The agent by-slug read carries its
        citations inline unconditionally; the operator twin will do so when
        ASKED, which is what ``?with_citations=true`` asks for. So a page of
        EITHER
        principal pays one round-trip per slug instead of two against a coord
        that has the opt-in arm — and two against one that does not, because a
        coord ignoring the parameter answers a body with no ``citations`` key
        and the sub-resource hop below runs as it always has. That fallback is
        not vestigial — it is what this read runs on against any coord without
        the arm, and it is why the two services may deploy in either order.
        Gate (b) of ``TestOperatorPresenceHopAsksForTheCitationsInline``
        exercises it head-on rather than asserting it exists.

        One consequence worth knowing: a caller that SHORT-CIRCUITS never
        reaches the 5xx branch below, because BOTH conditions it covers — the
        citation relation unreadable, and this slug's citation SELECT failing —
        reach it as an inline ``citations_error`` on a ``200`` instead (coord's
        ``Err`` arm on the inline path). Both land on ``unavailable`` for that
        one slug, with ``coord_available`` untouched, and the 5xx branch exists
        to give the FALLBACK path the SAME reading of the SAME coord fault.

        The short-circuit is a deliberate trade, recorded as D4 of
        ``2026-08-20-coord-work-unit-read-door-inline-citations-and-safe-error-bodies``:
        the inline arm is a FLAG ON A 200 where the sub-resource is a typed
        STATUS CODE, so the operator path's honesty now rests on
        :meth:`_inline_citations` remembering to check ``citations_error``
        rather than on a status line no caller can ignore. Keying that method
        on ``citations`` alone would render every candidate ``available`` with
        an empty list right through a ``42P01`` window — the exact collapse
        this read exists to prevent. A test is a weaker guarantee than a status
        code; the one buying the difference back is
        ``TestInlineCitationErrorIsNeverAnEmptyList``, pinned on BOTH
        principals.

        coord's answers on the citations sub-resource map straight onto this
        block. ``200`` → ``available``, and an empty list there IS an
        observation of zero. ``404`` → the unit is not ours, or not there.
        A 5xx carrying one of coord's OWN declared error codes — ``503
        citation_surface_unavailable`` (the citation relation is unreadable) or
        ``500 db_error`` (this slug's SELECT failed and coord rendered the PG
        error itself) → ``unavailable`` for THIS slug and, deliberately,
        nothing at all about coord's health: coord answering about one
        sub-resource is coord answering, whichever 5xx it picks. An UNTYPED 5xx
        keeps its ordinary transport reading and still trips the circuit — and
        so does a TYPED one whose ``op`` names a read this hop did not ask for,
        because ``db_error`` is coord's code for every narrowed door and only
        ``op`` says which (:data:`_CITATION_ANSWERING_OPS`). A body carrying no
        ``op`` is a coord predating that field and is carved out unchanged. See
        :func:`_is_transport_failure`, which also records what the carve-out can
        and cannot establish.

        A successful read can still carry a caveat: ``merged_degraded_reason``
        says coord's ``merged`` predicate is running degraded, so a
        ``merged: false`` on those rows is UNKNOWN rather than "unmerged" — see
        :func:`_coord_pr`. Both hops honour it, off whichever payload carried
        the citations; the inline path must, because it is the ONLY path a
        device caller takes.

        Absence of a route, of permission, or of a readable relation is never
        evidence of an absence of PRs. Reporting an empty PR list in any of
        those cases would assert a fact this read has not established.

        Reading the citations out of coord's Postgres instead is NOT the
        workaround: the web→coord read boundary is closed and
        ``tests/test_coord_schema_boundary_guard.py`` enforces it.
        """
        encoded = quote(slug, safe="")
        payload, http_status, error = await self._get(
            f"{self._coord_base}/{encoded}", params=self._presence_params
        )

        if http_status == 404:
            return CandidateCoordLink(
                work_unit_slug=slug,
                work_unit_state="dangling",
                linked_prs_state="unlinked",
                unavailable_reason=None,
            )
        if payload is None:
            return CandidateCoordLink(
                work_unit_slug=slug,
                work_unit_state="unavailable",
                linked_prs_state="unavailable",
                unavailable_reason=error or "coord unavailable",
            )

        unit = payload.get("work_unit") if isinstance(payload, dict) else None
        unit = unit if isinstance(unit, dict) else {}
        link = CandidateCoordLink(
            work_unit_slug=slug,
            work_unit_state="linked",
            work_unit_status=(
                unit.get("status") if isinstance(unit.get("status"), str) else None
            ),
            work_unit_title=(
                unit.get("title") if isinstance(unit.get("title"), str) else None
            ),
        )

        inline = self._inline_citations(payload)
        if inline is not None:
            rows, inline_error = inline
            if inline_error is not None:
                link.linked_prs_state = "unavailable"
                link.unavailable_reason = inline_error
                return link
            link.linked_prs_state = "available"
            # Both coord doors carry ``merged_degraded_reason`` on the same
            # terms — same field name, same body, present only while the
            # predicate is degraded — so the caveat is read off THIS payload
            # exactly as the sub-resource branch reads it off its own. It has
            # to be: the inline path short-circuits hop 2, so a device caller
            # never reaches that branch, and it is the caller this read exists
            # to unbreak. ``merged: None`` on these rows means UNKNOWN, never
            # "unmerged" (:func:`_coord_pr`).
            #
            # ONE field name, ONE predicate, ONE place. The degradation is not
            # re-derived here from ``delivery.evidence_complete`` (which
            # over-fires on gaps that have nothing to do with the merged arm)
            # nor by matching prose in ``evidence_gaps`` (which couples this
            # read to coord's wording); a second implementation would drift
            # from coord's own.
            link.linked_prs = [
                _coord_pr(row, merged_is_degraded=_merged_is_degraded(payload))
                for row in rows
            ]
            return link

        cites, cite_status, cite_error = await self._get(
            f"{self._coord_base}/{encoded}/citations",
            # A 5xx whose body carries coord's OWN declared error code is an
            # answer about the citation relation — 503 when it is unreadable,
            # 500 when this slug's SELECT failed — not a verdict on coord's
            # reachability. An untyped 5xx is still an outage and still trips.
            #
            # …and, on a coord that names WHICH read failed, only when the read
            # it names is one this hop asked for. `db_error` is coord's generic
            # code since the crate-wide sweep, so the code alone no longer
            # identifies the door; the `op` token does. Absent ⇒ granted, so a
            # coord predating the sweep keeps today's behaviour exactly. The
            # two travel as ONE value so this call site cannot ask for the
            # first half and silently get the pre-op-test reading.
            answered=_CITATION_ANSWERED,
        )
        if cites is None:
            # Includes 401/403/404/405 and coord's typed 503/500 — absence of
            # a route, of permission to call it, of a readable citation
            # relation, or of a citation SELECT that survived is not evidence
            # of an absence of PRs. None of those trips the page-wide circuit;
            # see ``_is_transport_failure``.
            link.linked_prs_state = "unavailable"
            link.unavailable_reason = (
                cite_error or f"coord returned {cite_status} for citations"
            )
            return link

        sub = self._inline_citations(cites)
        if sub is not None and sub[1] is not None:
            # A forward guard, not a shape coord emits today: the sub-resource
            # answers 5xx rather than flagging a 200. But a body that says the
            # read did not happen still means it did not happen, whatever the
            # status line says — and the inline twin already uses this shape.
            link.linked_prs_state = "unavailable"
            link.unavailable_reason = sub[1]
            return link

        link.linked_prs_state = "available"
        link.linked_prs = [
            _coord_pr(row, merged_is_degraded=_merged_is_degraded(cites))
            for row in _citation_rows(cites)
        ]
        return link


@dataclass(frozen=True, slots=True)
class _PopulationRead:
    """One answer to "which work units does coord hold?", shareable by requests."""

    population: _ReconcileUnits | None
    #: Why ``population`` is ``None``; ``None`` whenever coord was read.
    reason: str | None
    #: The probe's circuit reason when the read tripped it, else ``None``.
    degraded_reason: str | None


_reconcile_units_cache: SingleFlightCache[tuple[str, ActorKind, bool], _PopulationRead]
_reconcile_units_cache = SingleFlightCache(
    ttl_seconds=_RECONCILE_UNITS_TTL_S, max_entries=_RECONCILE_UNITS_MAX_ENTRIES
)


async def _reconciliation_population(
    tenant_id: UUID | None, *, actor_kind: ActorKind, include_custody: bool
) -> tuple[_PopulationRead, float, bool]:
    """``(read, age_seconds, walked)`` — axis A's population, briefly cached.

    Keyed on :func:`forwarded_identity_digest`, i.e. on exactly the headers
    coord authorizes from, so one caller's population can never answer another
    tenant's request. A request with no captured bearer is never cached.

    A custody read is cached under its own key. It answers "who holds this plan
    now?", so a reader must date it by the age stated here, as the plans page
    does (``captureCustody``), not by when the answer arrived.

    Only a good read is kept. A failed one, or a custody read coord did not
    resolve, answers the requests already waiting on it and is retried by the
    next. ``walked`` is whether THIS request ran the walk.

    The walk runs on its own probe, not the request's: it is shared, so it must
    outlive a requester that disconnects.
    """
    walked = False

    async def _load() -> tuple[_PopulationRead, bool]:
        nonlocal walked
        walked = True
        async with _CoordProbe(tenant_id, actor_kind=actor_kind) as probe:
            population, reason = await probe.reconciliation_units(
                include_custody=include_custody
            )
        read = _PopulationRead(
            population=population,
            reason=reason,
            degraded_reason=(
                (probe.reason or "coord unavailable") if probe.degraded else None
            ),
        )
        cacheable = (
            population is not None
            and read.degraded_reason is None
            and population.custody_resolved is not False
        )
        return read, cacheable

    identity = forwarded_identity_digest()
    if identity is None:
        begin = time.monotonic()
        read, _ = await _load()
        return read, time.monotonic() - begin, True
    read, age = await _reconcile_units_cache.get_or_load(
        (identity, actor_kind, include_custody), _load
    )
    return read, age, walked


async def _coord_links(
    slugs: list[str], probe: _CoordProbe
) -> dict[str, CandidateCoordLink]:
    """Resolve every DISTINCT slug on the page concurrently."""
    if not slugs:
        return {}
    results = await asyncio.gather(*(probe.link_for(s) for s in slugs))
    return dict(zip(slugs, results, strict=True))


# ───────────────────── keyset cursors (bounded reads) ─────────────────────
#
# Plan ``2026-09-05-every-bounded-read-is-a-page-that-reads-as-a-corpus``
# Phase 4: every paged route here walks an IMMUTABLE key with the shared codec
# (``app.core.bounded_read``, byte-identical to Rust ``page.rs``) and states
# its bound in the generated ``BoundedReadMeta`` keys. ``offset`` is gone —
# deleted, not deprecated: an offset over a live corpus silently skips a row
# for every row removed ahead of the window.

#: Description shared by every route's ``cursor`` parameter.
_CURSOR_DESCRIPTION = (
    "The previous page's `next_cursor`, verbatim; omit for the first page. A "
    "token is bound to the filters it was minted under: replayed under other "
    "filters (or garbled) it is a 400 `cursor_malformed` naming `cursor`, "
    "never a silently different page."
)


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


# ───────────────────────────── reads ─────────────────────────────


@router.get(
    "",
    response_model=WorkArtifactListResponse,
    summary="List work artifacts (plans, prompts, reports, handoffs)",
)
async def list_work_artifacts(
    kind: str | None = Query(None, description="Exact artifact kind"),
    artifact_status: str | None = Query(
        None,
        alias="status",
        description="Exact match on the OPAQUE status text. Unknown values "
        "return an empty page — they are never rejected.",
    ),
    repo: str | None = Query(
        None, description="Matches the repos[] array or source_repo"
    ),
    q: str | None = Query(None, description="Full-text query over title+body"),
    since: datetime | None = Query(
        None, description="Only artifacts updated at/after this timestamp"
    ),
    work_unit_slug: str | None = Query(
        None,
        description="Soft link to a coord work unit. Not resolved; a slug "
        "with no matching work unit simply returns its artifacts. The "
        "scanner writes it for kind=plan only and a hand-POSTed row may "
        "carry none — for a by-stem lookup that must find the row whoever "
        "wrote it, use `slug`.",
    ),
    slug: str | None = Query(
        None,
        description="Exact match on the artifact's OWN slug — part of its "
        "identity, never null, written by every door (the scanner writes "
        "the file stem). Distinct from `work_unit_slug`, the nullable soft "
        "link; `q` does not search identifiers.",
    ),
    tenant_id: UUID | None = Query(
        None,
        description="Exact match on the coord tenant this artifact belongs "
        "to. NARROWS within your organization; it never widens access. "
        "Absent = today's behaviour (every tenant), which is NOT the same as "
        "`tenant_source=unknown` — see that filter.",
    ),
    tenant_source: ArtifactTenantSource | None = Query(
        None,
        description="Exact match on HOW the tenant was established "
        "(`declared`, `derived_repo`, `derived_sole_binding`, `ambiguous`, "
        "`unknown`). The door for the UNATTRIBUTED population, which a "
        "`tenant_id` filter cannot name because those rows carry a NULL "
        "tenant.",
    ),
    intent_ref: str | None = Query(
        None,
        description="Exact member of intent_refs[] — a served coord Intent "
        "citation such as success_metric/<name>. Not resolved; a citation "
        "no artifact carries simply returns an empty page.",
    ),
    spec_ref: str | None = Query(
        None,
        description="Exact match on a specification artifact's stable ID "
        "(e.g. REQ-0042). At most one row per organization.",
    ),
    cursor: str | None = Query(None, description=_CURSOR_DESCRIPTION),
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> WorkArtifactListResponse:
    """A filtered page, with the health of the corpus it came from.

    ``corpus_health`` (design decision D1 of
    ``2026-08-27-plan-corpus-read-path-is-dark``) rides on every page so that
    ``items: []`` is never the whole answer: ``plan_count: 0`` beside it says
    "the corpus holds no plans", which is a different sentence from "no such
    plan". Its ``capture`` block is ``/capture-health``'s census from the
    same query and builder, and its ``scan_roots`` block is
    ``GET /plan-library/scan-roots`` rendered by the same builder (two reads
    can still differ by when they happen):
    how far behind its default branch each device's scan source is, so a page
    drawn from a stale corpus can say so. Two extra reads per list call — one
    aggregate, and one over a table of one row per device inside a savepoint
    (four round trips in all).

    ``slug`` is a QUERY key, not a path segment: this adds no route, so the
    literal-before-pattern ordering below (``/divergent``, ``/capture-health``
    … declared before ``/{artifact_id}``) is untouched.

    **A keyset walk, newest captured first** (plan
    ``2026-09-05-every-bounded-read-is-a-page-that-reads-as-a-corpus``
    Phase 4). The page states its bound in the shared ``BoundedReadMeta``
    keys — ``total`` (exact, from this page's start), ``truncated`` and
    ``next_cursor``, which the next request passes back as ``cursor``. A
    ``?q=`` search is the same walk, so a search page that filled up says
    ``truncated: true`` and carries the cursor to the rest: a capped search
    page is never evidence that a plan is absent.
    """
    org_id = await _resolve_org_id(db, current_user)
    fingerprint = list_fingerprint(
        org_id,
        kind=kind,
        status=artifact_status,
        repo=repo,
        q=q,
        since=since,
        work_unit_slug=work_unit_slug,
        intent_ref=intent_ref,
        slug=slug,
        spec_ref=spec_ref,
        tenant_id=tenant_id,
        tenant_source=tenant_source,
    )
    after = fingerprint.decode_param(cursor, surface="GET /plan-library")
    rows, total = await crud.list_artifacts(
        db,
        org_id=org_id,
        kind=kind,
        status=artifact_status,
        repo=repo,
        q=q,
        since=since,
        work_unit_slug=work_unit_slug,
        intent_ref=intent_ref,
        slug=slug,
        spec_ref=spec_ref,
        after=after,
        tenant_id=tenant_id,
        tenant_source=tenant_source,
        limit=limit,
    )
    # BEFORE the items: each row's ``status_currency`` is a lookup into this
    # block's rendered scan-root rows, so it is read once and served as-is.
    corpus_health = await _load_corpus_health(db, org_id=org_id)
    inputs = status_currency_inputs(corpus_health.scan_roots)
    items = [_summary(r, _currency(r, inputs)) for r in rows]
    routing = await load_model_routing(db, org_id)
    meta = _walk_meta(
        shown=len(items),
        limit=limit,
        total=total,
        last=_artifact_position(rows[-1]) if rows else None,
        fingerprint=fingerprint,
    )
    return WorkArtifactListResponse(
        **meta.model_dump(),
        items=items,
        corpus_health=corpus_health,
        # Byte-identical on all three routes — one resolver, per organization.
        model_tiers=routing.tiers,
        model_selectors=dict(routing.selectors),
        model_selector_vocabulary=MODEL_SELECTOR_VOCABULARY,
    )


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


# NOTE: declared BEFORE ``/{artifact_id}`` so the literal path wins the match.
@router.get(
    "/divergent",
    response_model=DivergentResponse,
    summary="Artifacts that disagree — on content, or on kind",
)
async def list_divergent_artifacts(
    kind: str | None = Query(None, description="Restrict to one artifact kind"),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> DivergentResponse:
    """Two distinct forks, reported side by side.

    ``groups`` — same ``(kind, slug)``, different ``content_sha256``: the same
    document captured from two repos/checkouts that have drifted apart.

    ``kind_forks`` — same ``(slug, source_repo)``, different ``kind``: the
    class the kind-lock fix prevents, and the one the scan-safe upsert now
    refuses to resolve on its own (it 409s rather than pick a winner). Grouping
    by ``(kind, slug)`` structurally cannot see these, which is why they are
    reported separately rather than folded into ``groups``.

    ``contested_tenants`` — ONE row that two coord tenants both wrote,
    stamped ``tenant_source = "ambiguous"`` at the upsert that collided. Their
    plans fused onto one identity bucket because the corpus had no tenant axis
    and every route derives its scope from the operator's PERSONAL
    organization. Reported under its own key, never folded into ``groups``: a
    digest divergence is one document captured twice and is disposed of by
    picking a winner, while this is one row two tenants both claim (their
    copies may even be byte-identical) and picking a winner takes it from the
    other. Plan
    ``2026-09-22-the-plan-corpus-has-no-tenant-axis-...`` Phase 3; this is the
    measurement Phase 4's identity re-key is gated on.

    Note it is a ROW list and not a group list, and the reason is the whole
    shape of the defect: ``uq_work_artifacts_identity`` is unique over
    ``(organization, kind, slug, source_repo)``, so two tenants' copies of one
    stem cannot coexist as two rows to be grouped. They overwrite in turn. The
    collision is caught at the WRITE or not at all.

    ⚠️ **Read ``tenant_unattributed_count`` before reading an empty
    ``contested_tenants`` as clean.** A corpus not yet re-pushed under the
    Phase 2 write path is entirely ``unknown``: no write has asserted a tenant,
    so no write can have contested one, and the list is empty for want of DATA
    rather than for want of collisions — UNKNOWN, never a clean bill of health.
    ``contested_tenant_total`` is the unclipped count beside the clipped list,
    for the same reason: a truncation nobody is told about would defeat a
    report whose entire job is "an absence is not a verdict".

    ⚠️ **``declared`` names the tenant on the writing CREDENTIAL, not a proven
    owner of the plan.** A multi-bound device that pushes every plan under one
    default credential fuses its tenants' plans as ``declared`` and never
    contests a row. So an empty list with ``tenant_unattributed_count`` at 0
    is still not sufficient to open the Phase 4 re-key while such a pusher
    exists.

    ⚠️ **A latched row has no settling door yet.** Once ``ambiguous``, a row
    stays so: no write can clear it (a push from ONE of the contesting tenants
    is byte-indistinguishable from the push that raised the flag), and this
    change ships no ``PATCH .../tenant``. Settling a contest is a content
    judgement and lands with Phase 4's disposition work; until then the flag
    is a durable finding, which is what a gate needs it to be.
    """
    org_id = await _resolve_org_id(db, current_user)
    groups = await crud.find_divergent(db, org_id=org_id, kind=kind)
    forks = await crud.find_kind_forks(db, org_id=org_id)
    contested = await crud.find_contested_tenants(db, org_id=org_id, kind=kind)
    contested_total = await crud.count_contested_tenants(db, org_id=org_id, kind=kind)
    unattributed = await crud.count_unattributed_tenants(db, org_id=org_id, kind=kind)
    if kind is not None:
        forks = [f for f in forks if any(row.kind == kind for row in f[2])]

    return DivergentResponse(
        groups=[
            DivergentGroup(
                kind=g_kind,
                slug=g_slug,
                variant_count=len(variants),
                variants=[DivergentVariant.model_validate(v) for v in variants],
            )
            for g_kind, g_slug, variants in groups
        ],
        total=len(groups),
        kind_forks=[
            KindForkGroup(
                slug=f_slug,
                source_repo=f_repo,
                # Every row of a group is in one family (find_kind_forks
                # buckets by it), so the first row names it.
                family="spec" if crud.is_spec_kind(variants[0].kind) else "plan",
                kinds=sorted({row.kind for row in variants}),
                variant_count=len(variants),
                # Exactly one locked row is a fork the scanner can heal by
                # itself; anything else needs an operator to pick.
                resolvable=sum(1 for row in variants if row.kind_locked) == 1,
                variants=[DivergentVariant.model_validate(v) for v in variants],
            )
            for f_slug, f_repo, variants in forks
        ],
        kind_fork_total=len(forks),
        contested_tenants=[
            ContestedTenantRow.model_validate(row, from_attributes=True)
            for row in contested
        ],
        contested_tenant_total=contested_total,
        tenant_unattributed_count=unattributed,
    )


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


async def _request_started() -> float:
    """``perf_counter`` at the start of dependency resolution."""
    return time.perf_counter()


# NOTE: declared BEFORE ``/{artifact_id}`` so the literal path wins the match.
@router.get(
    "/reconciliation",
    response_model=ReconciliationResponse,
    summary="Does each plan's record agree with reality? (three-way reconciliation)",
)
async def reconcile_plan_status(
    request: Request,
    response: Response,
    # Declared before the auth dependency so it runs first: the ``auth_org``
    # stage then includes credential verification.
    started: float = Depends(_request_started),
    cursor: str | None = Query(None, description=_CURSOR_DESCRIPTION),
    limit: int = Query(25, ge=1, le=100),
    include_coord: bool = Query(
        True,
        description="Read coord's work-unit list (axis A) and its derived "
        "delivery verdict (axis C). Set false for a document-layer-only read, "
        "in which BOTH coord axes report UNKNOWN — never agreement.",
    ),
    q: str | None = Query(
        None,
        max_length=200,
        description="Narrow the stem population BEFORE paging. A stem matches "
        "when its slug contains `q` (case-insensitive, literal — `%` and `_` "
        "are not wildcards) OR one of its plan artifacts matches the list "
        "route's full-text arm over title and body (`-`, `_`, `/` read as word "
        "breaks). `total` and the facets then describe the FILTERED "
        "population, and the response echoes `q`.",
    ),
    include_custody: bool = Query(
        False,
        description="Ask coord for each unit's live sessions with their "
        "resolved custody (`include_live_sessions` + `resolve_session_names`), "
        "carried on axis A as `live_sessions` and `custody_resolved`.",
    ),
    db: AsyncSession = Depends(get_async_db),
    principal: ActorPrincipal = Depends(get_audit_actor_principal),
) -> ReconciliationResponse:
    """Three writers share one fact — "is this plan done?" — and none reads the others.

    * **axis A** — coord ``work_units.status``, the STORED column.
    * **axis B** — the plan document's status stamp. **Here that is the
      ARTIFACT STORE**, and every response says so in ``document_axis_source``.
    * **axis C** — coord's DERIVED ``delivery`` verdict
      (``{shipped, evidence_complete, evidence_gaps}``), re-derived per read
      and forwarded verbatim. Web never re-derives it (D4).

    The classification is a first-match-wins cascade of twelve members whose
    ORDER is part of the spec (D6), vendored from qontinui-dev-notes together
    with its test vectors and pinned by digest (D7). Two properties the order
    buys mechanically rather than by comment: ``EVIDENCE_INCOMPLETE`` precedes
    every arm that reads ``shipped``, and the two AGREE members are LAST, so no
    unreadable axis can fall through into agreement.

    **Read ``evidence_complete`` before ``shipped``.** When it is false,
    ``shipped: false`` means coord COULD NOT ESTABLISH delivery — UNKNOWN, not
    "undelivered". The two demand opposite responses.

    **What this surface's document axis cannot do.** ``agent.work_artifacts``
    is sparse (18 plan bodies against ~1500 addressable stems on 2026-09-03)
    and can be silently FROZEN: the runner's body sync is constructed only
    under ``QONTINUI_PLAN_LIBRARY_SYNC=1`` and gated again on the tenant's
    ``plan_capture`` dial, and a store frozen weeks ago looks identical to an
    empty one. A comparator that read that as agreement would manufacture
    fleet-wide FALSE AGREEMENT. So a stem with no artifact classifies UNKNOWN,
    never AGREE, ``document_axis_complete`` reports it at both row and response
    level, and the body is REFUSED if any such row carried another verdict. The
    git-side reconciler in qontinui-dev-notes is the primary surface precisely
    because its axis B is ``origin/main`` of the plans repo (D1).

    **Axis C is per-page, and the off-page rows are counted, not dropped.**
    Coord has no bulk delivery door; the per-unit read measured 0.145 s median
    / 0.192 s p95 over 1421 units, so a corpus-wide axis C is ~4.5 minutes and
    no request can pay it (Phase 0.1). Every row outside the returned page is
    classified ``UNKNOWN_AXIS_UNREADABLE`` with the reason naming axis C, and
    stays in the denominator. Page through the corpus to derive it row by row.

    **The facet block is the answer, not the item list** (D3): exhaustive
    facets INCLUDING the zeros, an explicit denominator that equals their sum,
    and ``corpus_complete`` with every blind spot named. "No rows of class X"
    is a stated fact here rather than an absence.

    This route WRITES NOTHING. It has no status write, no worker and no
    ``shipped`` write anywhere — ``shipped`` is derived, and a direct write is
    a ``422 status_is_derived`` on coord's side. Where the reconciler finds
    drift, the correction path is the existing ``plan-steward`` (D5).

    **``q`` narrows the population, not the page.** The stem population is
    coord units ∪ artifacts, so the list route's ``q`` cannot be applied as a
    single SQL predicate. It is applied with the SAME semantics in two halves
    before paging: the slug arm (:func:`~app.crud.work_artifact.stem_matches_q`,
    a literal case-insensitive substring of the stem) and the full-text arm
    over the stem's artifacts
    (:func:`~app.crud.work_artifact.plan_artifact_ids_matching_q`). A stem
    coord knows about but the artifact store does not is therefore matchable
    by slug only — there is no body for the full-text arm to read. Under
    ``q``, ``total``, every facet and every completeness count describe the
    FILTERED population; the response echoes ``q`` so a consumer can tell.

    **Axis A carries coord's per-unit annotations.** ``status_class``,
    ``vet_state`` and ``vet_checked_at`` are forwarded from coord's list row; under
    ``include_custody`` the unit's ``live_sessions`` arrive with coord's
    ``custody`` resolution, and ``custody_resolved`` says whether coord
    actually resolved them. Each absent value is UNKNOWN, never a default.

    Coord is reached over its HTTP API only; nothing here touches coord's
    Postgres (module invariant 4, enforced by
    ``tests/test_coord_schema_boundary_guard.py``).

    **The page is a keyset walk over the stems** (plan
    ``2026-09-05-every-bounded-read-is-a-page-that-reads-as-a-corpus``
    Phase 4): each stem's position is a pure function of the stem
    (:func:`~app.crud.work_artifact.stem_position` — its date prefix, then a
    uuid5 tiebreak), so a stem added or removed between two requests can no
    longer shift the window the way ``offset`` did. The facets still cover
    the WHOLE population on every page; ``facets.denominator`` is its size,
    and ``total`` counts the stems from this page's start.

    **Cost.** Coord's list is walked at most once per
    :data:`_RECONCILE_UNITS_TTL_S` per caller identity, and
    ``work_unit_population_age_s`` states how old the walk behind this answer
    is. Axis C is always read live. Full rows are built for the page only; the
    facets tally the rest (:func:`_tally_off_page`). Every response carries its
    per-stage timing in a ``Server-Timing`` header, and the same numbers go to
    the ``plan_library.reconciliation_timing`` log event. The document read and
    the coord walk run together, so those two stages overlap.
    """
    timer = StageTimer(started)
    current_user = principal.user
    org_id = await _resolve_org_id(db, current_user)
    timer.record("auth_org", timer.total_ms())
    fingerprint = reconciliation_fingerprint(org_id, include_coord=include_coord, q=q)
    after = fingerprint.decode_param(cursor, surface="GET /plan-library/reconciliation")

    # ── coord's work-unit list (axis A's population), whole ──
    #
    # Started before the document read and awaited after it: neither needs the
    # other. The tenant is resolved HERE, not in the task, because that is what
    # captures the caller's bearer, and a ContextVar set inside a task is
    # invisible to the axis-C reads below.
    tenant_id: UUID | None = None
    population_task: asyncio.Task[tuple[_PopulationRead, float, bool]] | None = None
    if include_coord:
        with timer.stage("tenant"):
            tenant_id = await _soft_tenant_id(request, actor_kind=principal.kind)

        async def _timed_population() -> tuple[_PopulationRead, float, bool]:
            with timer.stage("coord_walk"):
                return await _reconciliation_population(
                    tenant_id,
                    actor_kind=principal.kind,
                    include_custody=include_custody,
                )

        population_task = asyncio.create_task(_timed_population())

    # ── the document layer (axis B), whole ──
    try:
        with timer.stage("artifact_read"):
            (
                artifacts,
                artifacts_truncated,
            ) = await crud.list_plan_artifacts_for_reconciliation(db, org_id=org_id)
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
    population_age_s: float | None = None
    walk_page_ms: tuple[float, ...] = ()
    if population_task is not None:
        read, age_s, walked = await population_task
        population_reason = read.reason
        population_degraded = read.degraded_reason
        if read.population is not None:
            units = read.population.units
            unit_extras = read.population.extras
            custody_resolved = read.population.custody_resolved
            units_truncated = read.population.truncated
            population_age_s = round(age_s, 1)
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
            async with _CoordProbe(tenant_id, actor_kind=principal.kind) as probe:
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
            f"coord's work-unit list did not end within {_COORD_UNIT_MAX_PAGES} "
            f"pages of {_COORD_UNIT_PAGE_LIMIT}, so the population is short by "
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
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={
                "error": "reconciliation_contract_violated",
                "violations": violations,
            },
        )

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
        work_unit_population_age_s=population_age_s,
        axis_c_computed_count=axis_c_computed,
        facets=facets,
    )
    timer.record("response_build", (time.perf_counter() - response_began) * 1000)
    response.headers["Server-Timing"] = timer.server_timing()
    logger.info(
        "plan_library.reconciliation_timing",
        **timer.as_log_fields(),
        actor_kind=principal.kind,
        include_coord=include_coord,
        include_custody=include_custody,
        has_q=bool(q),
        limit=limit,
        stem_count=total,
        # Beside their caps, so an approaching truncation is visible first.
        artifact_count=len(artifacts),
        artifact_cap=crud.RECONCILE_MAX_ARTIFACTS,
        unit_count=len(units) if units is not None else None,
        unit_cap=_COORD_UNIT_MAX_PAGES * _coord_unit_page_step(),
        coord_walk_pages=len(walk_page_ms),
        coord_walk_page_ms=[round(ms, 1) for ms in walk_page_ms],
        population_age_s=population_age_s,
        axis_c_reads=len(deliveries),
    )
    return result


# NOTE: declared BEFORE ``/{artifact_id}`` so the literal path wins the match.
@router.get(
    "/capture-health",
    response_model=CaptureHealthResponse,
    summary="Corpus census by capture door (scan / agent / operator)",
)
async def get_capture_health(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> CaptureHealthResponse:
    """Which door is actually feeding the store.

    The deterministic scanner is the backbone (design decision D3) and the
    agent write door is the addition that captures what a scan cannot see —
    ad-hoc worktree prompts, and the provenance edges only the agent that ran
    the chain knows. If the agent door is unused, the corpus is quietly
    missing exactly that half, and nothing else on this page would say so.

    Every door in the schema's vocabulary is returned, **zeros included** — an
    unused door must render as ``0``, not as an absent row. A row with
    ``known: false`` is a value the CHECK constraint allows that this build
    does not recognise; it is surfaced rather than swallowed.
    """
    org_id = await _resolve_org_id(db, current_user)
    return _capture_health_response(await crud.capture_health(db, org_id=org_id))


@router.get(
    "/export",
    summary="Bulk export the filtered corpus as a zip of verbatim .md files",
    response_class=Response,
    responses={
        200: {
            "content": {"application/zip": {}},
            "description": "A zip archive; one `<kind>/<slug>.md` per artifact.",
        }
    },
)
async def export_corpus(
    kind: str | None = Query(None),
    status_filter: str | None = Query(None, alias="status"),
    repo: str | None = Query(None),
    q: str | None = Query(None),
    since: datetime | None = Query(None),
    work_unit_slug: str | None = Query(None),
    slug: str | None = Query(
        None, description="Exact match on the artifact's own slug (see the list route)."
    ),
    limit: int = Query(
        _EXPORT_MAX_ARTIFACTS,
        ge=1,
        le=_EXPORT_MAX_ARTIFACTS,
        description="Hard bound on archived artifacts. When it truncates, the "
        "response says so in the `X-Bounded-Read` header and `manifest.json` "
        "(the shared bounded-read keys: `truncated`, `bound_kind`, "
        "`enumerate_via`, ...) — a silently short export is indistinguishable "
        "from a short corpus.",
    ),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> Response:
    """The bulk half of Phase 4 — the tenant's corpus back out as markdown.

    Plan ``2026-08-16-plan-corpus-authority-and-run-provenance`` Phase 4, which
    exists to pay for design decision D2 (the DB is authoritative for reads).
    Making the DB primary silently drops the **distributed durability** git gave
    for free: git keeps N copies, a database keeps one plus whatever backups
    exist. Before this route there was no export path at ALL — zero
    markdown-emitting exporters across qontinui-coord and this backend. That is
    not polish; it is the price of D2, and D5 says so explicitly.

    **Verbatim bodies, always.** Each entry is the stored body's UTF-8 bytes,
    unmodified — no re-rendered front matter, no normalized headings, no
    injected status block. The status block is already IN the body (it is the
    markdown the scanner captured), and re-rendering one would fork the exported
    text from the stored text. Fidelity is the whole product here, and it is
    exactly what Phase 4's gate measures: a plan exported and re-scanned must
    come back with an unchanged ``content_sha256``. Any transformation, however
    cosmetic, fails that round trip.

    **Export only, never import.** This route reads the authoritative store and
    emits copies. It has no write half by design (Risk: "export without
    discipline recreates the fork") — a bidirectional git sync would rebuild
    precisely the divergent-corpus problem this plan exists to close. Copies
    flow OUT of the authority; nothing flows back in except through the scanner.

    **No git push here.** D3 demotes git to an OPTIONAL per-tenant export
    target, so the archive is a plain download and **no tenant is required to
    own a repo**. A configured git target is a later, opt-in layer over this
    same byte stream, not a precondition for getting your plans out.

    The filter grammar is the list route's, verbatim (shared
    ``_apply_filters``), so "export what I am looking at" cannot drift from what
    the page showed.
    """
    org_id = await _resolve_org_id(db, current_user)
    rows, truncated = await crud.list_for_export(
        db,
        org_id=org_id,
        kind=kind,
        status=status_filter,
        repo=repo,
        q=q,
        since=since,
        work_unit_slug=work_unit_slug,
        slug=slug,
        limit=limit,
    )
    meta = _corpus_export_meta(
        artifact_count=len(rows), truncated=truncated, limit=limit
    )

    buffer = io.BytesIO()
    # ZIP_DEFLATED: markdown compresses ~4x and the archive is streamed to a
    # browser. `strict_timestamps=False` so a pre-1980 authored_at (possible —
    # `authored_at` is scanner-supplied and unvalidated) cannot raise instead of
    # exporting.
    with zipfile.ZipFile(
        buffer, "w", compression=zipfile.ZIP_DEFLATED, strict_timestamps=False
    ) as archive:
        used: set[str] = set()
        manifest: list[dict[str, object]] = []
        for row in rows:
            name = _export_archive_name(row, used)
            archive.writestr(name, row.body.encode("utf-8"))
            manifest.append(
                {
                    "file": name,
                    "id": str(row.id),
                    "kind": row.kind,
                    "slug": row.slug,
                    "title": row.title,
                    "status": row.status,
                    "version_number": row.current_version,
                    "content_sha256": row.content_sha256,
                    "source_repo": row.source_repo,
                    "source_path": row.source_path,
                    "work_unit_slug": row.work_unit_slug,
                    "captured_by": row.captured_by,
                    "tenant_id": str(row.tenant_id) if row.tenant_id else None,
                    "tenant_source": row.tenant_source,
                    "updated_at": row.updated_at.isoformat()
                    if row.updated_at
                    else None,
                }
            )
        # The manifest is provenance, not content: it records WHICH stored
        # version each file is a copy of, so a re-import or an audit can tell
        # whether a checked-out copy has drifted from the authority without
        # re-hashing anything. It is deliberately a sibling file rather than a
        # header injected into the bodies — see the verbatim rule above.
        # The archive's bound rides in the manifest as the SAME shared keys the
        # header carries (``count``, ``truncated``, ``bound_kind``,
        # ``enumerate_via`` …), so an extracted archive still says whether it
        # is the whole corpus.
        archive.writestr(
            "manifest.json",
            json.dumps(
                bounded_read.merge_into(
                    {
                        "exported_at": datetime.now(UTC).isoformat(),
                        "artifacts": manifest,
                    },
                    meta,
                ),
                indent=2,
            ).encode("utf-8"),
        )

    if truncated:
        logger.warning(
            "plan_library.export.truncated",
            limit=limit,
            note="corpus exceeded the export bound; archive is incomplete",
        )

    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    return Response(
        content=buffer.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": (f'attachment; filename="plan-library-{stamp}.zip"'),
            # Built from CORPUS_EXPORT_HEADERS, which app.main publishes in
            # Access-Control-Expose-Headers — without that a cross-origin
            # browser reads None for X-Bounded-Read, the one answer the
            # both-branches rule exists to make impossible.
            **_corpus_export_provenance(meta),
        },
    )


@router.get(
    "/candidates",
    response_model=PlanCandidateResponse,
    summary="Unshipped plans with the ranking INPUTS attached (no score)",
)
async def list_plan_candidates(
    request: Request,
    cursor: str | None = Query(None, description=_CURSOR_DESCRIPTION),
    limit: int = Query(25, ge=1, le=100),
    include_coord: bool = Query(
        True,
        description="Fetch the coord-owned signals (work unit + PR citations). "
        "Set false for a purely local, coord-free read.",
    ),
    db: AsyncSession = Depends(get_async_db),
    principal: ActorPrincipal = Depends(get_audit_actor_principal),
) -> PlanCandidateResponse:
    """Candidate selection for agents — signals, never a verdict.

    Returns unshipped plans, each carrying the inputs an agent needs to decide
    what to pick up next: ``status``, ``repos``, ``unmet_depends_on``,
    ``linked_prs`` with their merged state, ``age_days``, ``last_touched``, and
    the ``prompt_chain`` that produced the plan.

    **The population is the UNION of both corpus layers** — non-terminal
    ``kind='plan'`` artifacts, plus coord's non-terminal, date-slugged,
    non-``shepherd-*`` work units that no artifact already claims. Plan
    ``2026-09-03-vet-imp-sweep-selects-from-the-sparse-document-layer``: drawn
    from the document layer alone this read saw 13 of 606 addressable plans,
    because that layer holds plan BODIES and fills only under an opt-in body
    sync, while the question this route answers is settled by fields the
    OPERATIONAL layer owns. Each item's ``document_state`` says which layer it
    came from, and a work-unit-only row carries a null ``id`` — there is no
    artifact to give it one, so it is resolved by ``source_path`` instead.

    The union can only ADD rows: coord's half is a best-effort read, and when
    it fails the population degrades to exactly the artifact-only one this
    route returned before, flagged by ``work_unit_population_state:
    "unavailable"``. That flag is separate from ``coord_available`` on
    purpose — a 403 on the population door is coord ANSWERING, so it never
    trips the page-wide circuit, and without its own flag the route would
    silently fall back to a 2% view of the corpus while reporting coord
    healthy.

    **There is no criticality score** (design decision D6). A hardcoded score
    would be a guess frozen into SQL; the read exposes the evidence and the
    agent ranks. The only ordering is a stable default — oldest CAPTURED first,
    a keyset walk over every row's immutable ``(created_at, id)``, both arms
    compared as one order (plan
    ``2026-09-05-every-bounded-read-is-a-page-that-reads-as-a-corpus``
    Phase 4: the old ``coalesce(authored_at, …)`` /
    ``coalesce(first_in_progress_at, …)`` keys both move, and ``offset``
    over them dropped rows) — with no weighting of any kind. Work-unit rows
    are neither capped nor re-weighted toward ``vetted``: 411 of the 635
    carried an empty status, which would make that a guess over the
    least-known rows.

    **The bound is on the wire.** ``total`` / ``truncated`` / ``next_cursor``
    describe ``items``. When coord's work-unit walk stops at its page cap the
    population is a lower bound: ``work_unit_population_state`` reads
    ``truncated`` and the page is ``at_least`` / ``unknown`` with
    ``total: null`` — never an exact count that quietly stopped counting.

    Coord-owned fields (the work unit and its PR citations) come over coord's
    HTTP API, never from coord's Postgres schema. Two things the payload is
    careful about:

    * ``work_unit_slug`` is a soft link with NO foreign key and it may dangle.
      A missing work unit is a NORMAL result — null-joined as
      ``work_unit_state: "dangling"``, never a 404 and never an error.
    * An unreachable or slow coord degrades to ``"unavailable"`` on the
      affected fields, and the whole read still returns the local signals.
      ``unavailable`` is UNKNOWN — it is NOT "this plan has no PRs". The two
      are distinct values precisely so a consumer cannot confuse them.

    ``open_followups`` (Phase 7, additive) carries work that has **no plan
    yet** — open ``spawned_followup`` edges, oldest first. It is a separate
    list rather than extra ``items`` because a follow-up nobody has written is
    not an artifact and has no id to be a candidate with; folding it into
    ``items`` would mean inventing one. ``items`` is unchanged.

    ``corpus_health`` is the block every list page carries — the corpus's
    counts, capture census, and each feeding device's scan-source drift — so
    a consumer ranking these candidates can see, in the same read, whether
    the corpus they were drawn from is stale. Report-only: a stale corpus is
    still the best available answer, and nothing here refuses to serve it.

    Two principals reach this route (module docstring, invariant 7) and the
    coord half is fetched with whichever bearer they presented, so the coord
    reads follow the credential to the door tier that accepts it — the
    operator routes for a Cognito user, the ``agent-`` twins for the runner's
    device JWT. Nothing else about the response differs between them.
    """
    current_user = principal.user
    org_id = await _resolve_org_id(db, current_user)
    fingerprint = candidates_fingerprint(org_id, include_coord=include_coord)
    after = fingerprint.decode_param(cursor, surface="GET /plan-library/candidates")

    # The coord half of the POPULATION, read once, before the population query
    # that consumes it. ``None`` degrades the union to the artifact-only
    # population — never to an empty one.
    probe: _CoordProbe | None = None
    units: list[crud.CandidateWorkUnit] | None = None
    units_truncated = False
    population_reason: str | None = "not fetched (include_coord=false)"
    if include_coord:
        tenant_id = await _soft_tenant_id(request, actor_kind=principal.kind)
        probe = _CoordProbe(tenant_id, actor_kind=principal.kind)
        async with probe:
            units, population_reason, units_truncated = await probe.candidate_units()
    population_state: WorkUnitPopulationState = "included"
    if units is None:
        population_state = "unavailable"
    elif units_truncated:
        population_state = "truncated"
        population_reason = (
            f"coord's work-unit list did not end within {_COORD_UNIT_MAX_PAGES} "
            f"pages of {_COORD_UNIT_PAGE_LIMIT}; the work-unit half is a lower "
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

        if not include_coord:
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


# NOTE: declared BEFORE ``/{artifact_id}`` so the literal path wins the match.
@router.get(
    "/difficulty",
    response_model=PlanDifficultyResponse,
    summary="Every plan's difficulty rating (the model tier it routes to)",
)
async def list_plan_difficulty(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> PlanDifficultyResponse:
    """The difficulty map ``/admin/coord/plans`` joins onto coord's work units.

    Plan ``2026-09-18-plan-library-difficulty-field``. The rating is computed
    from each plan's body by ``app.services.plan_difficulty`` — two axes,
    conceptual and implementation, folded into a routing level, with a plan's
    own ``Difficulty:`` stamp overriding the computed level. Which model family
    each level routes to is the caller's organization's map
    (``GET/PUT /plan-library/model-routing``).

    Before answering, plans rated under an older rubric (or none) are re-rated,
    up to a per-request cap, newest first — see
    :func:`crud.rerate_stale_plan_difficulty` — so these reads are also the
    corpus backfill. ``rerate_pending`` says how many plans the next reads
    still have to rate. Unrated plans are
    OMITTED, never served as ``low``.
    """
    org_id = await _resolve_org_id(db, current_user)
    outcome, failed_reason = await _rerate_best_effort(
        db, org_id=org_id, route="difficulty"
    )
    rows = await crud.list_plan_difficulties(db, org_id=org_id)
    routing = await load_model_routing(db, org_id)
    items = [
        PlanDifficultyItem(
            id=row.id,
            slug=row.slug,
            work_unit_slug=row.work_unit_slug,
            source_repo=row.source_repo,
            difficulty=row.difficulty,
            difficulty_conceptual=row.difficulty_conceptual,
            difficulty_implementation=row.difficulty_implementation,
            difficulty_source=row.difficulty_source,
            difficulty_rubric_version=row.difficulty_rubric_version,
            difficulty_signals=row.difficulty_signals or {},
        )
        for row in rows
        if row.difficulty is not None
        and row.difficulty_conceptual is not None
        and row.difficulty_implementation is not None
        and row.difficulty_source is not None
        and row.difficulty_rubric_version is not None
    ]
    return PlanDifficultyResponse(
        items=items,
        count=len(items),
        rerated=outcome.written if outcome else 0,
        rerate_pending=outcome.pending if outcome else None,
        rerate_failed_reason=failed_reason,
        rubric_version=RUBRIC_VERSION,
        # Byte-identical on all three routes — one resolver, per organization.
        model_tiers=routing.tiers,
        model_selectors=dict(routing.selectors),
        model_selector_vocabulary=MODEL_SELECTOR_VOCABULARY,
    )


def _model_routing_response(
    routing: ModelRouting, *, can_edit: bool
) -> ModelRoutingResponse:
    return ModelRoutingResponse(
        model_selectors=dict(routing.selectors),
        model_tiers=routing.tiers,
        model_selector_vocabulary=MODEL_SELECTOR_VOCABULARY,
        sources=dict(routing.sources),
        default_selectors=dict(DEFAULT_MODEL_SELECTORS),
        families=[
            ModelFamilyOption(family=family, display=display)
            for family, display in MODEL_FAMILY_DISPLAY.items()
        ],
        updated_at=routing.updated_at,
        updated_by_user_id=routing.updated_by_user_id,
        can_edit=can_edit,
    )


# NOTE: declared BEFORE ``/{artifact_id}`` so the literal path wins the match.
@router.get(
    "/model-routing",
    response_model=ModelRoutingResponse,
    summary="Which model family each difficulty level routes to (this organization)",
)
async def get_model_routing(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> ModelRoutingResponse:
    """The routing map ``GET /plan-library``, ``/candidates`` and
    ``/difficulty`` serve this caller, with each level's provenance.

    Plan ``2026-10-08-operator-editable-model-family-per-plan-difficulty``.
    Same admission as those three reads (a Cognito user OR a coord device JWT):
    the map is already on their envelopes, this adds only where each level came
    from. ``can_edit`` says whether ``PUT`` would be accepted for this scope —
    the NULL organization bucket can never be written — not whether the
    caller's CREDENTIAL can write (a device JWT cannot; see the PUT).
    """
    org_id = await _resolve_org_id(db, current_user)
    routing = await load_model_routing(db, org_id)
    return _model_routing_response(routing, can_edit=org_id is not None)


@router.put(
    "/model-routing",
    response_model=ModelRoutingResponse,
    summary="Set the model family each difficulty level routes to (Cognito session only)",
)
async def put_model_routing(
    payload: ModelRoutingUpdate,
    db: AsyncSession = Depends(get_async_db),
    # DELIBERATELY ``current_active_user`` (a Cognito session, never a device
    # JWT), like ``PATCH /{id}/kind``: which model a sweep spends is a human's
    # cost decision, and a door the runner's device JWT could reach would let
    # a sweep re-route its own spawns. This is a CREDENTIAL check, not a role
    # check: any signed-in user may set the map for their own personal
    # organization, which is the only scope it can reach.
    current_user: User = Depends(current_active_user),
) -> ModelRoutingResponse:
    """Record the FULL ``{high, medium, low}`` → model-family map.

    Plan ``2026-10-08-operator-editable-model-family-per-plan-difficulty``.
    Families are the ``claude_code_agent_tool_v1`` selector vocabulary
    (``fable | opus | sonnet | haiku``); the harness resolves each to that
    family's latest model, so no version is ever stored. Every level is
    required and every level's row is written, so a save is a whole map. Two
    levels may share a family.

    Scoped to the caller's personal organization — the scope the three serving
    routes read. 409 for a principal with none: that is the shared NULL bucket.

    Answers with the map as RE-READ after the commit, so what the console shows
    after a save is what the serving routes now return.
    """
    org_id = await _resolve_org_id(db, current_user)
    if org_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "no_organization_scope",
                "message": (
                    "This principal has no personal organization, so its plan "
                    "library is the shared NULL bucket. Model routing cannot be "
                    "set there; it serves the default map."
                ),
            },
        )
    routing = await save_model_routing(
        db,
        org_id=org_id,
        selectors=payload.model_dump(),
        actor_user_id=current_user.id,
    )
    logger.info(
        "plan_library.model_routing_set",
        organization_id=str(org_id),
        selectors=routing.selectors,
        actor=_actor(current_user),
    )
    return _model_routing_response(routing, can_edit=True)


@router.delete(
    "/model-routing",
    response_model=ModelRoutingResponse,
    summary="Clear this organization's model routing back to the defaults (Cognito session only)",
)
async def delete_model_routing(
    db: AsyncSession = Depends(get_async_db),
    # Cognito only, for the reason on ``put_model_routing``.
    current_user: User = Depends(current_active_user),
) -> ModelRoutingResponse:
    """Delete every stored level, so each serves the shipped default again.

    Not the same as ``PUT``-ing a map equal to today's defaults: that stores a
    copy, which stays pinned if the defaults move. After this every level's
    ``source`` is ``default``. Idempotent; 409 for the NULL bucket, as ``PUT``.
    """
    org_id = await _resolve_org_id(db, current_user)
    if org_id is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "no_organization_scope",
                "message": (
                    "This principal has no personal organization; its plan "
                    "library already serves the default map."
                ),
            },
        )
    routing = await reset_model_routing(db, org_id=org_id)
    logger.info(
        "plan_library.model_routing_reset",
        organization_id=str(org_id),
        actor=_actor(current_user),
    )
    return _model_routing_response(routing, can_edit=True)


# NOTE: declared BEFORE ``/{artifact_id}`` so the literal path wins the match.
@router.get(
    "/followups",
    response_model=OpenFollowupResponse,
    summary="Follow-ups a plan identified, by state (open by default)",
)
async def list_open_followups(
    cursor: str | None = Query(None, description=_CURSOR_DESCRIPTION),
    limit: int = Query(50, ge=1, le=200),
    state: FollowupStateFilter = Query(
        "open",
        description="`open` (default: nobody owns it and nothing closed it), "
        "`fixing` (a PR that fixes it is open), `fixed`, `already_fixed`, "
        "`dismissed`, or `resolved` (any of the last three).",
    ),
    repo: str | None = Query(
        None,
        description="`owner/name`: only follow-ups with an anchor in this repo.",
    ),
    size_class: FollowupSizeClassFilter | None = Query(
        None,
        description="`trivial` | `small` | `plan_sized`, or `unclassified` "
        "for follow-ups nobody has sized.",
    ),
    anchored: bool | None = Query(
        None,
        description="`true`: only follow-ups with at least one anchor; "
        "`false`: only those with none.",
    ),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> OpenFollowupResponse:
    """The queryable form of "worth its own plan", and of its closure.

    Phase 7 of ``2026-08-16-plan-corpus-authority-and-run-provenance``. A plan
    routinely surfaces work it deliberately does not do, and until this route
    that lived ONLY as prose in the plan body — unrecoverable from the data, so
    nothing could answer "show me follow-ups with no owning plan". It is now a
    ``spawned_followup`` edge, and this is the read that lists them.

    **Open by default** (``state=open``): nobody owns it and nothing closed it.
    A follow-up leaves the open view two ways, and neither deletes it:

    * **claimed** — an artifact owns it (``PATCH /plan-library/edges/{edge_id}``);
      it becomes an ordinary two-ended provenance edge on the originating
      artifact's edge list and is not in this read under any state;
    * **resolved** — plan
      ``2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down``:
      ``fixing`` while a PR that fixes it is open, then ``fixed`` once coord
      observes the PR land; or ``already_fixed`` / ``dismissed``. Each is
      readable here by ``state``.

    Every row carries its ``state``, its file ``anchors`` and its size class,
    so ``?state=open&anchored=false`` is the unanchored backlog and
    ``?state=fixing`` the work held by open PRs.

    **Oldest first**, and that is the useful default rather than an arbitrary
    one: an old unowned follow-up is work the fleet has known about and
    repeatedly not picked up. A keyset walk over the edge's immutable
    ``(created_at, id)``: ``total`` counts the matching follow-ups from this
    page's start and ``next_cursor`` reaches the rest, so a bounded page can
    never be mistaken for the whole set. A cursor is bound to the filters it
    was minted under.
    """
    try:
        repo_key = normalize_repo(repo) if repo is not None else None
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    org_id = await _resolve_org_id(db, current_user)
    fingerprint = followups_fingerprint(
        org_id, state=state, repo=repo_key, size_class=size_class, anchored=anchored
    )
    after = fingerprint.decode_param(cursor, surface="GET /plan-library/followups")
    rows, total = await crud.list_open_followups(
        db,
        org_id=org_id,
        after=after,
        limit=limit,
        state=state,
        repo=repo_key,
        size_class=size_class,
        anchored=anchored,
    )
    anchors = await followups_crud.load_anchors(db, (edge.id for edge, _ in rows))
    now = datetime.now(UTC)
    items = [
        open_followup(edge, origin, anchors[edge.id], now) for edge, origin in rows
    ]
    last_edge = rows[-1][0] if rows else None
    meta = _walk_meta(
        shown=len(items),
        limit=limit,
        total=total,
        last=(
            KeysetPosition(at=last_edge.created_at, id=last_edge.id)
            if last_edge is not None
            else None
        ),
        fingerprint=fingerprint,
    )
    return OpenFollowupResponse(
        **meta.model_dump(),
        items=items,
        filters=FollowupFilters(
            state=state, repo=repo_key, size_class=size_class, anchored=anchored
        ),
    )


# NOTE: declared BEFORE ``/{artifact_id}`` so the literal path wins the match.
@router.get(
    "/vocabulary",
    response_model=PlanLibraryVocabularyResponse,
    summary="Every closed field the write doors accept, and how a wrong write is corrected",
)
async def get_write_vocabulary(
    current_user: User = Depends(get_audit_actor_user),
) -> PlanLibraryVocabularyResponse:
    """Read this BEFORE writing: the accepted values of every closed field on
    ``POST /plan-library``, ``POST /plan-library/{id}/edges`` and
    ``POST /plan-library/scan-roots``, what each
    value asserts, and — per write door — how a wrong write is corrected.

    Phase 3 of plan
    ``2026-09-20-nothing-checks-that-an-agent-writable-evidence-store-ships-its-vocabulary-and-a-correction-verb``.
    Three wrong ``supersedes`` edges were written in one day by agents that
    could not read the relation vocabulary before writing, on a store where a
    recorded edge cannot be retracted. Every value is derived from the schema
    ``Literal``s (never retyped) and every correction sentence from
    ``app.core.evidence_posture.ROUTE_POSTURE``, the table the build pins.

    Same admission as the write doors it describes
    (:func:`~app.api.deps.get_audit_actor_user`: a Cognito user OR a coord
    device JWT), so an agent holding only the runner's device token can read
    it. The payload is the same for every caller; the principal is resolved
    only to refuse an anonymous one.
    """
    del current_user  # admission only — the vocabulary is not org-scoped
    return build_vocabulary()


@router.get(
    "/{artifact_id}",
    response_model=WorkArtifactDetail,
    summary="One artifact with its body, version log and edges both ways",
)
async def get_work_artifact(
    artifact_id: UUID,
    request: Request,
    include_coord: bool = Query(
        True,
        description="Resolve the linked coord work unit and its PR citations. "
        "Set false for a purely local, coord-free read — the coord block then "
        "reports 'unavailable' for a linked artifact, because 'we did not "
        "look' is not the same answer as 'there is nothing there'.",
    ),
    db: AsyncSession = Depends(get_async_db),
    principal: ActorPrincipal = Depends(get_audit_actor_principal),
) -> WorkArtifactDetail:
    """One artifact, with everything the operator page's detail view renders.

    The ``coord`` block is resolved over coord's HTTP API (never its Postgres
    schema — invariant 4) and carries its own honesty flags:

    * no ``work_unit_slug`` at all → ``unlinked``. A first-class normal state:
      the link is optional and most artifacts have none.
    * a slug coord does not know → ``dangling``. ALSO normal — the link has no
      FK by design and MAY dangle. It is never a 404 on this read.
    * coord unreachable → ``unavailable`` on both halves. UNKNOWN, not empty.

    ``linked_prs_state`` is tracked separately from ``work_unit_state`` for a
    concrete reason: the two halves fail independently. The work unit can
    resolve while coord reports the citation relation unreadable (a ``503``
    ``SurfaceUnavailable``), or while a coord that has not yet shipped the
    citation read refuses the hop outright. Rendering an empty PR list in
    either case would assert something this read has not established.

    The coord reads go to the door tier the CALLING credential can open —
    coord's operator routes for a Cognito user, their ``agent-`` twins for the
    runner's device JWT — because each tier rejects the other's bearer.
    """
    current_user = principal.user
    org_id = await _resolve_org_id(db, current_user)
    row = await crud.get_artifact(db, artifact_id, org_id=org_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Work artifact not found: {artifact_id}",
        )

    versions = await crud.list_versions(db, row.id)
    edge_rows = await crud.list_edges(db, row.id)

    edge_anchors = await followups_crud.load_anchors(
        db,
        (
            edge.id
            for edge, _, _ in edge_rows
            if edge.relation == SPAWNED_FOLLOWUP_RELATION
        ),
    )
    # A dangling work_unit_slug is NOT resolved and NOT an error — see
    # invariant 3 in the module docstring.
    edges = [
        edge_read(
            edge,
            direction="outgoing" if direction == "outgoing" else "incoming",
            peer=peer,
            anchors=edge_anchors.get(edge.id, []),
        )
        for edge, direction, peer in edge_rows
    ]

    coord_block = CandidateCoordLink()
    if row.work_unit_slug:
        if include_coord:
            probe = _CoordProbe(
                await _soft_tenant_id(request, actor_kind=principal.kind),
                actor_kind=principal.kind,
            )
            coord_block = await probe.link_for(row.work_unit_slug)
        else:
            coord_block = CandidateCoordLink(
                work_unit_slug=row.work_unit_slug,
                work_unit_state="unavailable",
                linked_prs_state="unavailable",
                unavailable_reason="not fetched (include_coord=false)",
            )

    return _detail(
        row,
        versions,
        edges,
        coord_block,
        status_currency=await _row_currency(db, row, org_id=org_id),
    )


@router.get(
    "/{artifact_id}/export",
    summary="One artifact as its verbatim markdown (head, or a given version)",
    response_class=Response,
    responses={
        200: {
            "content": {"text/markdown": {}},
            "description": "The stored body, byte-for-byte.",
        },
        404: {"description": "No such artifact, or no such version_number."},
    },
)
async def export_work_artifact(
    artifact_id: UUID,
    version_number: int | None = Query(
        None,
        ge=1,
        description="Export this historical snapshot instead of head. Reuses "
        "the shipped `agent.work_artifact_versions` log — nothing new is "
        "recorded to make an old version exportable.",
    ),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> Response:
    """One artifact, back out as the markdown it came from.

    Plan ``2026-08-16-plan-corpus-authority-and-run-provenance`` Phase 4.

    **The body is emitted verbatim** — the stored UTF-8 bytes, with no
    re-rendering of any kind. This is what makes the phase's gate meaningful:
    export a plan, feed it back through the runner scanner, and its
    ``content_sha256`` must be unchanged. The digest is returned in
    ``X-Content-Sha256`` so a caller can check the round trip without a second
    request.

    ``version_number`` addresses the shipped version log
    (``agent.work_artifact_versions``, unique on
    ``(document_id, version_number)``) rather than only head — the plan asks for
    exactly this, and it costs nothing because the snapshots are already
    recorded.

    **Authorization is on the PARENT, not the version.** The artifact is
    resolved through the org-scoped read first, and only then is the version
    fetched by ``document_id``; ``document_id`` alone is not a boundary. A
    missing artifact and a missing version are both 404, and the version 404
    names the versions that DO exist rather than leaving the caller guessing.
    """
    org_id = await _resolve_org_id(db, current_user)
    row = await crud.get_artifact(db, artifact_id, org_id=org_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Work artifact not found: {artifact_id}",
        )

    if version_number is None or version_number == row.current_version:
        body = row.body
        digest = row.content_sha256
        exported_version = row.current_version
    else:
        snapshot = await crud.get_version(db, row.id, version_number)
        if snapshot is None:
            available = [v.version_number for v in await crud.list_versions(db, row.id)]
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=(
                    f"Artifact {artifact_id} has no version {version_number}. "
                    f"Recorded versions: {available or 'none'} "
                    f"(head is {row.current_version})."
                ),
            )
        body = snapshot.body
        digest = snapshot.content_sha256
        exported_version = snapshot.version_number

    return Response(
        content=body.encode("utf-8"),
        media_type="text/markdown; charset=utf-8",
        headers={
            "Content-Disposition": (
                f'attachment; filename="{_export_filename(row.slug)}"'
            ),
            # Provenance travels beside the bytes, never inside them — see the
            # verbatim rule. A consumer can verify the round trip from headers
            # alone, which requires all four to be READABLE: they are built
            # from ARTIFACT_EXPORT_HEADERS and published by app.main in
            # Access-Control-Expose-Headers.
            **_artifact_export_provenance(
                row, digest=digest, exported_version=exported_version
            ),
        },
    )


def _resolve_tenant(
    device_ctx: DeviceTokenContext | None,
) -> tuple[UUID | None, str]:
    """Which COORD TENANT this write belongs to, and HOW that was established.

    A different question from :func:`_resolve_org_id`, which answers "whose
    organization scopes this write" for ACCESS CONTROL and is unchanged by
    this. One operator's device can be bound to N coord tenants and still
    resolve to ONE personal organization, so the org cannot stand in for the
    tenant — the tenants' plans fuse and a shared stem overwrites across them.
    Plan
    ``2026-09-22-the-plan-corpus-has-no-tenant-axis-so-a-multi-bound-device-cannot-scope-its-plans``.

    * **Device arm, claim present** → the verified claim, ``declared``.
      The credential asserted it; nothing is inferred.
    * **Device arm, claim ABSENT** → ``(None, "unknown")`` — deliberately NOT
      a 401. Coord mints ``Claims.tenant_id`` as an ``Option``, so a
      tenant-less device token is a supported credential, and refusing it
      would break pushes that work today. ``GET /devices/me`` 401s on the
      same absence because the tenant IS its answer; here it is one recorded
      fact among many, and ``unknown`` is the vocabulary's word for it.
    * **Operator arm** → ``(None, "unknown")``, always. A browser session
      asserts no device tenant, and the request body is NOT a source: an
      unverified UUID recorded as ``declared`` would be indistinguishable
      from a cryptographically verified claim — the vocabulary has no word
      for "asserted by a person" — which is the exact defect
      ``tenant_source`` exists to prevent, and it would hand any operator a
      way to stamp an arbitrary row ``ambiguous``. ``WorkArtifactUpsert``
      therefore carries no ``tenant_id`` field at all and ``extra="forbid"``
      422s one, exactly as it does for ``organization_id``. An operator edit
      does not BLANK a tenant either — :func:`_settle_tenant` preserves what
      the row already holds when a write asserts nothing.

    A MALFORMED claim still 401s — that is ``tenant_id_optional``'s own
    posture, and it is the right one: silently filing a broken credential's
    row as ``unknown`` would put a real tenant's plan in the unattributed
    bucket.
    """
    if device_ctx is None:
        return None, "unknown"
    claimed = device_ctx.tenant_id_optional
    if claimed is None:
        return None, "unknown"
    return claimed, "declared"


# ───────────────────────────── writes ─────────────────────────────


def _writer_device_id(device: DeviceTokenContext | None) -> UUID | None:
    """The device that sent this push, from its VERIFIED token.

    ``None`` for an operator, and for a device token with no ``device_id``
    claim: this route has always accepted one, and the provenance row then
    names no writer, so it can never pass for a scan-root device's. A
    malformed claim is a 401 (:attr:`DeviceTokenContext.device_id`).
    """
    if device is None or not device.claims.get("device_id"):
        return None
    return device.device_id


@router.post(
    "",
    response_model=WorkArtifactUpsertResponse,
    summary="Upsert a work artifact by (organization, kind, slug, source_repo)",
)
async def upsert_work_artifact(
    payload: WorkArtifactUpsert,
    response: Response,
    db: AsyncSession = Depends(get_async_db),
    actor: tuple[ActorPrincipal, DeviceTokenContext | None] = Depends(
        get_audit_actor_context
    ),
) -> WorkArtifactUpsertResponse:
    """Insert or update one artifact.

    Unchanged content keeps the version log: neither ``current_version`` nor
    a snapshot moves, and the response carries an ``ETag`` of the digest.
    That is the plan's "304-equivalent" — a literal 304 cannot carry the body
    the caller needs to assert the version did not move. The head row's
    METADATA (``title``, ``status``, ``repos``, ``intent_refs``,
    ``work_unit_slug``, ``authored_at``, ``source_path``, ``captured_by``) is
    still stored when
    it differs, so ``changed`` reports whether THIS request moved anything:
    a byte-identical re-post answers ``changed=false`` with
    ``X-Artifact-Unchanged: true``; a corrected ``status`` against a stored
    body answers ``changed=true`` and no header, with the version untouched.

    **``tenant_id`` / ``tenant_source`` are NOT in that list, deliberately.**
    They are not ordinary payload metadata: they are resolved from the
    CREDENTIAL (:func:`_resolve_tenant`), and a write that asserts no tenant
    PRESERVES what the row already holds rather than overwriting it with
    ``unknown`` (:func:`~app.crud.work_artifact._settle_tenant`). Absence of
    evidence is not evidence of absence, so an unattributed re-scan cannot
    blank a recorded tenant — nor clear a contested flag.

    ``projections`` records what each named producer build derived from this
    body, in the same transaction, on an unchanged body too. It is provenance
    beside the artifact: it never sets a head field, and it moves neither
    ``changed`` nor the ``X-Artifact-Unchanged`` header. The writing device is
    the verified token's. Read it back with ``GET /plan-library/projections``.
    """
    principal, device_ctx = actor
    current_user = principal.user
    tenant_id, tenant_source = _resolve_tenant(device_ctx)

    computed = crud.compute_content_sha256(payload.body)
    if payload.content_sha256 is not None and payload.content_sha256 != computed:
        # The caller's digest disagrees with its own body. Rejecting is the
        # only safe read: silently trusting the client's digest would let a
        # stale/forged hash suppress a genuine revision.
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "content_sha256 does not match sha256(body): "
                f"supplied={payload.content_sha256} computed={computed}"
            ),
        )

    org_id = await _resolve_org_id(db, current_user)
    try:
        artifact, created, changed = await crud.upsert_artifact(
            db,
            org_id=org_id,
            user_id=current_user.id,
            kind=payload.kind,
            slug=payload.slug,
            title=payload.title,
            status=payload.status,
            body=payload.body,
            source_path=payload.source_path,
            source_repo=payload.source_repo,
            work_unit_slug=payload.work_unit_slug,
            repos=payload.repos,
            intent_refs=payload.intent_refs,
            authored_at=payload.authored_at,
            captured_by=payload.captured_by,
            change_description=payload.change_description,
            created_by=_actor(current_user),
            kind_is_heuristic=payload.kind_is_heuristic,
            tenant_id=tenant_id,
            tenant_source=tenant_source,
            projections=payload.projections,
            writer_device_id=(
                _writer_device_id(device_ctx) if payload.projections else None
            ),
        )
    except crud.AmbiguousArtifactKind as exc:
        # A heuristic scan whose kind-less key matched several rows with no
        # single locked winner. NOTHING was written: picking one silently is
        # exactly the fork this fix exists to stop. The candidates are named
        # so the operator can resolve it via PATCH .../kind, and the fork is
        # already listed under GET /plan-library/divergent → kind_forks.
        logger.warning(
            "plan_library.ambiguous_kind_resolution",
            slug=exc.slug,
            source_repo=exc.source_repo,
            candidate_ids=[str(i) for i in exc.candidate_ids],
            kinds=exc.candidate_kinds,
        )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "ambiguous_kind_resolution",
                "message": (
                    "This slug resolves to several artifacts with different "
                    "kinds and no single corrected (kind_locked) row to "
                    "prefer, so the heuristic scan refused to pick one. "
                    "Nothing was written. Correct one of the candidates with "
                    "PATCH /plan-library/{id}/kind, or see "
                    "GET /plan-library/divergent."
                ),
                "slug": exc.slug,
                "source_repo": exc.source_repo,
                "candidate_ids": [str(i) for i in exc.candidate_ids],
                "candidate_kinds": exc.candidate_kinds,
            },
        ) from exc
    except crud.SpecFamilyBoundary as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": (
                    "spec_family_boundary"
                    if exc.reason == "kind_change"
                    else "spec_artifact_key_collision"
                ),
                "message": str(exc),
                "from_kind": exc.from_kind,
                "to_kind": exc.to_kind,
                "spec_ref": exc.spec_ref,
            },
        ) from exc
    except crud.ArtifactKindConflict as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "kind_identity_conflict",
                "message": str(exc),
                "kind": exc.kind,
                "slug": exc.slug,
                "existing_id": (
                    str(exc.existing_id) if exc.existing_id is not None else None
                ),
            },
        ) from exc

    response.headers["ETag"] = f'"{artifact.content_sha256}"'
    if created:
        response.status_code = status.HTTP_201_CREATED
    elif not changed:
        response.headers["X-Artifact-Unchanged"] = "true"

    return WorkArtifactUpsertResponse(
        changed=changed,
        created=created,
        artifact=_summary(artifact, await _row_currency(db, artifact, org_id=org_id)),
    )


def _edge_not_found(edge_id: UUID) -> HTTPException:
    """The claim door's 404 for an edge it cannot see: an unknown id, and a row
    deleted between the route's read and the claim's row lock, give the SAME
    answer (``PlanLibraryNotFound``, a plain ``detail`` string)."""
    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=f"Work artifact edge not found: {edge_id}",
    )


def _followup_conflict(
    exc: (
        identity_crud.FollowupAlreadyClaimed
        | identity_crud.FollowupDuplicateOwned
        | identity_crud.FollowupExistsUnowned
        | identity_crud.FollowupResolved
    ),
) -> HTTPException:
    """The 409 for each way a follow-up write meets the row that already
    records the finding. Every ``error`` names the condition that HELD, derived
    from that row - ``followup_already_claimed`` always names its CURRENT owner.

    The body is built FROM the models ``responses=`` documents
    (``app.schemas.plan_library_followups``), so what OpenAPI says and what is
    served are one definition.
    """
    if isinstance(exc, identity_crud.FollowupAlreadyClaimed):
        body: (
            FollowupAlreadyClaimedBody
            | FollowupDuplicateOwnedBody
            | FollowupExistsUnownedBody
            | FollowupResolvedBody
        ) = FollowupAlreadyClaimedBody.model_validate(
            {
                "error": "followup_already_claimed",
                "message": str(exc),
                "edge_id": exc.edge_id,
                "to_id": exc.to_id,
            }
        )
    elif isinstance(exc, identity_crud.FollowupDuplicateOwned):
        body = FollowupDuplicateOwnedBody.model_validate(
            {
                "error": "followup_duplicate_owned",
                "message": str(exc),
                "edge_id": exc.edge_id,
                "existing_edge_id": exc.existing_edge_id,
                "to_id": exc.to_id,
            }
        )
    elif isinstance(exc, identity_crud.FollowupExistsUnowned):
        body = FollowupExistsUnownedBody.model_validate(
            {
                "error": "followup_exists_unowned",
                "message": str(exc),
                "existing_edge_id": exc.existing_edge_id,
                "requested_to_id": exc.requested_to_id,
            }
        )
    else:
        body = FollowupResolvedBody.model_validate(
            {
                "error": "followup_resolved",
                "message": str(exc),
                "edge_id": exc.edge_id,
                "resolution": exc.resolution,
            }
        )
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT, detail=body.model_dump(mode="json")
    )


# NOTE: declared BEFORE ``/{artifact_id}/kind`` so the literal ``edges``
# segment cannot be swallowed by the artifact-id pattern.
@router.patch(
    "/edges/{edge_id}",
    response_model=WorkArtifactEdgeRead,
    summary="Claim an open follow-up by naming the artifact that owns it",
    responses=CLAIM_FOLLOWUP_RESPONSES,
)
async def claim_followup_edge(
    edge_id: UUID,
    payload: WorkArtifactEdgeClaim,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> WorkArtifactEdgeRead:
    """Turn an open ``spawned_followup`` into a two-ended provenance edge.

    Phase 7 of ``2026-08-16-plan-corpus-authority-and-run-provenance``. When
    somebody finally writes the plan (or report, or prompt) that owns work an
    earlier plan surfaced, this is how the two get connected. The ORIGINAL edge
    row is updated rather than replaced: the follow-up drops out of
    ``GET /plan-library/followups`` but stays on the originating artifact's
    edge list, so the trail from "this plan surfaced it" to "that plan owns it"
    survives.

    **One owner may claim any number of a source's follow-ups.** A follow-up is
    identified by the finding it records (its note), not by the pair of
    artifacts it connects, so a plan that writes the work for several
    follow-ups one earlier plan surfaced claims each in turn. What an owner may
    not hold twice is the same finding: the database refuses a second copy under
    one owner, and this door names it.

    **This door's duplicate check is per owner; ``POST /{artifact_id}/edges`` is
    per note.** Here the refusals are an edge that already has an owner and a
    second copy of a finding under the SAME owner. An open copy of a note that
    ANOTHER artifact owns, under a different edge, is not refused: a third
    artifact may claim it. The POST door, which writes the owner itself, names
    that other owner instead. Dismiss open copies nobody means to claim.

    Failure modes, each distinguished on purpose — every error names the
    condition that actually held:

    * **404** — no such edge in the caller's organization scope. Edges carry no
      org of their own; the scope is inherited from the originating artifact,
      so an edge id is not a global handle. Also the answer when the edge was
      deleted between that read and the row lock.
    * **422 (relation)** — the edge is not a ``spawned_followup``. The other
      relations are two-ended already and there is nothing to claim.
    * **422 (target)** — ``to_id`` names no artifact the caller can see.
      Checked here so the message is actionable; the FK would otherwise
      surface it as a 500.
    * **409 ``followup_already_claimed``** — the edge row already has an owner
      and it is a DIFFERENT artifact. Claiming is NOT idempotent across
      different targets: silently re-pointing the edge would erase the first
      claim with no trace and leave two callers each believing they own the
      work. The response names the CURRENT owner (``to_id``). Claiming the edge
      for the owner it ALREADY has is not an error: it is an idempotent replay
      and answers **200** with the stored edge.
    * **409 ``followup_duplicate_owned``** — the requested owner already owns
      ANOTHER edge from the same source with the same note, so this row would
      be a second copy of it. The response names both edges (``edge_id``,
      ``existing_edge_id``), the owner (``to_id``: the requested owner, who also
      owns ``existing_edge_id``) and the remedy: dismiss this edge as a duplicate
      (``POST /plan-library/edges/{edge_id}/resolution`` with ``dismissed`` and
      a ``resolution_note`` naming the edge it repeats) instead of claiming it.
      The edge stays open.
    * **409 ``followup_resolved``** — already resolved (``fixing``, ``fixed``,
      ``already_fixed``, ``dismissed``): it left the open queue through its
      resolution, and a row holds at most one way out. The response names the
      resolution; reopen it
      (``POST /plan-library/edges/{edge_id}/resolution``) first if an
      artifact should own it instead.
    """
    org_id = await _resolve_org_id(db, current_user)
    found = await crud.get_edge(db, edge_id, org_id=org_id)
    if found is None:
        raise _edge_not_found(edge_id)
    edge, origin = found

    if edge.relation != SPAWNED_FOLLOWUP_RELATION:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"Edge {edge_id} has relation '{edge.relation}', which is "
                f"already two-ended. Only '{SPAWNED_FOLLOWUP_RELATION}' edges "
                "can be claimed."
            ),
        )

    if payload.to_id == edge.from_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "An artifact cannot claim the follow-up it surfaced itself — "
                "that would make it its own provenance peer."
            ),
        )

    target = await crud.get_artifact(db, payload.to_id, org_id=org_id)
    if target is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Work artifact not found: {payload.to_id}",
        )

    try:
        claimed, changed = await identity_crud.claim_followup(
            db, edge_id, payload.to_id
        )
    except identity_crud.FollowupVanished as exc:
        # Deleted between the read above and the row lock: the same answer an
        # unknown edge id gets, and never a claim conflict.
        raise _edge_not_found(edge_id) from exc
    except (
        identity_crud.FollowupAlreadyClaimed,
        identity_crud.FollowupDuplicateOwned,
        identity_crud.FollowupResolved,
    ) as exc:
        raise _followup_conflict(exc) from exc

    # A replay wrote nothing: say so, so the audit trail does not count a second
    # claim of an edge that was already the owner's.
    logger.info(
        "plan_library.followup_claimed"
        if changed
        else "plan_library.followup_claim_replayed",
        edge_id=str(claimed.id),
        from_id=str(claimed.from_id),
        from_slug=origin.slug,
        to_id=str(claimed.to_id),
        to_slug=target.slug,
        actor=_actor(current_user),
    )

    # Relative to the artifact that SURFACED the work — the same frame
    # ``GET /{id}`` uses when it renders this edge on ``origin``.
    return edge_read(
        claimed,
        direction="outgoing",
        peer=target,
        anchors=(await followups_crud.load_anchors(db, [claimed.id]))[claimed.id],
    )


@router.patch(
    "/{artifact_id}/kind",
    response_model=WorkArtifactSummary,
    summary="Correct an artifact's kind and LOCK it against future re-scans",
)
async def patch_work_artifact_kind(
    artifact_id: UUID,
    payload: WorkArtifactKindPatch,
    db: AsyncSession = Depends(get_async_db),
    # DELIBERATELY still ``current_active_user`` — the ONE route on this
    # surface a device JWT may not reach. See invariant 7 and the docstring.
    current_user: User = Depends(current_active_user),
) -> WorkArtifactSummary:
    """Set ``kind`` deliberately and mark it ``kind_locked``.

    The door the library's inline kind correction needs. Heuristics only ever
    set an INITIAL kind; this is where that guess gets overruled, and the lock
    is what stops the next runner scan from quietly putting the guess back
    (which, because ``kind`` is part of the artifact's identity, would fork the
    document into a second row rather than merely re-label it).

    The lock is set even when ``kind`` is unchanged — confirming a guessed kind
    is itself the assertion that makes it stick.

    409 when another artifact already occupies
    ``(org, kind, slug, source_repo)``: that is a genuine identity collision
    and merging the two rows is an operator decision, not one this write may
    guess at.

    **Cognito-only, unlike every other route in this module.** A device JWT
    gets a 401 here by design: the lock exists to overrule the runner scan's
    heuristic, so a door the scan itself could use to set the lock on its own
    guess would cancel out the only mechanism constraining it. The correction
    is an operator's assertion and it takes an operator's credential.
    """
    org_id = await _resolve_org_id(db, current_user)
    row = await crud.get_artifact(db, artifact_id, org_id=org_id)
    if row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Work artifact not found: {artifact_id}",
        )

    try:
        updated = await crud.set_artifact_kind(
            db, row, kind=payload.kind, org_id=org_id
        )
    except crud.SpecFamilyBoundary as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": (
                    "spec_family_boundary"
                    if exc.reason == "kind_change"
                    else "spec_artifact_key_collision"
                ),
                "message": str(exc),
                "from_kind": exc.from_kind,
                "to_kind": exc.to_kind,
                "spec_ref": exc.spec_ref,
            },
        ) from exc
    except crud.ArtifactKindConflict as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "kind_identity_conflict",
                "message": str(exc),
                "kind": exc.kind,
                "slug": exc.slug,
                "existing_id": (
                    str(exc.existing_id) if exc.existing_id is not None else None
                ),
            },
        ) from exc

    logger.info(
        "plan_library.kind_corrected",
        artifact_id=str(updated.id),
        kind=updated.kind,
        actor=_actor(current_user),
    )
    return _summary(updated, await _row_currency(db, updated, org_id=org_id))


@router.post(
    "/{artifact_id}/edges",
    response_model=WorkArtifactEdgeRead,
    summary="Link this artifact to another (outgoing or incoming)",
    responses=CREATE_EDGE_RESPONSES,
)
async def create_work_artifact_edge(
    artifact_id: UUID,
    payload: WorkArtifactEdgeCreate,
    response: Response,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> WorkArtifactEdgeRead:
    """Create one provenance edge.

    Supply exactly one of ``to_id`` (this artifact → that one, an OUTGOING
    edge) or ``from_id`` (that artifact → this one, an INCOMING edge).
    Re-posting an identical ``(from, to, relation)`` triple is idempotent and
    returns 200 for every relation except ``spawned_followup``, which is
    identified by its note (below).

    **``spawned_followup`` is the exception, and the only one.** It records
    work this artifact SURFACED and deliberately did not do, which by
    definition has no artifact to point at yet, so it may be posted with BOTH
    endpoints omitted::

        {"relation": "spawned_followup", "note": "<text>", "to_id": null,
         "unanchored_reason": "<why no file>", "size_class": "small"}

    (or ``anchors`` in place of ``unanchored_reason``). ``note`` is then
    required and must not be blank — with no far end it is the entire content
    of the row, and an empty one puts an unactionable entry in the
    open-follow-ups queue forever. Supplying ``to_id`` is still allowed and
    records a follow-up that already has an owner; ``from_id`` is not, because
    the relation is inherently outgoing (this artifact surfaced that work).

    **A follow-up is identified by its note, not by the pair of artifacts it
    connects.** The database keys OPEN follow-ups by ``(source, note)`` and OWNED
    ones by ``(source, owner, note)``; it relates neither an open row to an owned
    one nor two owners of one note. Across them ``(source, note)`` is the
    identity because THIS door looks the note up whatever its state or owner and
    serializes that lookup with the insert per ``(source, note)``: two concurrent
    posts of one finding cannot both insert. Re-posting the same note is
    idempotent on ``(from_id, relation, note)`` whether the stored follow-up is
    open, owned by an artifact or resolved, and returns THAT row (its ``to_id``,
    ``peer_*`` and ``followup.state`` as stored); a DIFFERENT note is a second
    follow-up — a plan may surface several, and one owner may hold any number of
    a source's. A one-ended post never inserts an open copy beside an owned row
    (open copies an earlier build left are not touched).

    A post that names an owner (``to_id``) must agree with the stored row's
    owner. The same finding already owned by that artifact is idempotent (200).
    Otherwise the answer is a **409** that names the condition that held:
    ``followup_already_claimed`` (owned by ANOTHER artifact — ``to_id`` is the
    STORED owner), ``followup_exists_unowned`` (still open — claim
    ``existing_edge_id`` with ``PATCH /plan-library/edges/{existing_edge_id}``
    instead; ``requested_to_id`` is the owner this post asked for; this door
    never moves ownership of an existing row) or ``followup_resolved``. The claim
    door is looser in one case: it does not refuse an open copy of a note that
    another artifact owns (see ``PATCH /plan-library/edges/{edge_id}``).

    A ``spawned_followup`` may also carry ``anchors`` (the files it is about:
    ``{repo: "owner/name", path, line_start?, line_end?, symbol?}``),
    ``size_class`` (``trivial`` | ``small`` | ``plan_sized``) and — when it names
    no file — ``unanchored_reason``. On the ONE-ENDED form they are REQUIRED
    (plan ``2026-10-10-small-followups-are-recorded-but-nothing-burns-them-down``
    D3): a non-empty ``anchors`` or a non-blank ``unanchored_reason``, and a
    ``size_class`` — otherwise 422, because a note-only follow-up can never be
    matched to the diff that would fix it. A follow-up written already owned
    (``to_id`` supplied) is not open, is never matched, and may omit them. They
    are stored atomically with a new follow-up; a re-post that lands
    on an existing one fills only what it lacks (anchors when it has none, a
    class when it is unclassified) and never overwrites —
    ``PUT /plan-library/edges/{edge_id}/anchors`` replaces. The response's
    ``followup`` block is the row as stored, including its ``state``: a
    re-post of a RESOLVED follow-up's note returns that resolved row.

    Every other relation still REJECTS a null target here, with a 422 rather
    than a database error. That is deliberate belt and braces:
    ``ck_work_artifact_edges_open_target`` would refuse the row anyway, but
    ``/candidates`` computes unmet dependencies by joining ``depends_on``
    through ``to_id``, so a null target slipping in would make a blocked plan
    read as ready — the failure is quiet enough to be worth two guards.

    A self-edge is refused. ``/candidates`` walks ``depends_on`` to compute
    unmet dependencies, so an artifact pointing at itself becomes its own
    permanently-unmet blocker and can never be reported as ready — and the
    prompt-chain walk would have to defend against the same cycle. There is
    no provenance relation an artifact can meaningfully hold with itself.
    """
    open_target_ok = payload.relation in RELATIONS_ALLOWING_OPEN_TARGET

    if payload.to_id is None and payload.from_id is None:
        if not open_target_ok:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    f"Relation '{payload.relation}' requires a target: supply "
                    "exactly one of 'to_id' (outgoing) or 'from_id' "
                    "(incoming). Only "
                    f"'{SPAWNED_FOLLOWUP_RELATION}' may be recorded with no "
                    "far end, because the work it names has no artifact yet."
                ),
            )
    elif payload.to_id is not None and payload.from_id is not None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Supply exactly one of 'to_id' (outgoing) or 'from_id' (incoming).",
        )
    elif open_target_ok and payload.from_id is not None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"'{SPAWNED_FOLLOWUP_RELATION}' is always OUTGOING — this "
                "artifact surfaced that work. Omit 'from_id'; use 'to_id' only "
                "to record a follow-up that already has an owning artifact."
            ),
        )

    if open_target_ok and not (payload.note or "").strip():
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"'{SPAWNED_FOLLOWUP_RELATION}' requires a non-empty 'note'. "
                "The follow-up has no artifact at the far end, so the note is "
                "the entire record of what was surfaced; a blank one occupies "
                "the open-follow-ups queue with nothing anyone can act on."
            ),
        )

    if payload.to_id == artifact_id or payload.from_id == artifact_id:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "An artifact cannot be linked to itself: a 'depends_on' "
                "self-edge makes the artifact its own unmet dependency and it "
                "can never appear as ready in /candidates."
            ),
        )

    facts_supplied = [
        name
        for name in ("anchors", "size_class", "unanchored_reason")
        if getattr(payload, name) is not None
    ]
    if facts_supplied and not open_target_ok:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                f"{', '.join(facts_supplied)} only apply to "
                f"'{SPAWNED_FOLLOWUP_RELATION}' — relation '{payload.relation}' "
                "carries no anchors or size class."
            ),
        )
    if payload.unanchored_reason is not None:
        if is_blank(payload.unanchored_reason):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="unanchored_reason is blank; omit it or say why.",
            )
        if payload.anchors:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    "unanchored_reason contradicts a non-empty anchors list — "
                    "a follow-up either names its files or says why it cannot."
                ),
            )

    # D3: an OPEN follow-up must be matchable. The one-ended form is the only
    # one that enters the open queue, so it is the one refused. An owned
    # follow-up (``to_id`` supplied) is not open and is never matched, and the
    # runner's ``/plan-library/links`` may forward an owned follow-up without
    # these fields — refusing it would refuse a live writer.
    if open_target_ok and payload.to_id is None:
        missing = []
        if not payload.anchors and payload.unanchored_reason is None:
            missing.append(
                "a non-empty 'anchors' (the files it is about) or an "
                "'unanchored_reason' (why it names none)"
            )
        if payload.size_class is None:
            missing.append("'size_class' (trivial | small | plan_sized)")
        if missing:
            raise refusal_error(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                RefusalCode.invalid_request,
                NextActionKind.fix_request,
                f"A one-ended '{SPAWNED_FOLLOWUP_RELATION}' requires "
                f"{' and '.join(missing)}. A note-only follow-up cannot be "
                "matched to the diff that would fix it, so it is refused "
                "rather than queued unmatchable.",
                discriminator="spawned_followup_unmatchable",
            )

    org_id = await _resolve_org_id(db, current_user)
    anchor = await crud.get_artifact(db, artifact_id, org_id=org_id)
    if anchor is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Work artifact not found: {artifact_id}",
        )

    peer_id = payload.to_id if payload.to_id is not None else payload.from_id
    peer: WorkArtifact | None = None
    if peer_id is not None:
        peer = await crud.get_artifact(db, peer_id, org_id=org_id)
        if peer is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Work artifact not found: {peer_id}",
            )

    # A follow-up's anchors and size class are written INSIDE create_edge's
    # transaction, so a new follow-up never commits without them.
    write_facts: Callable[[WorkArtifactEdge, bool], Awaitable[bool]] | None = None
    if open_target_ok:
        anchor_specs = [
            followups_crud.AnchorSpec(
                repo=a.repo,
                path=a.path,
                line_start=a.line_start,
                line_end=a.line_end,
                symbol=a.symbol,
            )
            for a in payload.anchors or []
        ]

        async def _write_facts(edge: WorkArtifactEdge, created: bool) -> bool:
            return await followups_crud.write_followup_facts(
                db,
                edge,
                created=created,
                anchors=anchor_specs,
                size_class=payload.size_class,
                unanchored_reason=payload.unanchored_reason,
            )

        write_facts = _write_facts

    # No peer at all is the ONE-ENDED case, already narrowed to
    # ``spawned_followup`` above: the edge runs out of ``anchor`` into nothing.
    incoming = payload.from_id is not None
    try:
        edge, created = await crud.create_edge(
            db,
            from_artifact=peer if incoming and peer is not None else anchor,
            to_artifact=anchor if incoming else peer,
            relation=payload.relation,
            note=payload.note,
            created_by=_actor(current_user),
            on_write=write_facts,
        )
    except (
        identity_crud.FollowupAlreadyClaimed,
        identity_crud.FollowupExistsUnowned,
        identity_crud.FollowupResolved,
    ) as exc:
        raise _followup_conflict(exc) from exc

    if created:
        response.status_code = status.HTTP_201_CREATED

    # The response shows the STORED owner, never the requested one: a one-ended
    # post can land on a row some artifact already owns, and its ``peer_*`` must
    # not read null beside a set ``to_id``.
    shown_peer = peer
    if (
        open_target_ok
        and edge.to_id is not None
        and (peer is None or peer.id != edge.to_id)
    ):
        shown_peer = await crud.get_artifact(db, edge.to_id, org_id=org_id)

    return edge_read(
        edge,
        direction="incoming" if incoming else "outgoing",
        peer=shown_peer,
        anchors=(
            (await followups_crud.load_anchors(db, [edge.id]))[edge.id]
            if open_target_ok
            else ()
        ),
    )
