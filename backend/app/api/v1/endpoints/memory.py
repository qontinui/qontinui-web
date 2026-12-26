"""Tenant agentic-memory API — write, hybrid query, supersede, stats.

Phase 1 of ``D:/qontinui-root/plans/2026-07-10-tenant-agentic-memory-web-backend.md``.

Embeddings are CLIENT-supplied on every request path here (Phase 1 of
``2026-07-13-runner-paid-embedding``): no endpoint in this module embeds.
A caller sends its own vector (validated against ``EMBEDDING_DIM`` +
``ACCEPTED_EMBEDDING_MODEL_TAGS`` — a mismatch is a 422, never a silent
wrong-space write) or omits it, in which case the row is stored with a
NULL embedding, stays retrievable through the FTS arm, and is vectorized
later by the reindex sweep. There is deliberately no embed-for-you
fallback.

Endpoints (mounted under ``/api/v1/memory``):

* ``POST /records``                      — batch write (redact → hash →
  quota → dedup-insert; no server-side embed), optionally declaring
  typed graph ``links`` per record (Librarian Phase 4).
* ``GET /records``                       — keyset-paginated list of live
  records (newest-first-stable), with outbound links — the runner
  sync-pull surface.
* ``POST /query``                        — hybrid retrieval: pgvector
  HNSW cosine + websearch FTS, fused with RRF (k=60). The cosine arm
  runs only when the caller supplies ``query_embedding`` (+ its
  ``query_embedding_model``) AND the tenant's corpus is entirely at the
  deployed tag; otherwise the query degrades to FTS-only. The response's
  ``vector_arm`` always says which of the three happened. An opt-in
  third arm (``link_expansion=true``) adds one-hop ``coord.memory_links``
  expansion of the fuse's head, reported in ``link_arm``.
* ``POST /graph``                        — bounded outbound traversal of
  ``coord.memory_links`` from a root record → ``{nodes, edges}``.
* ``GET /records/{id}``                  — one record by id in ANY state
  (live / expired / superseded / tombstoned) — the write-receipt read-back.
* ``POST /records/{id}/supersede``       — insert replacement, end the
  old row's validity.
* ``PUT /records/{id}/hold``             — hold the record out of every
  automatic lifecycle sweep while a human adjudicates it.
* ``DELETE /records/{id}/hold``          — release the hold (records
  "adjudicated and released"; returns the resulting state, not 204).
* ``DELETE /records/{id}``               — tombstone.
* ``GET /stats``                         — usage/quota posture, including
  the count of records currently held.
* ``POST /jobs/claim``                   — a runner claims pending jobs
  of the ``kinds`` it can execute (backend enqueues, runner computes).
* ``POST /jobs/{id}/result``             — the runner posts the job's
  result (success) or a failure reason back. The result's shape is
  dispatched on the JOB's own ``kind``: ``embedding`` writes the posted
  vectors onto the job's target rows; ``synthesis`` inserts the
  ``mental_model`` row and supersedes the cluster members.

Auth (fail-closed): the tenant comes EXCLUSIVELY from the server-side
principal resolved by :func:`get_memory_tenant` — never from the request
body or query. Three credential shapes are accepted, tried in order on
the presented bearer:

1. **Device JWT** (runner) — coord-signed, verified via
   ``coord_jwks_client`` through the same ``_verify_device_jwt``
   machinery as ``get_authenticated_device``; tenant = the token's
   ``tenant_id`` claim (the device's tenant, as in ``GET /devices/me``).
2. **Coord service token** (coord's MCP memory proxy) — validates
   against the SAME coord JWKS but carries ``token_kind ==
   "coord_service"`` + ``sub == "coord-memory-proxy"`` + ``tenant_id``
   (+ optional ``device_id``). Minted by the parallel qontinui-coord PR.
3. **Cognito operator user** (dashboard) — fastapi-users optional
   current-user + ``coord_identity`` home-tenant resolution (honoring
   the ``X-Qontinui-Active-Tenant`` re-scoping header, which
   ``get_coord_identity`` forwards to coord).

The fall-through from 1/2 to 3 is a PROBE, not a rejection: most coord
verification failures mean only "this is not a coord token", and a Cognito
bearer necessarily fails coord verification on its way to succeeding at
step 3. Two failures are excluded, because they are reached only after the
signature verified against a key this coord serves and so PROVE the bearer
is coord-signed: an expired token and a not-yet-valid one both stop here
with the reason named, rather than falling through to be reported as the
generic "Authentication required." — or, where an operator user also
resolves, silently answered 200 as that operator, on a different tenant
than the presented token named.

No credential → 401. Credential valid but no tenant resolvable → 403.

The ``session`` partition is reachable only by the coord service token and
an operator user (:func:`scope_visibility`): a device JWT proves a device,
never a session, so for it the list / by-id / graph reads hide session rows,
query and write refuse a ``session`` scope with 403, and a session row named
by id (by-id read, hold, delete, supersede predecessor) answers the same 404
as an unknown id.

The ``agent`` partition is clamped the same way, one device at a time: a
device JWT reaches only the agent rows keyed on its OWN verified
``device_id``. An omitted agent ``scope_ref`` resolves to that id, a foreign
one is refused 403 on query, write and supersede, and another device's agent
row is hidden from every read and every by-id verb exactly like a session
row (plan ``2026-11-04-web-memory-agent-scope-accepts-any-device-scope-ref``).
"""

from __future__ import annotations

import base64
import binascii
import re
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Any, cast, get_args
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse, Response
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import ValidationError
from sqlalchemy.exc import OperationalError, SQLAlchemyError
from sqlalchemy.exc import TimeoutError as SATimeoutError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    _optional_bearer_scheme,
    _verify_device_jwt,
    current_active_user_optional,
    get_async_db,
)
from app.api.strict_query import StrictQueryRoute
from app.core.refusal import (
    NextActionKind,
    RefusalCode,
    RefusalHTTPException,
    refusal_error,
)
from app.middleware.rate_limit import refusal_headers
from app.models.user import User
from app.schemas.memory import (
    DEFAULT_LIST_LIMIT,
    MAX_LIST_LIMIT,
    ClaimJobsRequest,
    ClaimJobsResponse,
    EmbeddingResultPayload,
    JobResultRequest,
    JobResultResponse,
    LifecycleHoldResponse,
    ListRecordsResponse,
    MemoryAgeFacet,
    MemoryFacets,
    MemoryGraphEdge,
    MemoryGraphNode,
    MemoryGraphRequest,
    MemoryGraphResponse,
    MemoryImportanceFacet,
    MemoryJobOut,
    MemoryKind,
    MemoryLinkOut,
    MemoryQueryRequest,
    MemoryQueryResponse,
    MemoryRecordByIdResponse,
    MemoryRecordIn,
    MemoryRecordOut,
    MemoryRecordState,
    MemoryStatsResponse,
    SupersedeRequest,
    SupersedeResponse,
    SynthesisResultPayload,
    WriteRecordsRequest,
    WriteRecordsResponse,
)
from app.services import memory_store as store
from app.services.coord_identity import get_coord_identity
from app.services.coord_jwks import (
    CoordJWKSUnavailableError,
    CoordTokenExpiredError,
    CoordTokenInvalidError,
    CoordTokenNotYetValidError,
    coord_jwks_client,
    describe_token_rejection,
    jwks_failure_log_fields,
)
from app.services.memory_principal import MemoryPrincipal
from app.services.memory_query import run_query
from app.services.memory_redaction import log_redactions, redact_text
from app.services.memory_write import (
    QuotaExceeded,
    _write_degrading_dangling_provenance,
    write_batch,
)

logger = structlog.get_logger(__name__)

#: ``StrictQueryRoute`` (plan
#: ``2026-09-03-wrong-key-reads-cannot-yield-a-silent-zero``, Phase 4; the
#: mechanism is qontinui-web#1240's, first adopted by the plan-library router):
#: a query key no handler on this router declares is a ``422
#: unknown_query_parameter`` naming the accepted set, not a silently
#: unfiltered ``200``. The measured occurrence was ``GET /records?kind=feedback``
#: — the real filter is ``kinds`` — answering EVERY kind with well-formed,
#: plausible, wrong rows: a confident false positive that suppressed a dedup
#: write. The accepted set per route is derived from each
#: handler's signature (``app/api/strict_query.py``), so adding a ``Query(...)``
#: below needs no registration here.
router = APIRouter(route_class=StrictQueryRoute)

# --------------------------------------------------------------------------
# Auth — the memory principal
# --------------------------------------------------------------------------

# The coord-service-token contract (minted by the parallel qontinui-coord
# PR for its MCP memory proxy): same JWKS/signature as device tokens,
# discriminated by these claims.
COORD_SERVICE_TOKEN_KIND = "coord_service"
COORD_SERVICE_SUBJECT = "coord-memory-proxy"


