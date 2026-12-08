"""Tenant-member dev-overview proxy — gates & rollout dashboard backend.

A single read-only proxy endpoint backing the "gates & rollout"
dashboard at ``/admin/coord/gates`` in the operator console. It forwards to
coord's ``GET /coord/dev-overview`` (which emits the gates + rollout
contract consumed by the frontend ``admin-dev-service``).

Auth posture: the tenant-scoped reads (``/admin-dev/overview`` and
``/admin-dev/prs``) are viewable by ANY AUTHENTICATED TENANT MEMBER
(``get_current_active_user_async`` — authn only, no superuser and no coord
role required). The console is a read-only, tenant-scoped VIEW: coord scopes
those gate/rollout/PR queries to the caller's effective tenant on the
forwarded bearer, so it is the tenant-scoping authority and the old
web-side superuser gate was over-restrictive (it contradicted the console's
documented "any tenant member may VIEW, read-only" design). Dropping it does
NOT widen data access — coord still authorizes and scopes by tenant. The
EXCEPTION is ``/admin-dev/release-verdict``, which stays ``require_admin``
(operator-only): the release verdict is fleet-wide operator-infrastructure
state (coord/web service deploys), not tenant-partitioned, so it must not be
opened to tenant members. Mutating routes remain gated elsewhere
(``require_coord_tenant_admin``); this module is
read-only.

Total-outage hardening (Phase 3): the handler must NOT hard-depend on coord
identity resolution succeeding. Earlier this endpoint depended on
``get_tenant_id``, which calls coord ``GET /admin/coord/me`` in the
dependency — when coord is FULLY down that 502s *before* the handler runs,
so the page showed a raw error instead of the friendly "coord unavailable"
banner. Coord scopes the overview to the effective tenant server-side, so no
web-resolved tenant is required on the wire; only the caller bearer and the
tenant-switcher selection header need forwarding. We therefore use a light
dependency (:func:`_capture_bearer_best_effort`) that captures both headers
and best-effort-resolves the cache-key tenant WITHOUT raising on coord-down,
and call ``_proxy_coord_get(..., forward_bearer=True)`` so the headers are
forwarded even when the tenant could not be resolved. The existing
502/503/504 → empty+``coord_error`` degradation then covers total outage too.

Caching: ``/admin-dev/overview`` triggers a live coord eval on every call;
with the frontend auto-poll that is repeated fleet-wide load. A small
in-process TTL cache (:data:`_CACHE_TTL_SECONDS`) keyed by the resolved
tenant_id (``None`` is its own key, so coord-down callers don't share with
resolved ones) serves a fresh cached envelope when available. Only
SUCCESSFUL coord envelopes are cached — degraded/``coord_error`` envelopes
are never cached. The frontend Refresh button passes ``?refresh=1`` to
bypass the cache.

Stale-while-revalidate (deploy resilience): a coord ECS rolling deploy
causes a seconds-long leader failover during which a coord read can time
out. Because the gate/rollout reads are NOT leader-gated (any caught-up
replica serves them from Postgres), the data we just showed is still valid,
so rather than blanking the page we retain the last successful envelope per
view for a longer window (:data:`_LAST_GOOD_TTL_SECONDS`) and serve THAT —
annotated ``coord_reconnecting``/``stale_since``/``last_good_generated_at`` —
on a coord-down error. The frontend shows a subtle "reconnecting" hint over
the live data and auto-recovers; the hard "unavailable" banner is reserved
for a true cold start with no last-known-good. (This SWR applies only to the
overview — the PR list and release-verdict are intentionally uncached and
NOT SWR'd: stale merge-readiness / "is prod current?" state is misleading,
not helpful.)

The proxy plumbing comes from the shared :mod:`app.api.coord_proxy` module
(re-export of the canonical helpers in
``app.api.v1.endpoints.operations``) so this endpoint does not grow a third
private copy of the bearer-capture/forward machinery.
"""

from __future__ import annotations

import asyncio
import time
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel

from app.api.admin_deps import require_admin
from app.api.coord_proxy import (
    _COORD_MERGED_READ_TIMEOUT,
    _COORD_PR_LIST_TIMEOUT,
    ACTIVE_TENANT_HEADER,
    _caller_active_tenant,
    _caller_bearer,
    _extract_caller_token,
    _proxy_coord_get,
    _proxy_coord_post,
)
from app.api.deps import get_current_active_user_async
from app.models.user import User
from app.services.coord_identity import get_coord_identity

router = APIRouter()

# coord-unavailability statuses that the monitoring dashboard degrades over
# rather than propagating: a read-only status page should render a
# "coord unavailable" banner, not a hard 5xx. (Also keeps the Spec CI crawl
# gate green — coord is unreachable in that environment.)
_COORD_DOWN_STATUSES = {502, 503, 504}

