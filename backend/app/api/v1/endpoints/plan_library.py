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
``PUT   /plan-library/edges/{id}`` correct an edge's relation/to_id/note in place, keeping the old claim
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

import io
import json
import time
import zipfile
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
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
from app.api.v1.endpoints.operations import capture_caller_bearer, get_tenant_id
from app.core import bounded_read
from app.core.bounded_read import KeysetPosition
from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.core.stage_timer import StageTimer
from app.crud import work_artifact as crud
from app.crud import work_artifact_edge_correction as correction_crud
from app.crud import work_artifact_followup_identity as identity_crud
from app.crud import work_artifact_followups as followups_crud
from app.models.user import User
from app.models.work_artifact import (
    RELATIONS_ALLOWING_OPEN_TARGET,
    SPAWNED_FOLLOWUP_RELATION,
    WorkArtifact,
    WorkArtifactEdge,
)
from app.schemas.plan_library import (
    ArtifactTenantSource,
    CandidateCoordLink,
    CaptureHealthResponse,
    ContestedTenantRow,
    DivergentGroup,
    DivergentResponse,
    DivergentVariant,
    KindForkGroup,
    ModelFamilyOption,
    ModelRoutingResponse,
    ModelRoutingUpdate,
    PlanCandidateResponse,
    PlanDifficultyItem,
    PlanDifficultyResponse,
    PlanLibraryVocabularyResponse,
    ReconciliationResponse,
    WorkArtifactDetail,
    WorkArtifactEdgeClaim,
    WorkArtifactEdgeCorrect,
    WorkArtifactEdgeCorrected,
    WorkArtifactEdgeCreate,
    WorkArtifactEdgeRead,
    WorkArtifactKindPatch,
    WorkArtifactListResponse,
    WorkArtifactSummary,
    WorkArtifactUpsert,
    WorkArtifactUpsertResponse,
)
from app.schemas.plan_library_followups import (
    CLAIM_FOLLOWUP_RESPONSES,
    CORRECT_EDGE_RESPONSES,
    CREATE_EDGE_RESPONSES,
    EdgeChangedConcurrentlyBody,
    EdgeCorrectionConflictBody,
    EdgeCorrectionRefusedBody,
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
from app.services.permissions import resolve_personal_organization
from app.services.plan_difficulty import (
    DEFAULT_MODEL_SELECTORS,
    MODEL_FAMILY_DISPLAY,
    MODEL_SELECTOR_VOCABULARY,
    RUBRIC_VERSION,
)
from app.services.plan_library.candidates import list_candidates
from app.services.plan_library.coord_probe import _CoordProbe
from app.services.plan_library.corpus_health import (
    _capture_health_response,
    _load_corpus_health,
    _rerate_best_effort,
    _row_currency,
)
from app.services.plan_library.cursors import (
    _artifact_position,
    _walk_meta,
    candidates_fingerprint,
    followups_fingerprint,
    list_fingerprint,
    reconciliation_fingerprint,
)
from app.services.plan_library.export import (
    _EXPORT_MAX_ARTIFACTS,
    _artifact_export_provenance,
    _corpus_export_meta,
    _corpus_export_provenance,
    _export_archive_name,
    _export_filename,
)
from app.services.plan_library.presenters import _actor, _currency, _detail, _summary
from app.services.plan_library.reconciliation import (
    ReconciliationContractViolated,
    reconcile,
)
from app.services.plan_library_followup_view import edge_read, open_followup
from app.services.plan_library_vocabulary import build_vocabulary
from app.services.plan_model_routing import (
    ModelRouting,
    load_model_routing,
    reset_model_routing,
    save_model_routing,
)
from app.services.plan_scan_root_health import status_currency_inputs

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
    :data:`~app.services.plan_library.coord_probe._RECONCILE_UNITS_TTL_S` per caller identity, and
    ``work_unit_population_age_s`` states how old the walk behind this answer
    is. Axis C is always read live. Full rows are built for the page only; the
    facets tally the rest
    (:func:`~app.services.plan_library.reconciliation._tally_off_page`). Every
    response carries its per-stage timing in a ``Server-Timing`` header, and the same numbers go to
    the ``plan_library.reconciliation_timing`` log event. The document read and
    the coord walk run together, so those two stages overlap.
    """
    timer = StageTimer(started)
    current_user = principal.user
    org_id = await _resolve_org_id(db, current_user)
    timer.record("auth_org", timer.total_ms())
    fingerprint = reconciliation_fingerprint(org_id, include_coord=include_coord, q=q)
    after = fingerprint.decode_param(cursor, surface="GET /plan-library/reconciliation")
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
    probe: _CoordProbe | None = None
    if include_coord:
        tenant_id = await _soft_tenant_id(request, actor_kind=principal.kind)
        probe = _CoordProbe(tenant_id, actor_kind=principal.kind)
    return await list_candidates(
        db, probe, org_id=org_id, fingerprint=fingerprint, after=after, limit=limit
    )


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
      does not BLANK a tenant either —
      :func:`~app.crud.work_artifact._settle_tenant` preserves what the row
      already holds when a write asserts nothing.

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

    A request that omits ``intent_refs`` keeps the stored list, whether or not
    the body changed; ``[]`` clears it and ``null`` is a 422. Every other
    metadata field is replaced by the request, omitted or not.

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
            # Absent is "not asserted", never "empty": writers that do not know
            # the field (the runner's scanner and write door) must not clear it.
            intent_refs=(
                payload.intent_refs
                if "intent_refs" in payload.model_fields_set
                else None
            ),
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

    A WRONG claim is corrected with ``PUT /plan-library/edges/{edge_id}``, which
    keeps the claim it replaced.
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
    except identity_crud.EdgeNotAFollowup as exc:
        # Corrected to another relation between the check above and the lock.
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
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


def _edge_correction_conflict(
    exc: (
        correction_crud.EdgeCorrectionConflict
        | correction_crud.EdgeCorrectionRefused
        | correction_crud.EdgeChangedConcurrently
    ),
) -> HTTPException:
    """The 409 for each way a correction is refused, built from the models
    ``CORRECT_EDGE_RESPONSES`` documents."""
    body: (
        EdgeCorrectionConflictBody
        | EdgeCorrectionRefusedBody
        | EdgeChangedConcurrentlyBody
    )
    if isinstance(exc, correction_crud.EdgeCorrectionConflict):
        body = EdgeCorrectionConflictBody(
            error="edge_correction_conflict",
            message=str(exc),
            edge_id=exc.edge_id,
            existing_edge_id=exc.existing_edge_id,
        )
    elif isinstance(exc, correction_crud.EdgeCorrectionRefused):
        body = EdgeCorrectionRefusedBody(
            error="edge_correction_refused", message=str(exc), edge_id=exc.edge_id
        )
    else:
        body = EdgeChangedConcurrentlyBody(
            error="edge_changed_concurrently", message=str(exc), edge_id=exc.edge_id
        )
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT, detail=body.model_dump(mode="json")
    )


def _correction_target_not_found(to_id: UUID) -> HTTPException:
    """The 404 for a correction whose new ``to_id`` the caller cannot see."""
    return refusal_error(
        status.HTTP_404_NOT_FOUND,
        RefusalCode.not_found,
        NextActionKind.fix_request,
        f"Work artifact not found: {to_id}",
        discriminator="edge_correction_target_not_found",
    )


# NOTE: declared BEFORE ``/{artifact_id}/kind``, same reason as the PATCH above.
@router.put(
    "/edges/{edge_id}",
    response_model=WorkArtifactEdgeCorrected,
    summary="Correct a recorded edge's relation/to_id/note in place, keeping the old claim",
    responses=CORRECT_EDGE_RESPONSES,
)
async def correct_work_artifact_edge(
    edge_id: UUID,
    payload: WorkArtifactEdgeCorrect,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_audit_actor_user),
) -> WorkArtifactEdgeCorrected:
    """Replace a recorded edge's claim: ``relation``, ``to_id``, ``note``.

    A full replace: all three keys are required (``null`` is a value). The
    edge's identity (``id``, ``from_id``, ``created_at``, ``created_by``) never
    moves. ``source`` becomes ``"corrected"``; ``corrected_at`` /
    ``corrected_by`` / ``corrected_reason`` record this correction and
    ``corrected_replaced`` keeps every claim corrections replaced, oldest first,
    so nothing is silently rewritten. Restating the stored claim
    is an idempotent replay: 200 with ``changed: false``, nothing written, the
    request's ``reason`` NOT recorded.

    Validated like ``POST /{artifact_id}/edges``: a null ``to_id`` only for
    ``spawned_followup``, whose ``note`` must not be blank, and no self-edge
    (422 each).

    **A follow-up's note is its identity**, so changing the note (or making
    another relation a follow-up) is refused when ANY follow-up of the same
    source already records that note, whatever its state or owner. A correction
    that keeps the note and only moves the owner is refused when the new owner
    already holds the finding, or when it would leave a second open copy.

    A follow-up's anchors, size class and closure stay on the row. An edge that
    BECOMES an open follow-up has none of them, and is listed unanchored and
    unclassified until ``PUT /plan-library/edges/{edge_id}/anchors`` sets them.
    A follow-up that carries any of them cannot become another relation.

    **The old claim is free again.** A writer that re-posts it records it as a
    new edge: a follow-up's former note would be a second open follow-up.

    **A ``depends_on`` the runner's plan scanner derived** from a plan's
    ``Depends-On:`` header can be posted again by a later scan. A correction that
    changes ``relation`` or ``to_id`` moves this row off that triple, so the
    re-post records the original claim as a second edge: edit the header first.

    * **404**: no such edge in the caller's organization, or ``to_id`` names no
      artifact the caller can see.
    * **409 ``edge_correction_conflict``**: another edge (``existing_edge_id``)
      already records the new claim.
    * **409 ``edge_correction_refused``**: the edge is a follow-up carrying a
      closure, anchors or a size class that the new relation cannot hold, or a
      resolved follow-up being given an owner.
    * **409 ``edge_changed_concurrently``**: another writer changed the edge
      while this one was being applied. Re-read it and retry. This covers the
      request only: a change made between YOUR read and this request is not
      detected, so read the edge just before correcting it.
    """
    open_target_ok = payload.relation in RELATIONS_ALLOWING_OPEN_TARGET
    if payload.to_id is None and not open_target_ok:
        raise refusal_error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            f"Relation '{payload.relation}' requires a target: supply "
            f"'to_id'. Only '{SPAWNED_FOLLOWUP_RELATION}' may be recorded "
            "with no far end, because the work it names has no artifact yet.",
            discriminator="edge_correction_target_required",
        )
    if open_target_ok and is_blank(payload.note):
        raise refusal_error(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            f"'{SPAWNED_FOLLOWUP_RELATION}' requires a non-empty 'note': it "
            "is the record of what was surfaced.",
            discriminator="edge_correction_note_required",
        )

    org_id = await _resolve_org_id(db, current_user)
    found = await crud.get_edge(db, edge_id, org_id=org_id)
    if found is None:
        raise _edge_not_found(edge_id)
    edge, origin = found

    peer: WorkArtifact | None = None
    if payload.to_id is not None:
        if payload.to_id == edge.from_id:
            raise refusal_error(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                RefusalCode.invalid_request,
                NextActionKind.fix_request,
                "An artifact cannot be linked to itself: a 'depends_on' "
                "self-edge makes the artifact its own unmet dependency and "
                "it can never appear as ready in /candidates.",
                discriminator="edge_correction_self_edge",
            )
        peer = await crud.get_artifact(db, payload.to_id, org_id=org_id)
        if peer is None:
            raise _correction_target_not_found(payload.to_id)

    actor = _actor(current_user)
    try:
        corrected, changed = await correction_crud.correct_edge(
            db,
            edge,
            relation=payload.relation,
            to_id=payload.to_id,
            note=payload.note,
            reason=payload.reason,
            actor=actor,
        )
    except identity_crud.FollowupVanished as exc:
        raise _edge_not_found(edge_id) from exc
    except correction_crud.EdgeCorrectionTargetVanished as exc:
        raise _correction_target_not_found(exc.to_id) from exc
    except (
        correction_crud.EdgeCorrectionConflict,
        correction_crud.EdgeCorrectionRefused,
        correction_crud.EdgeChangedConcurrently,
    ) as exc:
        raise _edge_correction_conflict(exc) from exc

    logger.info(
        "plan_library.edge_corrected"
        if changed
        else "plan_library.edge_correction_replayed",
        edge_id=str(corrected.id),
        from_id=str(corrected.from_id),
        from_slug=origin.slug,
        to_id=str(corrected.to_id) if corrected.to_id is not None else None,
        relation=corrected.relation,
        actor=actor,
    )
    stored = edge_read(
        corrected,
        direction="outgoing",
        peer=peer,
        anchors=(await followups_crud.load_anchors(db, [corrected.id]))[corrected.id],
    )
    return WorkArtifactEdgeCorrected(**stored.model_dump(), changed=changed)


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