def _claim_uuid(claims: dict[str, Any], key: str) -> UUID | None:
    raw = claims.get(key)
    if not raw:
        return None
    try:
        return UUID(str(raw))
    except (TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"token {key} claim malformed",
        ) from exc


async def _existing_provenance(
    user_id: UUID | None, device_id: UUID | None
) -> tuple[UUID | None, UUID | None]:
    """Reduce a claim-ASSERTED ``user_id`` to the one that really exists.

    Both facet columns are foreign keys —
    ``coord.memory_records.user_id REFERENCES auth.users(id)`` and
    ``coord.memory_records.device_id REFERENCES coord.devices(device_id)``
    (migration ``provfacets_01``) — so an id that names no row does not
    land a NULL, it raises ``ForeignKeyViolation`` and takes the whole
    write to a 500. That is forbidden by the plan this facet comes from:
    "never reject a write for missing provenance — a memory that fails to
    save is worse than one that is coarsely scoped" (§4.1 item 3).

    **Only the USER id is resolved here, and the asymmetry is a boundary
    rule, not an oversight.** ``auth.users`` is web's OWN schema, so
    reading it costs one session web already owns. The device id lives in
    ``coord.devices`` — coord's schema — and web's read boundary is
    closed against it: web reads coord state over coord's HTTP API, never
    over the ``coord.*`` Postgres schema
    (``backend/tests/test_coord_schema_boundary_guard.py``, whose
    ``READ_BOUNDARY_CLOSED`` invariant is the empty set).

    The cost argument is what actually decides it, and it stands on its
    own. A pre-check is never more than a prediction — the row can go
    between the check and the INSERT — so buying one here with a coord
    HTTP round trip, on the fleet's hottest write path, would pay a real
    price for a window it cannot close. (The boundary is a second,
    independent reason, but a weaker one taken alone: the guard is
    file-granular, so it measures which file a token sits in rather than
    whether a read happens.) The guarantee is made exactly on the insert
    side instead, by :func:`_write_degrading_dangling_provenance`, which
    covers **every** arm and both columns. The device arm's ``device_id``
    was already knowingly left unresolved for that same reason
    (``_verify_device_jwt`` never touches ``coord.devices``); the
    coord-service arm now simply matches it.

    What changes for DIAGNOSIS, stated precisely, because the obvious
    summary overstates it. The reason this function resolved anything at
    all is that coord's ids could be systematically wrong — a different
    keyspace rather than a raced deletion — and that has to be visible
    instead of silent. The USER keyspace is the one genuinely at risk
    (coord carries its own operator ids, and nothing proves they are in
    ``auth.users``' keyspace) and is still checked per request here. For
    the DEVICE column the signal moves rather than widens: it was a
    pre-insert warning on the coord-service arm only, and it is now the
    insert-side degrade log — which already fired on every arm, and now
    also names the offending constraint and the column it dropped. That
    is LATER and rarer than the warning it replaces; what makes it an
    acceptable trade is that coord owns ``coord.devices`` as well as the
    device ids it mints, so the keyspace-mismatch risk this function
    exists to catch is real for users and largely theoretical for
    devices.

    It runs on its OWN session (the ``_verify_device_jwt`` pattern) so a
    failure here can never poison the request's transaction, and ANY
    failure — including the reference table being unreachable — degrades
    rather than raises, because a coarser row beats a lost one.
    """
    if user_id is None:
        return None, device_id

    from sqlalchemy import text as sa_text

    from app.db.session import AsyncSessionLocal

    try:
        async with AsyncSessionLocal() as session:
            row = (
                await session.execute(
                    sa_text(
                        "SELECT u.id AS user_id FROM auth.users u"
                        "  WHERE u.id = CAST(:user_id AS uuid)"
                    ),
                    {"user_id": str(user_id)},
                )
            ).one_or_none()
    except Exception as exc:
        logger.warning(
            "memory_provenance_unresolvable",
            error=str(exc),
            failure=type(exc).__name__,
            note=(
                "could not resolve claimed provenance against its reference "
                "table; writing the record unattributed rather than failing it"
            ),
        )
        return None, device_id

    resolved_user = cast("UUID | None", row.user_id) if row is not None else None
    if resolved_user is None:
        logger.warning(
            "memory_provenance_user_not_found",
            claimed_user_id=str(user_id),
            note=(
                "coord-service token named a user_id with no auth.users row "
                "— degraded to NULL. If this is steady-state, coord is "
                "minting an id from a different keyspace."
            ),
        )
    return resolved_user, device_id


async def _principal_from_service_claims(claims: dict[str, Any]) -> MemoryPrincipal:
    """Validate the coord-service-token contract and extract the tenant."""
    if claims.get("sub") != COORD_SERVICE_SUBJECT:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="coord service token has unexpected subject",
        )
    tenant_id = _claim_uuid(claims, "tenant_id")
    if tenant_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="coord service token carries no tenant_id",
        )
    # Read from the VERIFIED claims, the same way ``tenant_id`` is — never
    # from the request. coord does not yet mint ``user_id`` into
    # ``MemoryProxyClaims`` (the deferred coord half of plan
    # 2026-08-06-user-and-device-facets-on-memories-and-findings Phase 2),
    # so today the user resolves to ``None`` on every proxied write. That
    # is the intended fail-soft: the claim's absence must never raise,
    # because an un-updated coord deploy would otherwise 401 every memory
    # write in the fleet rather than dropping one facet.
    #
    # Shape is not existence, though. This is the ONE arm whose ids are
    # unverified assertions. The user id is resolved against auth.users up
    # front and a dangling one degrades to NULL; the device id is passed
    # through and degraded at INSERT by ``_write_degrading_dangling_provenance``
    # — see ``_existing_provenance`` for the asymmetry.
    user_id, device_id = await _existing_provenance(
        _claim_uuid(claims, "user_id"), _claim_uuid(claims, "device_id")
    )
    return MemoryPrincipal(
        tenant_id=tenant_id,
        device_id=device_id,
        actor="coord_service",
        user_id=user_id,
    )


async def get_memory_tenant(
    request: Request,
    user: User | None = Depends(current_active_user_optional),
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer_scheme),
) -> MemoryPrincipal:
    """Resolve the caller into a tenant-bound :class:`MemoryPrincipal`.

    Fail-closed: 401 with no credential, 403 when the credential is
    valid but resolves to no tenant. The tenant is NEVER accepted from
    the request payload.
    """
    if credentials is not None:
        claims: dict[str, Any] | None
        try:
            claims = await coord_jwks_client.verify_token(credentials.credentials)
        except CoordJWKSUnavailableError as exc:
            # Same diagnosability rule as the WS handshake in devices_ws.py
            # and the device-token dependency in deps.py: the 503 detail
            # below is deliberately vague, so this line is the whole
            # diagnostic surface.
            logger.error("memory_auth_jwks_unavailable", **jwks_failure_log_fields(exc))
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Memory authentication temporarily unavailable.",
            ) from exc
        except (CoordTokenExpiredError, CoordTokenNotYetValidError) as exc:
            # These two arms are reached only AFTER the signature verified
            # against a key this coord actually serves, so the bearer is
            # provably coord-signed — it cannot also be a Cognito token, and
            # falling through would answer a stale device JWT with the
            # generic "Authentication required." at the bottom of this
            # function. That is the same misdiagnosis the `coord_jwks` error
            # split exists to remove, just relocated: the presenter's remedy
            # is to re-mint (expired) or to fix clock drift (not yet valid),
            # and neither is discoverable from "Authentication required."
            #
            # And when an operator user DOES resolve, the old fall-through was
            # worse than unhelpful: it returned 200 as `actor="operator"` on
            # `identity.home_tenant_id` — a silent principal downgrade onto a
            # DIFFERENT tenant than the token's own `tenant_id` claim. A
            # presented credential that verified must not be quietly discarded
            # in favour of an ambient one; that is the half of this argument
            # to keep in mind before reverting it.
            #
            # Deliberately narrower than the base class. A foreign-issuer
            # rejection MUST keep falling through, because a Cognito bearer
            # lands in that arm on the way to a SUCCESSFUL request — see
            # `CoordTokenForeignIssuerError`'s own docstring. The residual
            # `CoordTokenInvalidError` arm (bad signature, malformed header,
            # missing kid) also keeps falling through: it does not prove the
            # token was coord-signed, so Cognito still deserves its turn.
            logger.warning(
                "memory_auth_token_rejected",
                error=str(exc),
                failure=type(exc).__name__,
            )
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=describe_token_rejection(exc),
            ) from exc
        except CoordTokenInvalidError:
            # Not provably a coord-signed token — fall through to Cognito.
            claims = None

        if claims is not None:
            if claims.get("token_kind") == COORD_SERVICE_TOKEN_KIND:
                return await _principal_from_service_claims(claims)

            # Coord-signed but not a service token → device-token path.
            # Reuse the canonical device verification (user resolution +
            # active check) from app.api.deps.
            # ``device_user`` is NOT a discard. ``_verify_device_jwt`` has
            # already resolved and validated the owning human — it 401s a
            # token with no ``user_id`` claim, a malformed one, an unknown
            # user, or an inactive one (app/api/deps.py) — so by the time
            # this line runs the user facet is free, fully verified, and
            # server-side. It used to be bound to ``_device_user`` and
            # thrown away; plan
            # 2026-08-06-user-and-device-facets-on-memories-and-findings
            # §4.1 stops the discard. This is the one arm on which the
            # user facet resolves today.
            device_claims, device_user = await _verify_device_jwt(
                credentials.credentials
            )
            tenant_id = _claim_uuid(device_claims, "tenant_id")
            if tenant_id is None:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="device token carries no tenant_id",
                )
            return MemoryPrincipal(
                tenant_id=tenant_id,
                # SHAPE-checked only, and deliberately not resolved against
                # ``coord.devices``: ``_verify_device_jwt`` never reads that
                # table, so this id is as unverified as the coord-service
                # arm's and lands in the same FK column. The asymmetry is a
                # cost decision, not an oversight — this is the fleet's
                # hottest write path and a lookup here would be one more
                # round trip for a check that a raced deletion defeats
                # anyway. The insert-side guarantee is made exactly, at the
                # write, by ``_write_degrading_dangling_provenance``.
                device_id=_claim_uuid(device_claims, "device_id"),
                actor="device",
                user_id=device_user.id,
            )

    if user is not None:
        identity = await get_coord_identity(request)
        if identity.home_tenant_id is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="tenant_not_resolved",
            )
        return MemoryPrincipal(
            tenant_id=identity.home_tenant_id,
            device_id=None,
            actor="operator",
            # ``user`` is the authenticated ``auth.users`` row this
            # dependency was handed — the same table ``user_id`` FKs to —
            # so this is the identity itself, not a lookup. Deliberately
            # NOT ``identity.operator_id``: that is coord's own operator
            # id from ``GET /admin/coord/me`` and is a different keyspace.
            user_id=user.id,
        )

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Authentication required.",
    )