# ---- In-process TTL cache (Phase 3) --------------------------------------
#
# The overview is an expensive live coord eval; the frontend auto-polls it.
# A tiny module-level cache keyed by the resolved tenant_id (or ``None``)
# serves a fresh successful envelope without re-hitting coord. Thread-safety
# for the async runtime is provided by a single asyncio.Lock guarding the
# dict. Only successful envelopes are stored — never a ``coord_error``
# degraded envelope (so a transient outage can't pin a stale banner).
_CACHE_TTL_SECONDS = 30.0

# ---- Last-known-good (stale-while-revalidate) ----------------------------
#
# A coord ECS rolling deploy causes a seconds-long leader failover; during it
# a single coord-read timeout used to blank the whole gates/rollout page with
# a hard "coord unavailable — Retry with Refresh" banner. That is poor UX for
# a transient: the reads are NOT leader-gated (any caught-up replica serves
# them straight from Postgres — coord `src/api/gate_routes.rs::list_gates`),
# so the data we showed a moment ago is still valid.
#
# So we retain the LAST successful envelope per cache key for a longer window
# than the 30s freshness TTL, and on a coord-down error we serve THAT —
# annotated as stale/reconnecting — instead of an empty banner. The frontend
# renders a subtle "reconnecting — showing data from Ns ago" hint over the
# live data and auto-recovers, so a deploy never produces a dead page. The
# hard "unavailable" banner is reserved for a true cold start (no last-good
# for this key yet).
#
# Ceiling: beyond ~10 min the data is too old to responsibly present as
# "reconnecting", so we let it expire and fall back to the empty banner. This
# is deliberately distinct from the 30s freshness window — last-good is only
# consulted on the coord-down path, never served as if fresh.
_LAST_GOOD_TTL_SECONDS = 600.0


def _monotonic() -> float:
    """The cache clock: a module seam, so a test can move it without freezing
    the process-wide ``time.monotonic`` (the event loop's clock included)."""
    return time.monotonic()


# cache key (effective_tenant, limit, verdict, include_archived, would_reap,
# cursor, gate_id, q, audience, predicate_kind, muted) ->
# (monotonic_expiry, cached_envelope). The effective tenant is the dashboard
# tenant-switcher selection when present, else the resolved home tenant — so
# two selections never serve each other's cached page.
# EVERY forwarded page control is part of the key so different views (and
# different pages of one view) never serve each other's cached or
# last-known-good page: a filter or cursor left out of the key would hand one
# view's rows to another.
_CacheKey = tuple[
    str | None,
    int,
    str | None,
    bool,
    bool,
    str | None,
    str | None,
    str | None,
    str | None,
    str | None,
    bool | None,
]
_overview_cache: dict[_CacheKey, tuple[float, dict[str, Any]]] = {}
# Last-known-good store: same key, a longer (~10 min) monotonic expiry. Only
# successful coord envelopes are ever stored here (written by `_cache_set`).
_last_good_cache: dict[_CacheKey, tuple[float, dict[str, Any]]] = {}
# Positions in :data:`_CacheKey` that eviction reads. They must follow the
# tuple ``get_dev_overview`` builds: reordering that tuple means updating these
# (test_eviction_reads_the_key_positions_the_handler_builds pins them).
_K_CURSOR = 5
_K_GATE_ID = 6
_K_Q = 7
# Search and by-id keys read again after their first write (a cache hit, or a
# rewrite of a key either store still holds): mostly a polled search or the
# Linked gate's by-id poll, but also a search typed again, or re-run by
# Refresh (a refresh skips the cache read and still rewrites), while the
# last-known-good store holds it. A one-off keystroke stays out.
# :func:`_eviction_tier` keeps them with the view pages. Cursor pages are
# never promoted. Pruned to the keys either store still holds on every bound.
_reread_keys: set[_CacheKey] = set()


def _note_reread(key: _CacheKey) -> None:
    """Record that a search or by-id ``key`` was read again (not a cursor)."""
    if key[_K_CURSOR] is None and (
        key[_K_Q] is not None or key[_K_GATE_ID] is not None
    ):
        _reread_keys.add(key)


_cache_lock = asyncio.Lock()

# Upper bound on entries per TENANT in each store. The key carries free-text
# ``q`` and the opaque paging ``cursor``, so every debounced search string and
# every "Load more" page is a distinct key holding a full envelope (up to 500
# gate rows). A read only drops ITS OWN expired key, and the last-good store is
# read only while coord is down, so without a bound both dicts grow for the
# worker's life. Every write therefore sweeps expired entries and, past a cap,
# evicts (see :func:`_bound_store` for the order).
_CACHE_MAX_ENTRIES = 256

# Upper bound on gate rows held per TENANT in each store, summed over its
# entries. The entry cap alone does not bound memory: one entry can hold a
# 500-row envelope (the Needs-operator walk caches one per cursor on every
# poll), so 256 of them is ~128k rows. Rows are what an envelope's size scales
# with, so the stores are bounded by them too.
_CACHE_MAX_ROWS = 5_000

