"""Coord's work-unit reads, behind one fail-fast circuit per page.

The one module of this package that calls coord. ``_proxy_coord_get`` is imported
HERE and nowhere else in the package, so a test patches one target:
``app.services.plan_library.coord_probe._proxy_coord_get``.
"""

import asyncio
import time
from collections.abc import Callable
from dataclasses import dataclass
from types import TracebackType
from typing import Self
from urllib.parse import quote
from uuid import UUID

import httpx
import structlog
from fastapi import HTTPException

from app.api.deps import ActorKind
from app.api.v1.endpoints.operations import (
    _COORD_UNIT_LIST_TIMEOUT,
    _proxy_coord_get,
    forwarded_identity_digest,
)
from app.core.single_flight_cache import SingleFlightCache
from app.crud import work_artifact as crud
from app.schemas.plan_library import CandidateCoordLink
from app.services.plan_library.coord_answers import (
    _CITATION_ANSWERED,
    _citation_error_text,
    _citation_rows,
    _coord_error_field,
    _coord_error_op,
    _coord_pr,
    _coord_unit_rows,
    _CoordAnswered,
    _delivery_error_text,
    _detail_text,
    _is_transport_failure,
    _merged_is_degraded,
    _parse_error_body,
    _reconcile_unit_extras,
    _reconcile_work_unit,
    _safe_body_excerpt,
)
from app.services.plan_library.types import (
    _ReconcileDelivery,
    _ReconcileUnitExtras,
    _ReconcileUnits,
)

logger = structlog.get_logger(__name__)

#: How many coord reads ``/candidates`` runs at once. Coord is a shared
#: service and a page of candidates can reference many distinct work units;
#: this bounds the fan-out without serialising it.
_COORD_FANOUT = 6

#: Page size for the POPULATION read (:meth:`_CoordProbe._unit_rows`).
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

#: Seconds one walk of that list may take in all. Each page has its own limit
#: (``_COORD_UNIT_LIST_TIMEOUT``), but up to eight reads follow one another, and
#: the runner's door in front of these routes gives up at 30s
#: (``UPSTREAM_TIMEOUT``, qontinui-runner ``src-tauri/src/mcp/plan_library.rs``).
#: A walk that times out or fails at the transport is answered inside that, with
#: web's own reason: nothing is asked of coord after it. A walk that succeeds late is followed by the per-slug
#: reads, which this does not bound; the stored walk then serves the retry.
_COORD_UNIT_WALK_BUDGET_S = 25.0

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


#: How long ``/reconciliation`` and ``/candidates`` may reuse one walk of coord's
#: work-unit list. The walk is the same ~12 requests for every page of a corpus
#: walk and every ``q``, so without this a 50-page walker pays it 50 times, and
#: every one of the 50 has to succeed. Short, because a unit restamped in coord
#: stays invisible here for up to this long; the age is on the wire as
#: ``work_unit_population_age_s``. An entry's age counts from when its walk
#: STARTED, so this must exceed :data:`_COORD_UNIT_WALK_BUDGET_S` by enough for
#: a slow walk to be reused at all.
_UNIT_POPULATION_TTL_S = 60.0

#: Distinct (caller identity, door, custody) walks held at once per process.
#: One walk is ~5,000 projected units, so this bounds memory, not correctness.
_UNIT_POPULATION_MAX_ENTRIES = 16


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