# --------------------------------------------------------------------------
# The private partitions — which principals may reach them at THIS door
# --------------------------------------------------------------------------

# Principals admitted to every private partition here — the ``session``
# partition whole, and every device's ``agent`` partition. A private
# partition's only enforcement is an exact ``scope_ref`` match, so whoever
# names the ``scope_ref`` makes the access-control decision.
#
# ``session``: this door cannot prove which session a caller is. Proving it
# needs the session's device binding, which lives behind coord's read
# boundary (see ``_existing_provenance`` and
# ``test_coord_schema_boundary_guard.py``).
#
# * ``coord_service`` — coord's memory proxy. coord proves the calling
#   session before it names a ``session`` ``scope_ref`` (plan
#   ``2026-10-30-memory-session-scope-clamp-trusts-an-unproven-caller-session``
#   Phase 1), and clamps ``agent`` to the verified ``device_id`` claim
#   (``clamp_private_scope_ref``), so the proven read goes through coord.
# * ``operator`` — a human's dashboard session, the operator door through
#   which rows written under an unbound session id stay reachable (that
#   plan's D5), and through which every device's agent rows stay reachable.
#
# Everything else — the ``device`` arm, and any actor added later that is
# not listed here — is FAIL CLOSED: withheld the ``session`` partition, and
# clamped to its OWN ``agent`` partition. A device JWT proves a device and a
# user, never a session, and neither the session ids nor the device ids are
# secret (coord surfaces them on the device floor), so taking a named ref
# on trust would let any device read and author into any partition.
_SESSION_PARTITION_ACTORS: frozenset[str] = frozenset({"coord_service", "operator"})

# The partitions withheld WHOLE from a principal outside the set above.
# ``agent`` is not withheld whole: a device owns one agent partition — the
# one keyed on its verified ``device_id`` — and is clamped to it (plan
# ``2026-11-04-web-memory-agent-scope-accepts-any-device-scope-ref``; see
# :func:`scope_visibility`).
_SESSION_PARTITION_SCOPES: frozenset[str] = frozenset({"session"})

_SESSION_PARTITION_REFUSAL = (
    "session-scoped memory is reachable only through coord "
    "(coord_memory_search / coord_memory_record / coord_memory_supersede / "
    "coord_memory_get), which proves the calling session; a {actor} "
    "credential at this door cannot. Use scope 'tenant' for a shared memory."
)

_AGENT_PARTITION_FOREIGN_REFUSAL = (
    "scope 'agent' is a private per-device partition: scope_ref must be your "
    "own device id ({own}), not {given!r}. Records in this scope are "
    "retrievable only by an exact scope_ref match, so naming another device's "
    "would reach memories that are not yours. Omit scope_ref to use your own, "
    "or use scope 'tenant' for a shared memory."
)

_AGENT_PARTITION_UNOWNED_REFUSAL = (
    "scope 'agent' is a private partition keyed on the verified device id, "
    "and this {actor} credential carries none, so it owns no agent "
    "partition. Use scope 'tenant' for a shared memory."
)


def scope_visibility(principal: MemoryPrincipal) -> store.ScopeVisibility:
    """Which rows ``principal`` may see and touch here — computed ONCE per request.

    THE single predicate for both private partitions at this door: every
    route below asks it, and hands the answer to the store, which renders
    it as SQL and as ``ScopeVisibility.hides`` (plan
    ``2026-11-04-web-memory-agent-scope-accepts-any-device-scope-ref`` D1,
    generalising the parent plan's D6).

    The admitted principals see everything — their behaviour is unchanged.
    Every other actor, including an unknown one, is withheld ``session``
    and clamped to its own ``agent`` partition: the lower-cased verified
    ``device_id``, or no agent partition at all when it carries none.
    """
    if principal.actor in _SESSION_PARTITION_ACTORS:
        return store.UNRESTRICTED
    return store.ScopeVisibility(
        exclude_scopes=_SESSION_PARTITION_SCOPES,
        clamp_agent=True,
        own_agent_ref=(
            str(principal.device_id).lower()
            if principal.device_id is not None
            else None
        ),
    )


def _refuse_withheld_scopes(
    principal: MemoryPrincipal, scopes: Iterable[str | None]
) -> None:
    """403 when a request NAMES a scope this principal is withheld whole.

    Used on the write and query paths, where the caller asked for the
    partition explicitly — a refusal that says why is the honest answer
    there. The read-by-id paths HIDE instead (an identical 404), so they
    cannot be used to probe which ids are session rows.
    """
    withheld = scope_visibility(principal).exclude_scopes
    if withheld.intersection(s for s in scopes if s is not None):
        raise refusal_error(
            status.HTTP_403_FORBIDDEN,
            RefusalCode.permission_denied,
            NextActionKind.fix_request,
            _SESSION_PARTITION_REFUSAL.format(actor=principal.actor),
            discriminator="memory_session_scope_withheld",
        )


def _resolve_agent_scope_ref(
    principal: MemoryPrincipal,
    visibility: store.ScopeVisibility,
    scope: str | None,
    scope_ref: str | None,
) -> str | None:
    """The ``scope_ref`` a write or query naming ``scope`` actually runs with.

    Only an ``agent`` scope on a CLAMPED principal is touched; every other
    ``(scope, scope_ref)`` passes through unchanged, so the admitted
    principals behave exactly as before. For a clamped principal (plan
    ``2026-11-04-web-memory-agent-scope-accepts-any-device-scope-ref`` D2,
    mirroring coord's ``clamp_private_scope_ref``):

    * omitted → its own ref (the verified claim);
    * its own, in any letter case → its own ref, canonical lower case, so
      the row lands where the exact-match retrieval of its own ref finds it;
    * any other → 403 ``memory_agent_scope_foreign``;
    * and a principal with no device id owns no agent partition → the same
      403, whatever was named.
    """
    if scope != store.AGENT_SCOPE or not visibility.clamp_agent:
        return scope_ref
    own = visibility.own_agent_ref
    if own is None:
        detail = _AGENT_PARTITION_UNOWNED_REFUSAL.format(actor=principal.actor)
    elif scope_ref is None or scope_ref.lower() == own:
        return own
    else:
        detail = _AGENT_PARTITION_FOREIGN_REFUSAL.format(own=own, given=scope_ref)
    raise refusal_error(
        status.HTTP_403_FORBIDDEN,
        RefusalCode.permission_denied,
        NextActionKind.fix_request,
        detail,
        discriminator="memory_agent_scope_foreign",
    )