# The whole store's bounds, over every tenant: two tenants' full budgets. The
# caps are per tenant first so one tenant's searches or walk cannot evict
# another tenant's views; this ceiling keeps the worker bounded however many
# tenants read the page. (The two stores hold the same envelope objects, so
# these bound the resident rows too, not twice them.)
_CACHE_MAX_ENTRIES_TOTAL = 512
_CACHE_MAX_ROWS_TOTAL = 10_000


def _empty_overview(detail: str, status: int | None = None) -> dict[str, Any]:
    """A valid (empty) dev-overview envelope annotated with ``coord_error``.

    Shape matches coord's ``{generated_at, gates, counts, rollouts}`` contract
    so the frontend types stay valid; ``coord_error`` (an optional field the
    page surfaces as a banner) explains why the data is empty, and
    ``coord_error_status`` names the proxy status it replaced (502 coord not
    reachable, 503 unavailable, 504 coord timed out; ``None`` when unknown).
    The envelope is a 200, so without that field a coord timeout cannot be
    told from an outage by the page.
    """
    return {
        "generated_at": datetime.now(UTC).isoformat(),
        "gates": [],
        "counts": {
            "total": 0,
            "open": 0,
            "cleared": 0,
            "cleared_today": 0,
            "failed": 0,
            "stale": 0,
            "muted": 0,
            "snoozed": 0,
            "archived": 0,
            # Required by the frontend's `GateCounts` and rendered unguarded by
            # SummaryCards. Omitting it is the same envelope-drift that made the
            # `auto_merge` buckets crash this page: a hand-written "shape matches
            # coord's contract" fallback is a wire consumer too, and nothing
            # typechecks it against the real one.
            "would_reap": 0,
        },
        "rollouts": {
            "auto_merge": {"enabled": [], "disabled": []},
            # Tenant-level `auto_merge_enabled` is UNKNOWN on the coord-down
            # path — `null`, not `false`. Guessing `false` here would render
            # "tenant has not opted in" as a fact during an outage.
            "auto_merge_enabled": None,
            "features": [],
        },
        "coord_error": detail,
        "coord_error_status": status,
    }


def _degraded_with_last_good(
    detail: str, last_good: dict[str, Any], status: int | None = None
) -> dict[str, Any]:
    """Serve the last-known-good envelope annotated as stale/reconnecting.

    Used on the coord-down path when we still hold a recent successful
    envelope for this view. Returns a *copy* of ``last_good`` (never mutates
    the cached dict, which is shared) with three staleness markers added:

    * ``coord_reconnecting`` — the page renders a subtle "reconnecting" hint
      over the live data instead of the hard "unavailable" banner.
    * ``last_good_generated_at`` — coord's ``generated_at`` from when the data
      was actually produced, so the page can show a truthful "data from Ns
      ago" without the auto-poll resetting an "updated just now" stamp.
    * ``coord_error`` — kept (the reason) so telemetry and the cold-start
      banner path stay consistent; the page branches on ``coord_reconnecting``
      first, so a present-data degrade never shows the hard banner.
    * ``coord_error_status`` — the proxy status the degrade replaced, as in
      :func:`_empty_overview`.

    ``gates`` / ``counts`` / ``rollouts`` are carried through from
    ``last_good`` unchanged — that is the whole point.
    """
    return {
        **last_good,
        "coord_reconnecting": True,
        "stale_since": datetime.now(UTC).isoformat(),
        "last_good_generated_at": last_good.get("generated_at"),
        "coord_error": detail,
        "coord_error_status": status,
    }


async def _capture_bearer_best_effort(request: Request) -> str | None:
    """Capture the caller bearer + tenant selection; never raise.

    Replaces the hard ``get_tenant_id`` dependency. It performs three jobs —
    (a) capture the caller's Cognito bearer into the request-scoped
    ContextVar that ``_proxy_coord_get`` forwards, (b) capture the dashboard
    tenant-switcher selection (``X-Qontinui-Active-Tenant``) into the
    ContextVar ``_tenant_headers`` forwards, so coord re-scopes the
    operator's context to the selected tenant (membership-validated
    coord-side by ``auth::apply_active_tenant_override``), and (c) return
    the effective-tenant cache key — but it NEVER raises when coord is
    unreachable.

    * The bearer + selection captures are unconditional and run first, so
      the forwarded headers survive even if identity resolution fails.
    * The returned key is the VALIDATED effective tenant: the switcher
      selection when the operator is a member of it (matched against
      ``identity.tenants``, mirroring coord's
      ``auth::apply_active_tenant_override`` membership gate and
      ``_effective_tenant_roles``), else the home tenant. The raw header
      must NEVER key the shared cache: coord silently serves HOME-tenant
      data for a non-member selection, so a raw-header key would let one
      operator's home envelope be served to a different operator who
      legitimately selected that tenant (cross-tenant cache poisoning).
    * On a coord-down failure (502/504) or an unresolved-operator 403 the
      error is swallowed and ``None`` is returned — the handler treats
      ``None`` as "identity unknown: bypass the shared cache entirely"
      (no read, no write, no last-known-good) while still forwarding the
      bearer (``forward_bearer=True``) so the overview's own degradation
      surfaces the banner.

    This is NOT an auth gate — the handler's authn dependency
    (``get_current_active_user_async``, any authenticated tenant member) is
    the web-side gate and is unaffected; coord scopes the data by tenant.
    """
    _caller_bearer.set(_extract_caller_token(request))
    selection = (request.headers.get(ACTIVE_TENANT_HEADER) or "").strip() or None
    _caller_active_tenant.set(selection)
    try:
        identity = await get_coord_identity(request)
    except HTTPException:
        # coord unreachable (502/504), unresolved operator (403), or any
        # other coord-side error — identity unknown, so the caller must
        # not touch the shared cache. Forward the bearer anyway and let
        # the proxy's degradation handle a true outage.
        return None
    if identity.home_tenant_id is None:
        return None
    effective = identity.home_tenant_id
    if selection:
        for t in identity.tenants:
            if str(t.tenant_id) == selection or t.slug == selection:
                effective = t.tenant_id
                break
    return str(effective)