class _CoordProbe:
    """One page's coord reads, with a fail-fast circuit.

    A page of candidates can reference many work units. If coord is down, the
    FIRST transport failure is enough to know the rest will fail too — every
    subsequent slug is marked ``unavailable`` without paying another timeout.
    That keeps a coord outage costing one timeout for the whole page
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
        timeout: httpx.Timeout | None = None,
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

        ``timeout`` replaces the proxy's 5s fail-fast. Only a page of the
        work-unit list passes one (:meth:`_unit_page`); a by-slug read is small
        and keeps the default.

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
                    timeout=timeout,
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

    async def _unit_rows(self, *, include_custody: bool = False) -> _CoordUnitWalk:
        """:meth:`_walk_unit_rows`, held to :data:`_COORD_UNIT_WALK_BUDGET_S`.

        A walk that runs out of time is a failed read, never a partial one: it
        trips the circuit and its reason names the budget.
        """
        budget = _COORD_UNIT_WALK_BUDGET_S
        try:
            async with asyncio.timeout(budget):
                return await self._walk_unit_rows(include_custody=include_custody)
        except TimeoutError:
            reason = f"coord's work-unit list was not read whole within {budget:g}s"
            self._trip(reason)
            return _CoordUnitWalk(rows=None, reason=reason)

    async def _walk_unit_rows(self, *, include_custody: bool) -> _CoordUnitWalk:
        """Coord's whole work-unit list, paged to exhaustion and UNPROJECTED.

        The read behind BOTH populations: :meth:`reconciliation_units` projects
        it, and ``/candidates`` filters that projection
        (:func:`_candidate_units`). The list is filtered SERVER-side on
        ``exclude_slug_prefix``: it is ``updated_at DESC`` under a page cap and
        coord's ``shepherd-*`` rows share an ``updated_at``, so a client-side
        filter over one page can see almost nothing else.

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
            self._coord_base,
            params=params,
            timeout=_COORD_UNIT_LIST_TIMEOUT,
            on_transport_failure=failures.append,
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
        """Coord's plan-shaped work units, ALL statuses.

        :func:`_reconcile_work_unit` keeps the TERMINAL rows, and
        :func:`_candidate_units` drops them for the one route that must not see
        them. Selection asks "what still needs work?" and is right to drop a
        shipped unit; reconciliation asks "does the record agree?", and a unit
        coord stored as ``shipped`` beside a document still stamped ``draft`` is
        precisely the row the surface exists to find.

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
        ``op`` says which (:data:`~app.services.plan_library.coord_answers._CITATION_ANSWERING_OPS`). A body carrying no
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


_unit_population_cache: SingleFlightCache[tuple[str, ActorKind, bool], _PopulationRead]
_unit_population_cache = SingleFlightCache(
    ttl_seconds=_UNIT_POPULATION_TTL_S, max_entries=_UNIT_POPULATION_MAX_ENTRIES
)


async def _unit_population(
    tenant_id: UUID | None, *, actor_kind: ActorKind, include_custody: bool
) -> tuple[_PopulationRead, float, bool]:
    """``(read, age_seconds, walked)`` — coord's work units, briefly cached.

    One walk serves ``/reconciliation`` and ``/candidates``: every plan-shaped
    unit, terminal ones included. ``/candidates`` drops what it does not list
    (:func:`_candidate_units`).

    Keyed on :func:`forwarded_identity_digest`, i.e. on exactly the headers
    coord authorizes from, so one caller's population can never answer another
    tenant's request. A request with no captured bearer is never cached.

    A custody read is cached under its own key. It answers "who holds this plan
    now?", so a reader must date it by the age stated here, as the plans page
    does (``captureCustody``), not by when the answer arrived.

    Only a whole read is kept. A failed one, one that stopped at the page cap,
    or a custody read coord did not resolve, answers the requests already
    waiting on it and is retried by the next. ``walked`` is whether THIS request
    ran the walk.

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
            and not population.truncated
            and read.degraded_reason is None
            and population.custody_resolved is not False
        )
        return read, cacheable

    identity = forwarded_identity_digest()
    if identity is None:
        begin = time.monotonic()
        read, _ = await _load()
        return read, time.monotonic() - begin, True
    read, age = await _unit_population_cache.get_or_load(
        (identity, actor_kind, include_custody), _load
    )
    return read, age, walked


def _candidate_units(population: _ReconcileUnits) -> list[crud.CandidateWorkUnit]:
    """The units of a shared walk that ``/candidates`` can list.

    The walk keeps two kinds this route must not: a unit whose status reads
    terminal, which needs no more work, and a unit whose ``id`` coord did not
    state, which has no place in the ``(created_at, id)`` walk
    (``CANDIDATE_SORT_KEY``). The query drops terminal units as well; dropping
    them here keeps their slugs out of its ``IN`` lists.
    A NEW list: the population is shared by requests.
    """
    return [
        unit
        for unit in population.units
        if unit.id is not None and not crud.is_terminal_status(unit.status)
    ]


async def _coord_links(
    slugs: list[str], probe: _CoordProbe
) -> dict[str, CandidateCoordLink]:
    """Resolve every DISTINCT slug on the page concurrently."""
    if not slugs:
        return {}
    results = await asyncio.gather(*(probe.link_for(s) for s in slugs))
    return dict(zip(slugs, results, strict=True))