_AGENT_SCOPE_REF_REQUIRED_REFUSAL = (
    "scope 'agent' requires a non-empty scope_ref: agent-scoped records are "
    "retrievable only by an exact scope_ref match, so one written without a "
    "ref could never be read back, and no device could claim its jobs. Pass "
    "the owning device id as scope_ref, or use scope 'tenant'."
)


def _require_agent_scope_ref(scope: str | None, scope_ref: str | None) -> None:
    """422 when a WRITE lands in ``agent`` with no (or a blank) ``scope_ref``.

    For EVERY principal, on the resolved pair: a device's omitted ref was
    already resolved to its own by :func:`_resolve_agent_scope_ref`, so this
    bites only an admitted principal (coord service, operator) that omits
    it — mirroring coord's ``(None, None)`` refusal in
    ``clamp_private_scope_ref``. A NULL-ref agent row is invisible to every
    clamped principal, and its reindex job (partition ``agent:``) would be
    claimable by none of them, so it is refused rather than stored.
    """
    if scope != store.AGENT_SCOPE:
        return
    if scope_ref is None or not scope_ref.strip():
        raise refusal_error(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            RefusalCode.invalid_request,
            NextActionKind.fix_request,
            _AGENT_SCOPE_REF_REQUIRED_REFUSAL,
            discriminator="memory_agent_scope_ref_required",
        )


# The not-found answer of every by-id route that HIDES a withheld row: the
# by-id read, the graph root, supersede's predecessor, the two hold verbs and
# delete. A withheld row and an unknown id get this same detail, so none of
# them can probe which ids are session rows.
# It is a WIRE CONTRACT on the by-id read — see ``get_record_by_id``.
_RECORD_NOT_FOUND_IN_TENANT = "memory record not found in your tenant"

_WITHHELD_DUPLICATE_DETAIL = (
    "this content is already stored in a memory this credential cannot "
    "reach, and a tenant holds one live copy of any content, so it was not "
    "written. Write it through coord, or change the content."
)


def _withheld_duplicate_conflict() -> RefusalHTTPException:
    """409 for :class:`store.DedupAgainstWithheldScope` — carries NO id.

    The unique live-content index has no scope column, so the write cannot
    land as a second row, and deduping onto the withheld row would disclose
    its id and merge anchors into it. Raised from inside the request, so
    the session dependency rolls back anything the request already wrote.

    **Accepted residual:** the 409 still tells a device that the exact
    content it sent already exists in a partition it cannot read — an
    equality check on session content. Closing it needs a migration (scope
    in the unique live-content index, or a separate hash namespace for
    session content); recorded as coord finding ``fd4ffbaa`` and as a
    follow-up of plan
    ``2026-10-30-memory-session-scope-clamp-trusts-an-unproven-caller-session``.

    **Accepted residual (2):** the 409 refuses the WHOLE batch, and the
    runner's ``tenant_sync`` treats a 409 as a permanent rejection, so one
    colliding record drops every unrelated record in its batch. Recorded as
    coord finding ``042622ce``; the follow-up is a per-record outcome here or
    a 409-aware retry in the runner.
    """
    return refusal_error(
        status.HTTP_409_CONFLICT,
        RefusalCode.conflict,
        NextActionKind.fix_request,
        _WITHHELD_DUPLICATE_DETAIL,
        discriminator="memory_content_held_in_withheld_scope",
    )


# --------------------------------------------------------------------------
# List-endpoint helpers — keyset cursor codec + kinds query parsing
# --------------------------------------------------------------------------

_VALID_KINDS = frozenset(get_args(MemoryKind))


# The cursor's ``seq`` half, parsed STRICTLY. ``int()`` alone is too
# permissive in two directions and both are reachable from a client-supplied
# query param: it accepts an integer of ANY magnitude (only >4300 digits
# raises), so an out-of-int64 value survives decode and dies downstream at
# ``CAST(:cursor_seq AS bigint)`` as an uncaught asyncpg ``DataError`` — a 500
# where the docstring promises 400 — and it also accepts surrounding
# whitespace, a sign, PEP-515 underscores and non-ASCII digits (``"1_0"`` -> 10,
# ``"٣"`` -> 3), which would make encode/decode a non-inverse. Digits only,
# then a range check.
_CURSOR_SEQ_RE = re.compile(r"\A[0-9]{1,19}\Z")
_MAX_BIGINT = 2**63 - 1


def _encode_cursor(created_at: datetime, seq: int) -> str:
    """Opaque keyset cursor over ``(created_at, seq)``.

    The token's composition is NOT a client contract — it is base64 of an
    internal pair, and callers only ever echo it back. It moved from
    ``(created_at, memory_id)`` to ``(created_at, seq)`` in lockstep with
    ``list_records_page``'s ``ORDER BY``, because a keyset that disagrees
    with its sort skips and repeats rows. Old tokens are NOT accepted:
    a cursor minted before that change decodes as malformed (400), which
    is the honest answer — silently reinterpreting it would page against
    the wrong key.
    """
    raw = f"{created_at.isoformat()}|{seq}"
    return base64.urlsafe_b64encode(raw.encode("utf-8")).decode("ascii")


def _decode_cursor(cursor: str) -> tuple[datetime, int]:
    """Inverse of :func:`_encode_cursor`; 400 on anything malformed."""
    try:
        raw = base64.urlsafe_b64decode(cursor.encode("ascii")).decode("utf-8")
        created_raw, sep, seq_raw = raw.partition("|")
        if not sep:
            raise ValueError("missing separator")
        if not _CURSOR_SEQ_RE.match(seq_raw):
            raise ValueError("seq is not a plain decimal integer")
        seq = int(seq_raw)
        if seq > _MAX_BIGINT:
            raise ValueError("seq out of bigint range")
        return datetime.fromisoformat(created_raw), seq
    except (ValueError, binascii.Error, UnicodeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="malformed cursor",
        ) from exc


def _parse_kinds(raw: list[str] | None) -> list[str] | None:
    """Expand repeatable/CSV ``kinds`` query params; 422 on unknown kinds."""
    if not raw:
        return None
    kinds: list[str] = []
    for item in raw:
        for part in item.split(","):
            part = part.strip()
            if not part:
                continue
            if part not in _VALID_KINDS:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                    detail=f"unknown kind {part!r}",
                )
            if part not in kinds:
                kinds.append(part)
    return kinds or None


# --------------------------------------------------------------------------
# Endpoints
# --------------------------------------------------------------------------