@router.get("/admin-dev/overview")
async def get_dev_overview(
    refresh: bool = Query(
        default=False,
        description="Bypass the ~30s in-process cache and refetch from coord.",
    ),
    limit: int = Query(
        default=200,
        ge=1,
        le=500,
        description="Max gates in the page (coord orders OPEN-first, so the "
        "actionable + ETA-bearing gates surface within the cap).",
    ),
    verdict: str | None = Query(
        default=None,
        pattern="^(open|cleared|failed|misconfigured|withdrawn)$",
        description="Optional verdict filter; omit for all (still open-first, "
        "and not pageable). With a verdict, coord pages newest first by keyset "
        "cursor.",
    ),
    include_archived: bool = Query(
        default=False,
        description="Include reaper-archived (archived_at IS NOT NULL) gates in "
        "the page. Omitted/false ⇒ live gates only (the default hot path).",
    ),
    would_reap: bool = Query(
        default=False,
        description="Restrict to the Tier-4 SHADOW would-reap set "
        "(shadow_reap_signal IS NOT NULL) — the gates the reaper would reap if "
        "armed live, each carrying its cited abandonment signal. Omitted/false "
        "⇒ no shadow filter.",
    ),
    cursor: str | None = Query(
        default=None,
        min_length=1,
        max_length=1024,
        description="Keyset cursor: the `next_cursor` of a previous answer of "
        "the SAME query (coord's CURSOR_MAX_TOKEN_LEN is 1024). Coord refuses a "
        "cursor minted under other filters with 400 `cursor_malformed`.",
    ),
    gate_id: str | None = Query(
        default=None,
        pattern="^[0-9a-fA-F-]{8,36}$",
        description="Read one gate by full id, or the gates whose id starts "
        "with a hex prefix. This pattern admits 8 to 36 characters, each a "
        "hex digit or a hyphen; coord validates the shape and refuses fewer "
        "than 8 hex digits with 400 `gate_id_malformed`. Ignores every other "
        "filter, so a cleared or archived gate is returned.",
    ),
    q: str | None = Query(
        default=None,
        min_length=1,
        max_length=200,
        description="Server-side search: id prefix, plan, phase, resource, "
        "claim kind, work unit id, an approval's question and continuation "
        "text.",
    ),
    audience: str | None = Query(
        default=None,
        pattern="^(operator|agent)$",
        description="Filter on the gate's clearance audience.",
    ),
    predicate_kind: str | None = Query(
        default=None,
        pattern="^[a-z_]{1,64}$",
        description="Filter on the gate predicate's kind tag (coord validates "
        "membership).",
    ),
    muted: bool | None = Query(
        default=None,
        description="true = only muted gates, false = only unmuted; omit for both.",
    ),
    tenant_key: str | None = Depends(_capture_bearer_best_effort),
    _user: User = Depends(
        get_current_active_user_async
    ),  # any authenticated tenant member
) -> Any:
    """Proxy coord's ``GET /coord/dev-overview`` (gates + rollout overview).

    Returns coord's JSON envelope verbatim — the
    ``{generated_at, gates, rollouts}`` contract the frontend
    ``admin-dev-service`` types against. The caller bearer AND the dashboard
    tenant-switcher selection (``X-Qontinui-Active-Tenant``) are forwarded,
    so coord authorizes on the operator identity and scopes the overview to
    the selected tenant (coord's ``/coord/dev-overview`` filters every gate/
    rollout query by the effective tenant). ``tenant_key`` is the VALIDATED
    effective tenant (membership-checked selection, else home tenant) and is
    used solely as the cache key — two tenants never share a cache entry.
    ``None`` (identity resolution failed) bypasses the shared cache
    entirely, never sharing an entry with anyone.

    Caching: a fresh successful envelope is served from a ~30s in-process
    cache; ``?refresh=1`` bypasses it (the frontend Refresh button passes
    it). Degraded ``coord_error`` envelopes are never cached.

    When coord is unreachable/degraded (connect-refused → 502, timeout →
    504, etc.) the endpoint returns an empty envelope annotated with
    ``coord_error`` rather than re-raising the 5xx, so the dashboard renders
    a clear "coord unavailable" state instead of a broken page. Because
    identity resolution no longer hard-fails the request, this covers a TOTAL
    coord outage too (not just the case where ``/admin/coord/me`` happened to
    succeed). The Spec CI crawl, which runs without a live coord, stays green.
    """
    # ``tenant_key is None`` = identity unknown (coord-down / unresolved
    # operator): bypass the SHARED cache entirely — reading or writing it
    # without a validated tenant would let one operator's envelope be
    # served to another (cross-tenant cache poisoning).
    use_cache = tenant_key is not None
    cache_key: _CacheKey = (
        tenant_key,
        limit,
        verdict,
        include_archived,
        would_reap,
        cursor,
        # coord drops hyphens from the id it matches and lowercases it
        # (GateIdSel::parse): one key per id, however it is written.
        gate_id.replace("-", "").lower() if gate_id is not None else None,
        q,
        audience,
        predicate_kind,
        muted,
    )
    if not refresh and use_cache:
        cached = await _cache_get(cache_key)
        if cached is not None:
            return cached

    # Forward the page controls to coord (the shared `_proxy_coord_get` already
    # threads `params` onto the query string). `verdict` is omitted when None;
    # `include_archived` is sent as `1` only when set (live-only is the default).
    params: dict[str, Any] = {"limit": limit}
    if verdict is not None:
        params["verdict"] = verdict
    if include_archived:
        params["include_archived"] = 1
    if would_reap:
        params["would_reap"] = 1
    # The paging and filter keys are forwarded only when set, verbatim. A coord
    # that predates them ignores them (its extractor is lenient), and the page
    # detects that from the `filters_applied` / `cursor_applied` echoes rather
    # than presenting an unfiltered page as a filtered answer.
    if cursor is not None:
        params["cursor"] = cursor
    if gate_id is not None:
        params["gate_id"] = gate_id
    if q is not None:
        params["q"] = q
    if audience is not None:
        params["audience"] = audience
    if predicate_kind is not None:
        params["predicate_kind"] = predicate_kind
    if muted is not None:
        params["muted"] = "true" if muted else "false"

    try:
        envelope = await _proxy_coord_get(
            "/coord/dev-overview",
            params=params,
            forward_bearer=True,
        )
    except HTTPException as exc:
        if exc.status_code in _COORD_DOWN_STATUSES:
            detail = exc.detail if isinstance(exc.detail, str) else "coord unavailable"
            # Stale-while-revalidate: if we still hold a recent successful
            # envelope for this view, serve it annotated as reconnecting so a
            # transient (a coord deploy's leader failover) never blanks the
            # page. Only a true cold start (no last-good) falls back to the
            # hard "unavailable" banner. Degraded envelopes are never cached.
            # Identity-unknown callers skip last-good too (shared store).
            last_good = await _last_good_get(cache_key) if use_cache else None
            if last_good is not None:
                return _degraded_with_last_good(
                    detail, last_good, status=exc.status_code
                )
            return _empty_overview(detail, status=exc.status_code)
        raise

    # Only cache a successful coord envelope (never a degraded one), and
    # only under a validated tenant key.
    if use_cache and isinstance(envelope, dict) and "coord_error" not in envelope:
        await _cache_set(cache_key, envelope)
    return envelope


