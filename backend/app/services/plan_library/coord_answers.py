"""What a coord response means: an answer, or a transport failure.

The classifier every coord read of this package shares, plus the mappers from
coord's payloads to the response models. No I/O.
"""

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import cast, get_args
from uuid import UUID

from app.crud import work_artifact as crud
from app.schemas.plan_library import (
    CandidateLinkedPr,
    ReconciliationCustody,
    ReconciliationLiveSession,
    ReconciliationStatusClass,
)
from app.services.plan_library.types import _ReconcileUnitExtras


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
    is why one probe serves both branches of :meth:`~app.services.plan_library.coord_probe._CoordProbe.link_for`.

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
    :class:`~app.services.plan_library.coord_probe._CoordProbe` and :func:`~app.api.v1.endpoints.plan_library._soft_tenant_id`: *a default would quietly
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
#: ONLY on the citations hop (:meth:`~app.services.plan_library.coord_probe._CoordProbe.link_for`), so the presence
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
    remaining row (:meth:`~app.services.plan_library.coord_probe._CoordProbe._trip`) — it is returned STICKILY, on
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
       than that: :meth:`~app.services.plan_library.coord_probe._CoordProbe._get` acquires ``self._gate`` once per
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