@router.post("/records", response_model=WriteRecordsResponse)
async def write_records(
    payload: WriteRecordsRequest,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> Any:
    """Batch-write memory records (≤100 per request).

    Server-side pipeline per batch: redact → hash → quota check (BEFORE
    insert; 429 on exceed) → ONE set-based insert deduping on
    ``(tenant_id, content_hash)`` against live rows only. Each record
    carries its own caller-computed ``embedding`` (+ ``embedding_model``)
    or neither, in which case that row is stored unvectorized.

    A record naming a scope :func:`scope_visibility` withholds from this
    principal (``session``, for a device JWT), or another device's ``agent``
    partition, refuses the WHOLE batch with 403 before anything is written;
    an ``agent`` record that omits ``scope_ref`` is written into the
    caller's own (:func:`_resolve_agent_scope_ref`). A record whose CONTENT
    is already held by a live row the caller cannot see refuses the batch
    with 409 and no id — see :func:`_withheld_duplicate_conflict`.
    """
    _refuse_withheld_scopes(principal, [rec.scope for rec in payload.records])
    visibility = scope_visibility(principal)
    resolved_records: list[MemoryRecordIn] = []
    for rec in payload.records:
        resolved_ref = _resolve_agent_scope_ref(
            principal, visibility, rec.scope, rec.scope_ref
        )
        _require_agent_scope_ref(rec.scope, resolved_ref)
        resolved_records.append(
            rec
            if resolved_ref == rec.scope_ref
            else rec.model_copy(update={"scope_ref": resolved_ref})
        )
    resolved = payload.model_copy(update={"records": resolved_records})
    try:
        result = await write_batch(db, principal, resolved, visibility)
    except store.DedupAgainstWithheldScope as exc:
        raise _withheld_duplicate_conflict() from exc
    if isinstance(result, QuotaExceeded):
        # Mirror coord's warm-quota 429 shape (sessions.rs).
        return JSONResponse(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            content={
                "error": "memory_quota_exceeded",
                "used_bytes": result.used_bytes,
                "quota_bytes": result.quota_bytes,
                "used_rows": result.used_rows,
                "quota_rows": result.quota_rows,
            },
            # The tenant's storage quota: no window resets it, so no
            # Retry-After — only deleting rows or a larger quota frees it.
            headers=refusal_headers("memory-quota:tenant", "tenant"),
        )
    return result


@router.post("/query", response_model=MemoryQueryResponse)
async def query_records(
    payload: MemoryQueryRequest,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> MemoryQueryResponse:
    """Hybrid retrieval: pgvector cosine + websearch FTS, RRF-fused.

    Optionally a THIRD arm: with ``link_expansion=true`` the endpoint
    fuses twice — once over vector+FTS to pick the top
    :data:`LINK_SEED_COUNT` seeds, then again after one-hop expansion of
    those seeds over ``coord.memory_links``. ``link_arm`` says which of
    ``expanded`` / ``skipped_disabled`` / ``skipped_no_seeds`` happened,
    and a hit reached only that way carries ``link_rank`` with both other
    ranks null. The arm is default-OFF until the recall-efficacy harness
    can say whether it helps.

    All arms are tenant-bound and validity-filtered (tombstones out,
    ``valid_from``/``valid_until`` against now() or ``as_of``).
    ``agent``/``session``-scoped rows are only visible when the request
    names those scopes AND supplies the matching ``scope_ref``.

    ``title_prefix`` is an exact, case-sensitive prefix filter on
    ``title``, ANDed with every arm above. It is the HEAD-RESOLUTION
    door: a dossier head is titled ``DOSSIER <slug> — <issue>`` while its
    contributions and deltas must not share that prefix, so
    ``title_prefix="DOSSIER <slug> —"`` returns the head alone where the
    bare key ranks it behind its own contributions. ``%`` and ``_`` in
    the value are literal.

    The semantic arm needs a vector, and this endpoint never computes
    one. It runs only when the caller supplies ``query_embedding`` (with
    its ``query_embedding_model``) AND this tenant's corpus is entirely
    in the deployed space. Otherwise it is SKIPPED and the result is
    FTS-only. Which of the three happened is reported in ``vector_arm``
    — never inferred, so an FTS-only result can't pass for a hybrid one.

    The mid-migration skip is what makes the model transition atomic per
    tenant: the old and new spaces are not interchangeable, so a
    new-space query is served FTS-only rather than cosine-scored against
    documents the runner-paid reindex has not rewritten yet.

    Every hit carries ``anchor_state``. ``moved`` means the ground truth
    the record is anchored to changed under it: the record is still
    retrievable and normally ranked (§3.2 makes ``moved`` advisory on
    purpose — silently hiding a true memory is the failure mode that
    matters), and the flag is how a reader learns to check.

    ``anchored_to`` is the separate PROACTIVE arm (Phase 5): records
    anchored to the files the caller is touching, ranked by importance x
    freshness, returned in ``anchored_hits`` rather than fused into
    ``hits``. It is gated on ``MEMORY_ANCHORED_RECALL_ENABLED``, which is
    OFF by default; ``anchored_arm`` always says which of ran /
    not_requested / skipped_disabled happened.

    **A zero here is self-describing.** ``hits: []`` used to be the same
    answer for an empty corpus, a mistyped filter, a wrong tenant and a
    retrieval that landed in the anchored arm, so three more REQUIRED
    fields ride on every response:

    * ``live_row_count`` — the tenant's retrieval-live row total,
      counted in this same request on the predicate ``/memory/stats``
      uses. Zero hits against a non-zero count is "your query matched
      none of N"; against zero it is "there is nothing to match".
    * ``query_echo`` — the RESOLVED parameters the arms actually ran
      with, so a defaulted ``scopes``, an ignored-because-absent
      ``scope_ref`` or a ``limit`` the caller never set is visible in the
      answer itself.
    * ``anchored_hit_count`` — so a caller reading only ``hits`` cannot
      read zero off a response that did retrieve records.

    The request body is ``extra="forbid"``: an unrecognized key is a 422
    naming the field rather than a silently wider query.

    ``scopes`` naming a scope :func:`scope_visibility` withholds from this
    principal (``session``, for a device JWT) is a 403: the caller asked for
    a partition this door cannot prove is theirs. ``scopes`` naming
    ``agent`` resolves ``scope_ref`` first (:func:`_resolve_agent_scope_ref`):
    a device's omitted ref becomes its own device id — the retrieval arms
    match agent rows on ``scope_ref = :scope_ref``, so an unresolved
    omission would return no agent row at all — and another device's ref is
    a 403. ``query_echo.scope_ref`` echoes the RESOLVED ref.
    """
    _refuse_withheld_scopes(principal, payload.scopes or [])
    visibility = scope_visibility(principal)
    # Resolved BEFORE the arms run: they are what reads it. The default scopes
    # never include ``agent``, so only a request naming it is resolved.
    if store.AGENT_SCOPE in (payload.scopes or ()):
        scope_ref = _resolve_agent_scope_ref(
            principal, visibility, store.AGENT_SCOPE, payload.scope_ref
        )
        payload = payload.model_copy(update={"scope_ref": scope_ref})
    return await run_query(db, principal, payload, visibility)


@router.get("/records", response_model=ListRecordsResponse)
async def list_records(
    kinds: list[str] | None = Query(default=None),
    since: datetime | None = Query(default=None),
    cursor: str | None = Query(default=None),
    limit: int = Query(default=DEFAULT_LIST_LIMIT, ge=1, le=MAX_LIST_LIMIT),
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> ListRecordsResponse:
    """Keyset-paginated list of the tenant's LIVE records, newest first.

    The runner's sync-pull surface (``POST /query`` requires query_text,
    caps at 50, and relevance-ranks — unusable for a full mirror).
    ``kinds`` is repeatable and/or CSV; ``since`` filters on the
    freshest of updated/created; ``cursor`` is the opaque
    ``(created_at, seq)`` keyset token from the previous page.
    Each record carries its outbound ``links``. Ordering is
    ``created_at DESC, seq DESC`` — newest first in WRITE order (``seq``
    is the monotone write-order key; a batch write shares one
    ``created_at``, so the old ``memory_id`` UUID tiebreak paginated a
    batch in random order) and stable under concurrent writes (new rows
    only ever prepend).

    Rows :func:`scope_visibility` hides from this principal (``session``
    rows and other devices' ``agent`` rows, for a device JWT) are LEFT OUT —
    filtered in SQL, so a page is still ``limit`` rows of what the caller
    may see and the cursor stays exact — and so is a visible row's link
    whose target is one.
    """
    kind_filter = _parse_kinds(kinds)
    cursor_key = _decode_cursor(cursor) if cursor else None
    visibility = scope_visibility(principal)
    rows = await store.list_records_page(
        db,
        tenant_id=principal.tenant_id,
        kinds=kind_filter,
        since=since,
        cursor=cursor_key,
        limit=limit,
        # No caller-named instant — see ``_EFFECTIVE_NOW_SQL``.
        now=None,
        visibility=visibility,
    )
    links_by_source = await store.fetch_outbound_links(
        db,
        principal.tenant_id,
        [r["memory_id"] for r in rows],
        visibility=visibility,
    )
    records = [
        MemoryRecordOut(
            memory_id=row["memory_id"],
            title=row["title"],
            content=row["content"],
            kind=row["kind"],
            scope=row["scope"],
            scope_ref=row["scope_ref"],
            importance=row["importance"],
            content_hash=row["content_hash"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            source=row["source"] or {},
            anchors=row["anchors"] or [],
            anchor_state=row["anchor_state"],
            links=[
                MemoryLinkOut(
                    link_id=link["link_id"],
                    target_id=link["target_id"],
                    relation=link["relation"],
                    description=link["description"],
                    created_at=link["created_at"],
                )
                for link in links_by_source.get(row["memory_id"], [])
            ],
        )
        for row in rows
    ]
    next_cursor = (
        _encode_cursor(rows[-1]["created_at"], rows[-1]["seq"])
        if len(rows) == limit
        else None
    )
    return ListRecordsResponse(
        records=records, count=len(records), next_cursor=next_cursor
    )


@router.get("/records/{memory_id}", response_model=MemoryRecordByIdResponse)
async def get_record_by_id(
    memory_id: UUID,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> MemoryRecordByIdResponse:
    """One record by id, tenant-scoped, in WHATEVER state it is in.

    The read-back half of a write receipt: a caller holding a ``memory_id``
    from ``POST /records`` (or coord's ``coord_memory_record``) resolves it
    here deterministically, without FTS and without the list surface's
    live-only, time-windowed filter. Superseded and tombstoned rows are
    returned, with ``state`` derived from the row's own columns — see
    :class:`MemoryRecordByIdResponse` for the precedence. A tombstoned
    row's ``title`` and ``content`` are withheld (``null``).

    404 when the id does not exist OR belongs to another tenant OR is hidden
    from this principal by :func:`scope_visibility` — the three are
    deliberately indistinguishable. Read-only: does not bump
    ``access_count``.
    """
    visibility = scope_visibility(principal)
    row = await store.get_record_by_id(db, principal.tenant_id, memory_id)
    # A row hidden from this principal answers the SAME 404 as an unknown
    # id, so the by-id read cannot probe which ids are session rows or
    # another device's agent rows (plan 2026-10-30-memory-session-scope-
    # clamp-trusts-an-unproven-caller-session D6, and plan 2026-11-04-web-
    # memory-agent-scope-accepts-any-device-scope-ref D2; coord's
    # ``coord_memory_get`` hides the same way).
    if row is None or visibility.hides(row["scope"], row["scope_ref"]):
        # This detail string is a WIRE CONTRACT: qontinui-coord's
        # `coord_memory_get` (MEMORY_GET_NOT_FOUND_DETAIL in mcp/tools.rs)
        # matches it byte for byte to tell "not in this tenant" from any other
        # 404 (a misrouted base, a gateway). Rewording it here silently moves
        # every real 404 into coord's errors / tool-error path.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_RECORD_NOT_FOUND_IN_TENANT,
        )
    state: MemoryRecordState
    if row["is_tombstone"]:
        state = "tombstoned"
    elif row["superseded_by"] is not None:
        state = "superseded"
    elif row["is_expired"]:
        state = "expired"
    else:
        state = "live"
    # A tombstone is a deletion: the id, state and validity boundary are
    # the receipt's answer, the body is not echoed back.
    withheld = state == "tombstoned"
    return MemoryRecordByIdResponse(
        memory_id=row["memory_id"],
        tenant_id=row["tenant_id"],
        title=None if withheld else row["title"],
        content=None if withheld else row["content"],
        kind=row["kind"],
        scope=row["scope"],
        scope_ref=row["scope_ref"],
        importance=(
            float(row["importance"]) if row["importance"] is not None else None
        ),
        created_at=row["created_at"],
        state=state,
        # The successor's id is withheld when the SUCCESSOR is hidden from
        # this principal: a tenant row superseded into a session or another
        # device's agent partition would otherwise disclose that row's id
        # here. The state still reads ``superseded`` — that much is true and
        # is the predecessor's own fact.
        superseded_by=(
            None
            if visibility.hides(row["successor_scope"], row["successor_scope_ref"])
            else row["superseded_by"]
        ),
        valid_until=row["valid_until"],
    )


@router.post("/graph", response_model=MemoryGraphResponse)
async def memory_graph(
    payload: MemoryGraphRequest,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> MemoryGraphResponse:
    """Bounded outbound traversal of the memory graph from a root record.

    One tenant-bound ``WITH RECURSIVE`` walk over ``coord.memory_links``
    (see :func:`store.graph_edges`): outbound edges from the root, then
    from each reached target, up to ``depth`` (≤5) levels —
    ``relation_filter`` narrows which relations are followed. Cycles are
    safe (the depth cap terminates the recursion; duplicate edges
    collapse). 404 when the root does not exist in the caller's tenant
    (cross-tenant ids are never disclosed).

    A row :func:`scope_visibility` hides from this principal (``session``
    rows and other devices' ``agent`` rows, for a device JWT) is invisible
    to the walk: such a root answers the same 404 as an unknown one, and the
    walk never steps onto such a node — so neither the node nor any edge
    into it, nor anything reached only through it, is returned.
    """
    visibility = scope_visibility(principal)
    root = await store.get_record(db, principal.tenant_id, payload.root_memory_id)
    if root is None or visibility.hides(root["scope"], root["scope_ref"]):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_RECORD_NOT_FOUND_IN_TENANT,
        )
    relations: list[str] | None = (
        [str(rel) for rel in payload.relation_filter]
        if payload.relation_filter
        else None
    )
    edge_rows = await store.graph_edges(
        db,
        tenant_id=principal.tenant_id,
        root_id=payload.root_memory_id,
        depth=payload.depth,
        relations=relations,
        visibility=visibility,
    )
    node_ids: set[UUID] = {payload.root_memory_id}
    for edge in edge_rows:
        node_ids.add(edge["source_id"])
        node_ids.add(edge["target_id"])
    node_rows = await store.fetch_records(db, principal.tenant_id, sorted(node_ids))
    nodes = [
        MemoryGraphNode(
            memory_id=memory_id,
            title=row["title"],
            content=row["content"],
            kind=row["kind"],
            scope=row["scope"],
            importance=float(row["importance"]),
            created_at=row["created_at"],
            source=row["source"] or {},
        )
        for memory_id, row in sorted(node_rows.items(), key=lambda kv: kv[0])
    ]
    edges = [
        MemoryGraphEdge(
            link_id=edge["link_id"],
            source_id=edge["source_id"],
            target_id=edge["target_id"],
            relation=edge["relation"],
            description=edge["description"],
            created_at=edge["created_at"],
        )
        for edge in edge_rows
    ]
    return MemoryGraphResponse(nodes=nodes, edges=edges)


@router.post("/records/{memory_id}/supersede", response_model=SupersedeResponse)
async def supersede_record(
    memory_id: UUID,
    payload: SupersedeRequest,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> SupersedeResponse:
    """Replace a record: insert the successor, end the old row's validity.

    404 for records that don't exist in the caller's tenant (including
    cross-tenant ids — never disclosed). The successor's ``embedding`` is
    the caller's (of the replacement content) or NULL — the old row's
    vector is never inherited, and nothing is embedded server-side.

    ``anchors`` ARE inherited when omitted (unlike ``embedding``) — see
    the comment on the insert below for why the two go opposite ways.
    This is the "superseded, or corrected" arm of the plan's Phase 6.

    A predecessor :func:`scope_visibility` hides from this principal is the
    same 404 as an unknown id — checked BEFORE the payload, because an
    omitted ``scope``/``scope_ref`` INHERITS the predecessor's, so checking
    only the payload would let a device supersede a peer's session (or
    agent) row by id and write the successor into that partition. A payload
    that names a withheld scope itself is a 403.

    The successor's ``(scope, scope_ref)`` is resolved AFTER inheritance:
    when it lands in ``agent``, a missing ref takes the caller's own and a
    foreign one is a 403 (:func:`_resolve_agent_scope_ref`). That closes
    both inheritance holes — keeping an inherited ``agent`` scope while
    naming another device's ref, and moving a tenant predecessor into
    ``agent`` with no ref.
    """
    visibility = scope_visibility(principal)
    old = await store.get_record(db, principal.tenant_id, memory_id)
    # A hidden predecessor answers EXACTLY like an unknown id, so the
    # supersede route cannot probe which ids are private rows (the by-id
    # read hides the same way). Only a payload that itself NAMES a withheld
    # scope gets the explanatory 403 — the caller asked for the partition.
    if old is None or visibility.hides(old["scope"], old["scope_ref"]):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_RECORD_NOT_FOUND_IN_TENANT,
        )
    _refuse_withheld_scopes(principal, [payload.scope])
    successor_scope: str = payload.scope if payload.scope is not None else old["scope"]
    successor_scope_ref = _resolve_agent_scope_ref(
        principal,
        visibility,
        successor_scope,
        payload.scope_ref if payload.scope_ref is not None else old["scope_ref"],
    )
    _require_agent_scope_ref(successor_scope, successor_scope_ref)

    rt = redact_text(payload.title)
    rc = redact_text(payload.content)
    combined = {
        cls: rt.counts.get(cls, 0) + rc.counts.get(cls, 0)
        for cls in {*rt.counts, *rc.counts}
    }
    log_redactions("memory_supersede", combined)

    content_hash = store._content_hash(rc.text)

    # ANCHOR INHERITANCE (plan 2026-07-29-memory-anchored-derived-records,
    # Phase 6's "superseded, or corrected" arm).
    #
    # Omitting `anchors` INHERITS the superseded record's. That is the
    # opposite of what `embedding` does two lines down, and the asymmetry
    # is deliberate: an embedding is a function OF THE CONTENT, so
    # carrying it onto rewritten text makes it a lie about that text. An
    # anchor is not about the content — it names the ARTIFACT the record
    # asserts something about, and superseding is precisely how a record
    # about that artifact gets corrected. The predecessor's binding is
    # therefore still the best available claim about the successor.
    #
    # The decision rests on which way the mistake costs more, and the two
    # directions are not symmetric:
    #
    # * A WRONGLY INHERITED anchor gets the record `moved` (advisory,
    #   still retrievable, normally ranked) or at worst `gone` — which
    #   requires UNANIMITY across every anchor, only HIDES the row, is
    #   never a prune marker, and is un-invalidated automatically by
    #   `anchor_gone_sweep` the moment the verdict is withdrawn. Bounded
    #   and reversible.
    # * A WRONGLY DROPPED anchor is silent and unbounded: the successor
    #   falls back onto the Ebbinghaus curve, earns `source.decayed_at`
    #   around day 207, and `decay_prune` PHYSICALLY DELETES it 90 days
    #   after that. Nothing in the system ever notices the demotion.
    #
    # This is the same "hiding is reversible, deletion is not" rule that
    # made `anchor_gone_at` a distinct marker from `decayed_at`, applied
    # to inheritance. So: inherit by default, and let an explicit `[]`
    # un-anchor a rewrite that genuinely changed subject — the escape
    # hatch is what makes the default safe. A non-empty array REPLACES
    # wholesale rather than merging, because supersede is the explicit
    # human path and "here is what this record is about now" should be
    # authoritative, not additive.
    #
    # `anchor_state` is never inherited: the successor is a new row and
    # takes the column default `none`, so the watcher re-resolves it
    # rather than the row asserting a check that never ran against it.
    inherited_anchors: list[dict[str, Any]] = (
        [a.model_dump(mode="json") for a in payload.anchors]
        if payload.anchors is not None
        else list(old["anchors"] or [])
    )

    # The successor is a NEW row authored by THIS caller, so its provenance
    # is this caller's — not the superseded row's. Same verified-principal
    # source as every other write, and the same insert-side fail-soft: a
    # dangling id degrades the row, never the supersede.
    # ``visibility``: replacement content identical to a live row hidden
    # from this principal must neither dedupe onto that row (its id would
    # come back as ``memory_id`` and be recorded as this record's successor)
    # nor merge anchors into it — 409, with no id.
    try:
        new_id, deduped = await _write_degrading_dangling_provenance(
            db,
            principal,
            lambda user_id, device_id: store.insert_record(
                db,
                tenant_id=principal.tenant_id,
                scope=successor_scope,
                scope_ref=successor_scope_ref,
                kind=payload.kind if payload.kind is not None else old["kind"],
                title=rt.text,
                content=rc.text,
                content_hash=content_hash,
                embedding=payload.embedding,
                embedding_model=payload.embedding_model,
                importance=(
                    payload.importance
                    if payload.importance is not None
                    else float(old["importance"])
                ),
                source=(
                    payload.source
                    if payload.source is not None
                    else (old["source"] or {})
                ),
                anchors=inherited_anchors,
                user_id=user_id,
                device_id=device_id,
                visibility=visibility,
            ),
        )
    except store.DedupAgainstWithheldScope as exc:
        raise _withheld_duplicate_conflict() from exc
    if new_id == memory_id:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=("replacement content is identical to the record being superseded"),
        )
    try:
        await store.mark_superseded(
            db,
            tenant_id=principal.tenant_id,
            old_memory_id=memory_id,
            new_memory_id=new_id,
        )
    except store.SupersedeRefused as exc:
        # The supersede guard rejected the edge: the replacement is not live,
        # or it already points back at this record (which would form a
        # supersede cycle — the 2026-08-04 corruption). This is a conflict with
        # the corpus's current state, not a server fault, so it must not
        # surface as a 500. 409 matches the identical-content case above.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    return SupersedeResponse(
        memory_id=new_id, superseded_memory_id=memory_id, deduped=deduped
    )


@router.put("/records/{memory_id}/hold", response_model=LifecycleHoldResponse)
async def hold_record(
    memory_id: UUID,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> LifecycleHoldResponse:
    """Hold a record out of every AUTOMATIC lifecycle sweep.

    Sets ``source.lifecycle_hold = true``, which the seven automatic
    gates in ``memory_store`` honour: both consolidation supersede paths
    (near-dup and cluster), the in-flight synthesis apply, decay
    invalidate, the physical decay prune, closed-session expiry and the
    MEMORY.md bridge. It does NOT freeze the record against explicit
    action — ``POST /records/{id}/supersede`` and ``DELETE /records/{id}``
    still apply, because overriding a hold is exactly how an adjudication
    lands.

    Idempotent, and appliable to SUPERSEDED and tombstoned records — that
    is the point rather than an oversight. A record wrongly folded away
    by consolidation is the usual reason to hold one, and until a hold
    exists the prune physically deletes such a row once its 90-day grace
    passes.

    404 for records that don't exist in the caller's tenant (cross-tenant
    ids are never disclosed), or that :func:`scope_visibility` hides from
    this principal — the same detail, and nothing written.
    """
    return await _set_hold(memory_id, held=True, principal=principal, db=db)


@router.delete("/records/{memory_id}/hold", response_model=LifecycleHoldResponse)
async def release_record_hold(
    memory_id: UUID,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> LifecycleHoldResponse:
    """Release the hold — the record returns to normal lifecycle management.

    Writes an explicit ``source.lifecycle_hold = false`` rather than
    dropping the key, because ``false`` records "this record was
    adjudicated and released" — a state the lifecycle predicate
    deliberately distinguishes from never having been held, and what
    makes the ``lifecycle_held`` count in ``GET /stats`` a true measure
    of the adjudication backlog rather than of churn.

    Idempotent: releasing an unheld record is a no-op that reports
    ``held=False``. 404 only when the record does not exist in the
    caller's tenant, or is hidden from this principal by
    :func:`scope_visibility` (the same detail; nothing written).
    """
    return await _set_hold(memory_id, held=False, principal=principal, db=db)


async def _set_hold(
    memory_id: UUID,
    *,
    held: bool,
    principal: MemoryPrincipal,
    db: AsyncSession,
) -> LifecycleHoldResponse:
    """Shared body of the two hold verbs — they differ only in ``held``."""
    matched = await store.set_lifecycle_hold(
        db,
        tenant_id=principal.tenant_id,
        memory_id=memory_id,
        held=held,
        now=datetime.now(UTC),
        visibility=scope_visibility(principal),
    )
    if not matched:
        # A row hidden from this principal matched nothing, and answers
        # exactly like an unknown id — nothing was written.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_RECORD_NOT_FOUND_IN_TENANT,
        )
    logger.info(
        "memory_lifecycle_hold_set",
        memory_id=str(memory_id),
        held=held,
    )
    return LifecycleHoldResponse(memory_id=memory_id, held=held)


@router.delete("/records/{memory_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_record(
    memory_id: UUID,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> Response:
    """Tombstone a record (``is_tombstone = true, valid_until = now()``).

    404 for records that don't exist in the caller's tenant, or that
    :func:`scope_visibility` hides from this principal — the same detail
    either way, and the hidden row is left untouched.
    """
    deleted = await store.tombstone_record(
        db,
        principal.tenant_id,
        memory_id,
        visibility=scope_visibility(principal),
    )
    if not deleted:
        # A row hidden from this principal is not tombstoned, and answers
        # exactly like an unknown id.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=_RECORD_NOT_FOUND_IN_TENANT,
        )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _stats_facets(
    db: AsyncSession, tenant_id: UUID, visibility: store.ScopeVisibility
) -> MemoryFacets | None:
    """Content facets, or ``None`` when the read could not complete.

    ``visibility`` is the caller's ``scope_visibility`` answer, applied
    at the source by ``store.facets`` (tallies and title sample alike).

    ``None`` is the honest answer to a degraded read and drives
    ``corpus_complete=False``. The alternative — returning whatever
    partial aggregate came back — is the failure this whole surface
    exists to prevent: a caller cannot tell a partial read from a small
    corpus, so smaller-but-confident numbers are worse than no numbers.
    Same contract coord's ``coord_query_memory_state`` already states:
    unreachable is a blind spot, NEVER an empty confident success.

    Only TRANSIENT infrastructure failures degrade: a statement timeout
    on a very large corpus or a dropped connection
    (:class:`~sqlalchemy.exc.OperationalError`), a pool checkout timeout
    (:class:`sqlalchemy.exc.TimeoutError`), or an ``asyncio`` timeout
    (the builtin :class:`TimeoutError`, which ``asyncio.TimeoutError``
    aliases). Anything else propagates.

    The catch is deliberately NOT ``SQLAlchemyError``. That would swallow
    ``ProgrammingError`` (undefined column or function, syntax error) and
    ``DataError`` — the shapes a genuine defect in the hand-written facets
    SQL, or schema drift after a migration, actually take. Those are not
    degradation; they are permanent, they would silently null the facets
    on EVERY ``/stats`` call for every tenant, and the only trace would be
    a log line. Same reasoning that keeps ``TypeError`` uncaught here: a
    bug must be loud. Let them 500.

    Logged at ``error``, not ``warning``: even the transient arm means the
    surface is currently answering "I could not look", which is worth
    paging on if it persists.

    Called LAST in the handler and rolling back on failure, because a
    failed statement aborts the surrounding transaction: the plumbing
    fields are already read by then, and the rollback leaves the session
    in a state the request-scoped ``commit()`` can still close. The
    rollback is itself guarded — it runs on a connection that may be the
    very thing that just failed, and a raising rollback inside the
    graceful-degradation handler would turn ``/stats`` into a 500, which
    is exactly what this path exists to avoid.
    """
    try:
        facets = await store.facets(db, tenant_id, visibility=visibility)
    except (OperationalError, SATimeoutError, TimeoutError) as exc:
        try:
            await db.rollback()
        except SQLAlchemyError as rollback_exc:
            logger.warning(
                "memory_stats_facets_rollback_failed",
                tenant_id=str(tenant_id),
                error=str(rollback_exc),
            )
        logger.error(
            "memory_stats_facets_degraded",
            tenant_id=str(tenant_id),
            error=str(exc),
        )
        return None
    return MemoryFacets(
        live_row_count=facets.live_row_count,
        by_kind=facets.by_kind,
        by_scope=facets.by_scope,
        age=MemoryAgeFacet(
            p50_days=facets.age.p50_days,
            p90_days=facets.age.p90_days,
            oldest_days=facets.age.oldest_days,
        ),
        importance=MemoryImportanceFacet(
            p50=facets.importance.p50,
            p90=facets.importance.p90,
            above_0_8=facets.importance.above_0_8,
        ),
        recent_titles=facets.recent_titles,
    )


@router.get("/stats", response_model=MemoryStatsResponse)
async def memory_stats(
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> MemoryStatsResponse:
    """Usage + quota posture + content facets for the caller's tenant.

    The quota fields answer "is the plumbing healthy"; ``facets`` answers
    "what is in here" — the read an agent needs BEFORE guessing at query
    vocabulary. ``corpus_complete`` distinguishes a genuinely small
    corpus from a facet read that degraded.

    ``facets`` describes the corpus THIS principal can retrieve: rows
    :func:`scope_visibility` hides (``session`` rows and other devices'
    ``agent`` rows, for a device JWT) are excluded from its counts and its
    title sample. The quota fields
    (``row_count``, ``bytes``, ``lifecycle_held``) and ``embedding_coverage``
    are tenant posture, not content, and still count every row — an
    accepted residual (coord finding ``fd4ffbaa``): a device can see
    ``row_count`` move while its facets do not, which discloses the session
    partition's size and write cadence, though none of its content.
    """
    usage = await store.get_usage(db, principal.tenant_id)
    coverage = await store.embedding_coverage(db, principal.tenant_id)
    held = await store.count_lifecycle_held(db, principal.tenant_id)
    # Scoped to kind='synthesis': the queue now also carries embedding
    # jobs, and these fields say "synthesis".
    job_counts = await store.job_counts(db, principal.tenant_id, kind="synthesis")
    utilization = max(
        usage.bytes / usage.quota_bytes if usage.quota_bytes > 0 else 0.0,
        usage.row_count / usage.quota_rows if usage.quota_rows > 0 else 0.0,
    )
    facets = await _stats_facets(
        db, principal.tenant_id, visibility=scope_visibility(principal)
    )
    return MemoryStatsResponse(
        row_count=usage.row_count,
        bytes=usage.bytes,
        embedding_coverage=coverage,
        quota_bytes=usage.quota_bytes,
        quota_rows=usage.quota_rows,
        quota_utilization=utilization,
        synthesis_jobs_pending=job_counts["pending"],
        synthesis_jobs_claimed=job_counts["claimed"],
        synthesis_jobs_done=job_counts["done"],
        synthesis_jobs_failed=job_counts["failed"],
        lifecycle_held=held,
        facets=facets,
        corpus_complete=facets is not None,
    )


# --------------------------------------------------------------------------
# Memory jobs — backend enqueues, runner executes, backend applies
# --------------------------------------------------------------------------


@router.post("/jobs/claim", response_model=ClaimJobsResponse)
async def claim_jobs(
    payload: ClaimJobsRequest,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> ClaimJobsResponse:
    """A runner claims up to ``limit`` pending jobs of ``kinds`` (tenant-bound).

    Concurrent claims on the same tenant split the queue via
    ``FOR UPDATE SKIP LOCKED`` — no job is ever handed to two runners.
    ``kinds`` is the runner's capability filter: it claims only work it
    can execute. Each job carries what the runner needs and nothing more
    (``job_id`` / ``kind`` / ``target_ids`` / ``input_texts``); the runner
    computes locally and posts back to ``/jobs/{job_id}/result``, never
    reading the memory store directly.
    """
    worker = str(principal.device_id) if principal.device_id else principal.actor
    jobs = await store.claim_jobs(
        db,
        principal.tenant_id,
        limit=payload.limit,
        kinds=list(payload.kinds),
        worker=worker,
        # A job targeting a hidden row is never handed to this principal:
        # its target_ids and input_texts are that row's id and content.
        visibility=scope_visibility(principal),
    )
    return ClaimJobsResponse(
        jobs=[
            MemoryJobOut(
                job_id=job.job_id,
                kind=cast(Any, job.kind),
                target_ids=job.target_ids,
                input_texts=job.input_texts,
            )
            for job in jobs
        ]
    )


@router.post("/jobs/{job_id}/result", response_model=JobResultResponse)
async def submit_job_result(
    job_id: UUID,
    payload: JobResultRequest,
    principal: MemoryPrincipal = Depends(get_memory_tenant),
    db: AsyncSession = Depends(get_async_db),
) -> JobResultResponse:
    """The runner posts a job's result (success) or a failure reason.

    The ``result`` payload is validated against the JOB's own ``kind``
    (read under the row lock), never against a caller-declared one:

    * ``embedding`` -> ``{"embeddings": [[...384], ...],
      "embedding_model": "<tag>"}``: one vector per ``input_texts`` entry
      in the SAME ORDER (that order is the only thing mapping a vector
      onto its row). The vectors are written onto ``target_ids``.
    * ``synthesis`` -> ``{"result_text": "...", "embedding": [...384],
      "embedding_model": "<tag>"}``: the text is redacted, inserted as a
      ``mental_model`` row (``consolidated_from`` = the cluster members,
      importance = best member + 0.1), and the member rows superseded —
      all in one transaction.

    Failure (``failure``): the job is marked failed -> ``recorded``.

    404 when the job is not in the caller's tenant (never disclosed); 409
    when the job exists but is not ``'claimed'`` (already applied,
    requeued by the reaper, or abandoned) — a runner may only post back
    for a job it holds a live claim on; 422 on a result whose shape does
    not match the job (wrong kind, wrong vector count, wrong dimension,
    unaccepted model tag), which leaves the job ``claimed`` so the runner
    can still post a correct result before its lease expires.

    A job with a target :func:`scope_visibility` hides from this principal
    is the same 404 as an unknown job, on the failure path too: such a
    principal may not write onto that row, nor learn the job exists.
    """
    # Dispatch on the STORED kind. The job is locked + its kind checked
    # inside the store call; we must know the kind out here to parse the
    # payload, so a cheap unlocked peek picks the parser and the store's
    # locked re-check is what actually enforces it (a kind cannot change
    # under us — it is set at enqueue and never updated). The peek is also
    # the visibility check: it answers None for a job targeting a row
    # hidden from this principal (a job's targets are fixed at enqueue).
    kind = await store.get_job_kind(
        db, principal.tenant_id, job_id, visibility=scope_visibility(principal)
    )
    if kind is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="memory job not found"
        )

    if payload.failure is not None:
        try:
            ok = await store.record_job_failure(
                db, principal.tenant_id, job_id, payload.failure
            )
        except store.JobNotClaimedError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT, detail=str(exc)
            ) from exc
        if not ok:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="memory job not found",
            )
        return JobResultResponse(status="recorded")

    # Success path — `result` is guaranteed present by the schema
    # validator (exactly one of result / failure).
    assert payload.result is not None

    try:
        if kind == "embedding":
            embedding_result = EmbeddingResultPayload.model_validate(payload.result)
            applied = await store.record_embedding_result(
                db,
                principal.tenant_id,
                job_id,
                embeddings=embedding_result.embeddings,
                embedding_model=embedding_result.embedding_model,
            )
            if applied is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="memory job not found",
                )
        else:
            synthesis_result = SynthesisResultPayload.model_validate(payload.result)
            new_id = await store.record_synthesis_result(
                db,
                principal.tenant_id,
                job_id,
                synthesis_result.result_text,
                embedding=synthesis_result.embedding,
                embedding_model=synthesis_result.embedding_model,
            )
            if new_id is None:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="memory job not found",
                )
    except ValidationError as exc:
        # A malformed `result` for this job's kind. Raised here rather than
        # by FastAPI's own body validation because the expected shape is
        # only knowable once the job's kind is read.
        #
        # `include_context=False` is load-bearing, not cosmetic: pydantic's
        # default `ctx` carries the raw ValueError OBJECT, which is not
        # JSON-serializable — serializing it raises inside the response
        # encoder and turns this clean 422 into a 500. `include_input`
        # would also echo the runner's whole 384-float vector back.
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=exc.errors(
                include_url=False, include_context=False, include_input=False
            ),
        ) from exc
    except store.JobNotClaimedError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT, detail=str(exc)
        ) from exc
    except (store.JobKindMismatchError, store.JobResultShapeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc

    return JobResultResponse(status="applied")