def _empty_prs(detail: str) -> dict[str, Any]:
    """A valid (empty) open-PRs envelope annotated with ``coord_error``.

    Mirrors :func:`_empty_overview`'s degradation convention: the shape
    matches coord's ``{prs, total}`` contract so the frontend types stay
    valid, and ``coord_error`` (an optional field the page surfaces as a
    banner) explains why the data is empty. Returned instead of re-raising a
    coord-down 5xx so the dashboard renders a "coord unavailable" state
    rather than a broken page.
    """
    return {
        "prs": [],
        "total": 0,
        "coord_error": detail,
    }


@router.get("/admin-dev/prs")
async def get_prs(
    include_merged: int = Query(
        default=0,
        ge=0,
        le=24 * 30,
        description="When >0, ask coord to include recently-merged PRs (with "
        "per-PR deploy_state) in the list, not just open PRs. 0 (default) "
        "preserves the open-PRs-only behavior. coord honors this only after "
        "its own per-PR-deploy-state PR lands; forwarding it is harmless "
        "before then.",
    ),
    merged_count_hours: int = Query(
        default=0,
        ge=0,
        le=24 * 30,
        description="When >0, ask coord to add `merged_recent_count` (how many "
        "PRs landed in the last N hours) to the envelope — the cheap count "
        "without the expensive per-PR deploy classification `include_merged` "
        "does. Independent of `include_merged`; harmless against a coord that "
        "predates it (the field is simply absent).",
    ),
    _tenant_key: str | None = Depends(_capture_bearer_best_effort),
    _user: User = Depends(
        get_current_active_user_async
    ),  # any authenticated tenant member
) -> Any:
    """Proxy coord's ``GET /pr-merge/prs`` (open PRs + merge status).

    Pure passthrough: returns coord's JSON envelope verbatim — the
    ``{prs, total}`` contract where each PR is already enriched coord-side
    with a typed ``merge_status`` + ``blocking_summary`` (coord owns that
    shape; the web side computes nothing and renames nothing). The caller
    bearer and the tenant-switcher selection are forwarded so coord
    authorizes on the operator identity and scopes the list to the
    effective tenant; the dependency is retained purely for those
    header captures.

    Mirrors ``get_dev_overview``'s auth + degradation posture exactly: the
    web-side gate is authn only (``get_current_active_user_async`` — any
    authenticated tenant member; coord scopes the list to the caller's
    effective tenant), the bearer is captured best-effort so a coord-down
    identity resolution never 502s in the dependency, and
    ``forward_bearer=True`` forwards the bearer even when the tenant is
    unresolved. When coord is unreachable/degraded
    (connect-refused → 502, timeout → 504, etc.) the endpoint returns an
    empty ``{prs, total, coord_error}`` envelope rather than re-raising the
    5xx, so the dashboard renders a clear "coord unavailable" state.

    Unlike the overview, this list is NOT cached: it reflects fast-moving PR
    + CI state where stale data is misleading on a merge-readiness dashboard.
    """
    # Forward each param to coord only when set (>0) so the default request is
    # byte-for-byte the legacy open-PRs-only call. The shared
    # `_proxy_coord_get` threads `params` onto the query string. coord adds
    # `deploy_state`/`deploy_lag_secs`/`deployed_surface` to each PR row when
    # honoring `include_merged`, and a top-level `merged_recent_count` when
    # honoring `merged_count_hours`; this proxy returns coord's envelope
    # verbatim (no field whitelist/rename), so both pass through unchanged.
    params: dict[str, Any] = {}
    if include_merged > 0:
        params["include_merged"] = include_merged
    if merged_count_hours > 0:
        params["merged_count_hours"] = merged_count_hours
    try:
        envelope = await _proxy_coord_get(
            "/pr-merge/prs",
            params=params or None,
            forward_bearer=True,
            # Neither read fits the 5s default: see `_COORD_MERGED_READ_TIMEOUT`
            # and `_COORD_PR_LIST_TIMEOUT`. At 5s this route's coord-down
            # handler below turned the resulting 504 into an EMPTY envelope
            # (only `coord_error` says why), so the page showed no PRs and no
            # failure.
            timeout=(
                _COORD_MERGED_READ_TIMEOUT
                if include_merged > 0
                else _COORD_PR_LIST_TIMEOUT
            ),
        )
    except HTTPException as exc:
        if exc.status_code in _COORD_DOWN_STATUSES:
            detail = exc.detail if isinstance(exc.detail, str) else "coord unavailable"
            return _empty_prs(detail)
        raise
    return envelope


def _empty_release_verdict(detail: str) -> dict[str, Any]:
    """A valid (empty) release-verdict envelope annotated with ``coord_error``.

    Mirrors :func:`_empty_prs`'s degradation convention: the shape matches
    coord's release-verdict contract (``{verdict: {surfaces: [...]}}``) so the
    frontend type stays valid, and ``coord_error`` (an optional field the strip
    surfaces) explains why the data is empty. Returned instead of re-raising a
    coord-down 5xx so the deploy-status strip renders a "deploy status
    unavailable" state rather than emitting a 5xx that fails the crawl gate.
    """
    return {"verdict": {"surfaces": []}, "coord_error": detail}


@router.get("/admin-dev/release-verdict")
async def get_release_verdict(
    _tenant_key: str | None = Depends(_capture_bearer_best_effort),
    _admin: User = Depends(
        require_admin
    ),  # operator-only: verdict is fleet-wide, not tenant-scoped
) -> Any:
    """Proxy coord's ``GET /coord/twin/release/verdict`` (per-surface deploy state).

    Pure passthrough backing the always-visible deploy-status strip atop
    ``/admin/coord/prs``: returns coord's release-verdict envelope verbatim —
    the ``{verdict: {surfaces: [{components: {...}}]}}`` contract where each
    surface's per-surface drift state lives in ``surfaces[i].components`` (coord
    owns that shape; the web side computes nothing and renames nothing). The
    verdict is fleet-wide (deploy surfaces are not per-tenant); the caller
    bearer + tenant-switcher selection are forwarded so coord authorizes on
    the operator identity; the dependency is retained purely for those
    header captures.

    Auth: ``require_admin`` (operator/superuser) — UNLIKE ``get_overview`` /
    ``get_prs``, this read is NOT relaxed to tenant members. The release
    verdict is fleet-wide (deploy surfaces are the operator's own services —
    coord/web — not per-tenant), so it carries no tenant-scoped meaning for a
    developer and coord does not tenant-partition it; opening it to any member
    would expose operator infrastructure state cross-tenant. It shares
    ``get_prs``'s degradation posture: the bearer is captured best-effort so a
    coord-down identity resolution never 502s in the dependency, and
    ``forward_bearer=True`` forwards the bearer even when the tenant is
    unresolved. When coord is unreachable/degraded (connect-refused → 502,
    timeout → 504, etc.) the endpoint returns an empty
    ``{verdict: {surfaces: []}, coord_error}`` envelope rather than re-raising
    the 5xx, so neither the Spec CI crawl gate (which runs without a live coord)
    nor the dashboard ever sees a 5xx.

    Like ``get_prs``, this is NOT cached: it reflects fast-moving per-surface
    deploy state where stale data is misleading on a "is prod current?" strip.
    """
    try:
        envelope = await _proxy_coord_get(
            "/coord/twin/release/verdict",
            forward_bearer=True,
        )
    except HTTPException as exc:
        if exc.status_code in _COORD_DOWN_STATUSES:
            detail = exc.detail if isinstance(exc.detail, str) else "coord unavailable"
            return _empty_release_verdict(detail)
        raise
    return envelope


async def _cache_get(key: _CacheKey) -> dict[str, Any] | None:
    """Return a non-expired cached envelope for ``key`` or ``None``."""
    now = _monotonic()
    async with _cache_lock:
        entry = _overview_cache.get(key)
        if entry is None:
            return None
        expiry, envelope = entry
        if expiry <= now:
            # Stale — drop it so the dict doesn't accumulate dead keys.
            _overview_cache.pop(key, None)
            return None
        _note_reread(key)
        return envelope


async def _cache_set(key: _CacheKey, envelope: dict[str, Any]) -> None:
    """Store a successful ``envelope`` for ``key``.

    Writes both the ~30s freshness cache (the auto-poll fast path) and the
    ~10min last-known-good store (consulted only on the coord-down path for
    stale-while-revalidate). Callers must only pass a successful coord
    envelope here — never a ``coord_error`` degraded one.
    """
    now = _monotonic()
    async with _cache_lock:
        # A rewrite promotes only a key a store still holds live: an entry
        # past its expiry that no write has swept yet does not count.
        if any(
            held is not None and held[0] > now
            for held in (_last_good_cache.get(key), _overview_cache.get(key))
        ):
            _note_reread(key)
        else:
            # A first write of this life: a promotion from a previous one
            # (kept because no write swept its expired entries) is dropped.
            _reread_keys.discard(key)
        _overview_cache[key] = (now + _CACHE_TTL_SECONDS, envelope)
        _last_good_cache[key] = (now + _LAST_GOOD_TTL_SECONDS, envelope)
        _bound_store(_overview_cache, now, keep=key)
        _bound_store(_last_good_cache, now, keep=key)
        _reread_keys.intersection_update(
            _overview_cache.keys() | _last_good_cache.keys()
        )


def _eviction_tier(key: _CacheKey) -> int:
    """How cheap an entry is to lose: lower tiers are evicted first.

    0: a search (``q``) or a by-id lookup (``gate_id``) read once, a typed
    value nobody has read again. 1: a later page of a view (``cursor``).
    2: a view's first page, or a search or by-id first page read again since
    its first write (:data:`_reread_keys`: a polled search, the Linked gate's
    poll, or a search typed again or refreshed) — the reads whose
    last-known-good keeps the page on screen through a coord blip. A cursor
    page is never promoted however often it is read.
    """
    if key in _reread_keys:
        return 2
    if key[_K_Q] is not None or key[_K_GATE_ID] is not None:
        return 0
    if key[_K_CURSOR] is not None:
        return 1
    return 2


def _bound_store(
    store: dict[_CacheKey, tuple[float, dict[str, Any]]],
    now: float,
    keep: _CacheKey | None = None,
) -> None:
    """Drop expired entries, then evict past the caps, never ``keep``.

    Called under :data:`_cache_lock` on every write, with ``keep`` the key just
    written. Eviction order is (:func:`_eviction_tier`, oldest write first):
    within one store every entry has the same TTL, so nearest-expiry is
    oldest-written. A burst of searches or Load-more pages therefore goes
    before any view's first page, so a polled view keeps its last-known-good.

    1. Per tenant: each tenant's entries are held to :data:`_CACHE_MAX_ENTRIES`
       and :data:`_CACHE_MAX_ROWS`, evicting only that tenant's entries, so one
       tenant cannot evict another's.
    2. Whole store: past :data:`_CACHE_MAX_ENTRIES_TOTAL` or
       :data:`_CACHE_MAX_ROWS_TOTAL`, the cheapest tier goes first, taken from
       the tenant holding the most rows, oldest write first.
    """
    for expired in [k for k, (expiry, _) in store.items() if expiry <= now]:
        del store[expired]

    def order(k: _CacheKey) -> tuple[int, float]:
        return (_eviction_tier(k), store[k][0])

    by_tenant: dict[str | None, list[_CacheKey]] = {}
    for k in store:
        by_tenant.setdefault(k[0], []).append(k)
    for keys in by_tenant.values():
        count = len(keys)
        rows = sum(_envelope_rows(store[k][1]) for k in keys)
        if count <= _CACHE_MAX_ENTRIES and rows <= _CACHE_MAX_ROWS:
            continue
        for k in sorted(keys, key=order):
            if count <= _CACHE_MAX_ENTRIES and rows <= _CACHE_MAX_ROWS:
                break
            if k == keep:
                continue
            rows -= _envelope_rows(store[k][1])
            count -= 1
            del store[k]

    tenant_rows: dict[str | None, int] = {}
    for k, (_, env) in store.items():
        tenant_rows[k[0]] = tenant_rows.get(k[0], 0) + _envelope_rows(env)
    total_rows = sum(tenant_rows.values())
    while len(store) > _CACHE_MAX_ENTRIES_TOTAL or total_rows > _CACHE_MAX_ROWS_TOTAL:
        candidates = [k for k in store if k != keep]
        if not candidates:
            break
        victim = min(
            candidates,
            key=lambda k: (_eviction_tier(k), -tenant_rows[k[0]], store[k][0]),
        )
        victim_rows = _envelope_rows(store[victim][1])
        total_rows -= victim_rows
        tenant_rows[victim[0]] -= victim_rows
        del store[victim]


def _envelope_rows(envelope: dict[str, Any]) -> int:
    """The gate rows an envelope holds (what its size scales with)."""
    gates = envelope.get("gates")
    return len(gates) if isinstance(gates, list) else 0


async def _last_good_get(key: _CacheKey) -> dict[str, Any] | None:
    """Return the last successful envelope for ``key`` if within the ceiling.

    Consulted ONLY on the coord-down path. Returns ``None`` when there is no
    last-known-good for this view, or it has aged past
    :data:`_LAST_GOOD_TTL_SECONDS` (too old to present as "reconnecting").
    """
    now = _monotonic()
    async with _cache_lock:
        entry = _last_good_cache.get(key)
        if entry is None:
            return None
        expiry, envelope = entry
        if expiry <= now:
            _last_good_cache.pop(key, None)
            return None
        return envelope


class GateDoctorSweepRequest(BaseModel):
    """Body for ``POST /admin-dev/gates/doctor/sweep``.

    Mirrors coord's ``GateDoctorSweepRequest`` defaults verbatim
    (``qontinui-coord/src/api/gate_routes.rs``): dry-run-first, and the
    ``land_backfill`` sweep mode (re-clear ``failed`` ``pr_merged``-on-coord
    gates whose work actually landed). ``mode`` is passed through unvalidated
    so coord remains the single authority on the mode set — an unknown mode
    is coord's ``400`` to raise, not the web layer's.
    """

    dry_run: bool = True
    mode: str = "land_backfill"


@router.post("/admin-dev/gates/doctor/sweep")
async def post_gate_doctor_sweep(
    body: GateDoctorSweepRequest,
    _tenant_key: str | None = Depends(_capture_bearer_best_effort),
    _admin: User = Depends(
        require_admin
    ),  # operator-only: the sweep mutates fleet-wide coord.gates, not tenant state
) -> Any:
    """Proxy coord's ``POST /coord/gates/doctor/sweep`` (gate-doctor sweep).

    Fires coord's gate-doctor sweep from the interactive operator console.
    coord mounts this on its admin-role ``operator_admin_writes`` router and
    rejects non-interactive/headless callers by design — the sweep must run
    from a logged-in dashboard session, which is exactly the operator bearer
    this proxy forwards (``forward_bearer=True``). The ``land_backfill`` mode
    re-clears ``failed`` ``pr_merged``-on-coord gates whose work actually
    landed (the residue the land-aware ``pr_merged`` verdict leaves behind).

    Auth: ``require_admin`` (operator-only) — UNLIKE the tenant-member reads
    (``overview`` / ``prs``), this is a MUTATION on fleet-wide operator
    infrastructure (``coord.gates``), not tenant-partitioned state. It mirrors
    the sibling operator-only mutation (``release-verdict``): web fails fast
    with a clean ``403`` for a non-admin rather than forwarding a doomed
    bearer for coord's admin-role router to reject opaquely. The
    ``_capture_bearer_best_effort`` dependency captures the caller bearer +
    tenant-switcher selection so ``forward_bearer=True`` forwards the
    operator's real identity for coord to authorize on.

    Body (``GateDoctorSweepRequest``) is passed through verbatim
    (``dry_run`` default ``true``, ``mode`` default ``"land_backfill"``);
    coord's ``BackfillReport`` JSON — ``{dry_run, examined, backfilled,
    left_failed, entries[]}`` — is returned verbatim. This is a MUTATION:
    it is NOT cached/SWR'd. coord ``4xx``/``5xx`` are surfaced verbatim (a
    ``403`` means the operator bearer was not forwarded/accepted — it is NOT
    swallowed into a degraded envelope).
    """
    return await _proxy_coord_post(
        "/coord/gates/doctor/sweep",
        body.model_dump(),
        forward_bearer=True,
    )
