"""Measured facts of a captured page, and the distance between two token sets.

Known residual of the measured-facts reads (plan Phase 2): a device writes the
KEYS of ``tokens``, ``layout_bands`` and ``motion_summary`` and the viewport
words of a capture, and without a token vocabulary a grammar can bound their
shape but not their meaning. What reaches an agent is therefore
device-controlled snake_case identifiers: at most 32 characters each, at most
:data:`MEASURED_MAX_KEYS` keys per object, :data:`MEASURED_MAX_LIST_ITEMS` items
per list, :data:`MEASURED_NODE_BUDGET` nodes per field, 24-character viewport
tokens and :data:`MEASURED_MAX_VIEWPORTS` of them. Never a string value, a
blob key, a sentence-shaped key or a free-text URL part. Operator curation or
confirmation removes a site's measured facts from this arm (the page leaves
``similar-by-style`` and ``/examples``, or turns into the full confirmed
record). ``tests/test_design_refs_api.py`` asserts each cap.
"""

from __future__ import annotations

import math
import re
from typing import Any, Final, Literal
from urllib.parse import urlsplit
from uuid import UUID

from fastapi import status
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.design_refs import (
    MEASURED_FACETS,
    Capture,
    Comparison,
    Component,
    Description,
    PerceptionRating,
    Site,
    SitePersonality,
)
from app.schemas.design_refs import (
    CaptureOut,
    CompareHit,
    CompareRequest,
    CompareResponse,
    ComparisonOut,
    ComponentOut,
    DescriptionOut,
    ExampleOut,
    FlowOut,
    MeasuredCaptureOut,
    MeasuredExampleOut,
    PageIdentityOut,
    PageOut,
    PersonalityOut,
    RatingOut,
    SimilarByStyleRequest,
    SimilarByStyleResponse,
    SiteIdentityOut,
    SiteOut,
    StyleHit,
    TokenDifference,
)
from app.services.design_refs.access import _not_found, _refusal
from app.services.design_refs.judgements import _judgements
from app.services.design_refs.search import (
    _shown_domain,
    candidate_entities,
    measured_domain,
)
from app.services.design_refs.sites import normalise_domain, site_labels
from app.services.memory_principal import MemoryPrincipal


def _flatten(tokens: dict[str, Any], prefix: str = "") -> dict[str, Any]:
    """Flatten nested tokens to ``a/b`` names. ``/`` is outside the measured
    key grammar, so a dotted key (``a.b``) never collides with nesting."""
    flat: dict[str, Any] = {}
    for key, value in tokens.items():
        name = f"{prefix}{key}"
        if isinstance(value, dict):
            flat.update(_flatten(value, f"{name}/"))
        else:
            flat[name] = value
    return flat


def is_stated_unknown_token_set(tokens: dict[str, Any]) -> bool:
    """True when the token set is the capture worker's stated-unknown
    sentinel (``{"state": "unknown", "reason": ...}``, qontinui-design-refs
    ``src/upload/upload-capture.ts``): a statement that nothing was measured,
    not a measurement."""
    return tokens.get("state") == "unknown"


def is_measured_token_set(tokens: dict[str, Any]) -> bool:
    """True only for a token set that can be compared: it carries at least one
    token leaf and is not the stated-unknown sentinel. Ranking anything else
    (``{}``, a leafless ``{"color": {}}``, the sentinel) would report a
    distance (``1.0``, nothing shared) that measures nothing."""
    return not is_stated_unknown_token_set(tokens) and bool(_flatten(tokens))


def token_distance(ours: dict[str, Any], theirs: dict[str, Any]) -> float:
    """0 (identical token sets) .. 1 (nothing shared): the share of token
    names in either set whose values differ or are missing from one side."""
    a = _flatten(ours)
    b = _flatten(theirs)
    names = set(a) | set(b)
    if not names:
        return 1.0
    same = sum(1 for n in names if n in a and n in b and a[n] == b[n])
    return round(1 - same / len(names), 6)


#: What a difference says for a reference value this read withholds.
WITHHELD: Final = "withheld"


def token_differences(
    ours: dict[str, Any],
    theirs: dict[str, Any],
    withheld_from: dict[str, Any] | None = None,
) -> list[tuple[str, Any, Any]]:
    """``(name, ours, theirs)`` for every differing token. ``withheld_from`` is
    the reference's UNFILTERED token set: a name the caller supplied that the
    reference holds only as a withheld (non-numeric) value reads ``"withheld"``,
    so a withheld value is never mistaken for an absent one. Only names the
    caller itself named are ever reported this way."""
    a = _flatten(ours)
    b = _flatten(theirs)
    raw = _flatten(withheld_from) if withheld_from is not None else {}
    out: list[tuple[str, Any, Any]] = []
    for name in sorted(set(a) | set(b)):
        theirs_value = b.get(name)
        if name not in b and name in a and name in raw:
            theirs_value = WITHHELD
        if a.get(name) != theirs_value:
            out.append((name, a.get(name), theirs_value))
    return out


#: Keys a measured-facts read may serve: a short identifier, never a sentence.
_MEASURED_KEY_RE: Final = re.compile(r"\A[a-z0-9_.]{1,32}\Z")
#: A viewport name or size a measured read may serve: ``desktop``, ``375x812``.
_VIEWPORT_RE: Final = re.compile(r"\A(?:[a-z][a-z0-9_]{0,23}|[0-9]{2,5}x[0-9]{2,5})\Z")
#: Integers beyond this are not measurements (and are not exactly a float).
_MAX_MEASURED_INT: Final = 2**53

_URL_MAX_CHARS: Final = 200
#: ``facets.method`` is served only in this form.
_FACETS_METHOD_RE: Final = re.compile(r"\Afacets@[0-9]{1,4}\Z")
#: One URL path segment a measured read serves: no hyphen, no ``%`` escape.
_PATH_SEGMENT_RE: Final = re.compile(r"\A[A-Za-z0-9_.~]{1,24}\Z")

_URL_MAX_SEGMENTS: Final = 3
#: Shape caps: a grammar bounds each token, these bound how many.
MEASURED_MAX_KEYS: Final = 64

MEASURED_MAX_LIST_ITEMS: Final = 256
#: Nodes (containers and leaves) one measured field may spend in total.
MEASURED_NODE_BUDGET: Final = 512

MEASURED_MAX_VIEWPORTS: Final = 8

MEASURED_MAX_CAPTURES: Final = 20

_MEASURED_MAX_DEPTH: Final = 8


def _is_number(value: Any) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return abs(value) <= _MAX_MEASURED_INT  # never reaches math.isfinite
    return isinstance(value, float) and math.isfinite(value)


def measured_viewport(value: Any) -> str | None:
    """``value`` when it is a short viewport token, else None."""
    return value if isinstance(value, str) and _VIEWPORT_RE.match(value) else None


def measured_viewports(values: Any) -> list[str]:
    """The viewport tokens of a page's free-form ``viewports`` list."""
    if not isinstance(values, list):
        return []
    kept = [v for v in values if measured_viewport(v) is not None]
    return kept[:MEASURED_MAX_VIEWPORTS]


def measured_url(url: Any, domain: str) -> str | None:
    """``scheme://host`` of a page URL, plus its path only when the path is at
    most :data:`_URL_MAX_SEGMENTS` segments of ``[A-Za-z0-9_.~]{1,24}``;
    otherwise the host alone. None unless the host is the site's own domain.
    Userinfo, port, query, fragment, percent escapes and hyphenated words are
    free text and never served."""
    if not isinstance(url, str):
        return None
    try:
        parts = urlsplit(url)
        host = parts.hostname
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not host:
        return None
    shown = measured_domain(host)
    if shown is None or normalise_domain(shown) != domain:
        return None
    head = f"{parts.scheme}://{shown}"
    segments = parts.path.split("/")[1:] if parts.path.startswith("/") else []
    if segments == [""]:
        return head  # the site root
    if (
        not segments
        or len(segments) > _URL_MAX_SEGMENTS
        or not all(_PATH_SEGMENT_RE.match(seg) for seg in segments)
    ):
        return head
    return head + "".join("/" + seg for seg in segments)


def numeric_only(value: Any) -> tuple[Any, int]:
    """``(filtered, dropped)``: ``value`` with only numeric leaves under keys
    matching a short-identifier grammar. Every string, boolean, null, oddly
    keyed, surplus (beyond the key, item and node caps) or too-deep node is
    dropped and counted once. A list is kept WHOLE or not at all: dropping one
    element would shift the positions of the rest, which a position-keyed list
    (layout bands) cannot carry. A device can write anything into ``tokens``,
    ``layout_bands`` and ``motion_summary``, so a numeric-only guarantee is
    enforced here rather than assumed."""
    return _numeric_walk(value, 0, [MEASURED_NODE_BUDGET])


def _numeric_walk(value: Any, depth: int, budget: list[int]) -> tuple[Any, int]:
    if budget[0] <= 0:
        return _DROPPED, 1
    budget[0] -= 1
    if isinstance(value, dict):
        if depth >= _MEASURED_MAX_DEPTH:
            return _DROPPED, 1
        out_d: dict[str, Any] = {}
        dropped = 0
        for key, child in value.items():
            if not isinstance(key, str) or not _MEASURED_KEY_RE.match(key):
                dropped += 1
                continue
            if len(out_d) >= MEASURED_MAX_KEYS:
                dropped += 1
                continue
            kept, n = _numeric_walk(child, depth + 1, budget)
            dropped += n
            if kept is _DROPPED or (isinstance(kept, dict | list) and not kept):
                continue  # a node nothing numeric survived in carries no fact
            out_d[key] = kept
        return out_d, dropped
    if isinstance(value, list):
        if depth >= _MEASURED_MAX_DEPTH:
            return _DROPPED, 1
        if len(value) > MEASURED_MAX_LIST_ITEMS:
            return _DROPPED, len(value)
        out_l: list[Any] = []
        dropped = 0
        failed = False
        for child in value:
            kept, n = _numeric_walk(child, depth + 1, budget)
            dropped += n
            if kept is _DROPPED or (isinstance(kept, dict | list) and not kept):
                failed = True
                continue
            out_l.append(kept)
        if failed:
            return _DROPPED, dropped or 1
        return out_l, dropped
    if _is_number(value):
        return value, 0
    return _DROPPED, 1


#: Sentinel for a leaf :func:`numeric_only` removed (a real ``None`` is also
#: removed, but must not be confused with "kept").
_DROPPED: Final = object()


def measured_capture(capture: Any) -> MeasuredCaptureOut:
    """THE allowlist of what a proposed (unconfirmed) capture reveals
    (plan D4): identity, the numeric ``MEASURED_FACETS`` values, and
    numeric-only tokens, layout bands and motion summary. No blob key, no
    text."""
    dropped = 0
    raw_facets = capture.facets if isinstance(capture.facets, dict) else {}
    facets: dict[str, float] = {}
    method: str | None = None
    for key, value in raw_facets.items():
        if key in MEASURED_FACETS and _is_number(value):
            facets[key] = float(value)
        elif (
            key == "method"
            and isinstance(value, str)
            and _FACETS_METHOD_RE.match(value)
        ):
            method = value
        else:
            dropped += 1
    raw_tokens = capture.tokens if isinstance(capture.tokens, dict) else {}
    tokens: dict[str, Any] | None = None
    if is_measured_token_set(raw_tokens):
        filtered, n = numeric_only(raw_tokens)
        dropped += n
        tokens = None if filtered is _DROPPED else (filtered or None)
    else:
        dropped += len(raw_tokens)
    bands, n = numeric_only(
        capture.layout_bands if isinstance(capture.layout_bands, list) else []
    )
    dropped += n
    if bands is _DROPPED:
        bands = []
    motion, n = numeric_only(
        capture.motion_summary if isinstance(capture.motion_summary, dict) else {}
    )
    dropped += n
    if motion is _DROPPED:
        motion = {}
    return MeasuredCaptureOut(
        id=capture.id,
        page_id=capture.page_id,
        run_id=capture.run_id,
        viewport=measured_viewport(capture.viewport),
        captured_at=capture.created_at,
        facets=facets,
        facets_method=method,
        tokens=tokens,
        tokens_state="measured" if tokens else "unknown",
        layout_bands=bands,
        motion_summary=motion,
        dropped_non_numeric=dropped,
    )


def _record_dict(level: str, row: Any) -> dict[str, Any]:
    schemas: dict[str, type[BaseModel]] = {
        "site": SiteOut,
        "page": PageOut,
        "flow": FlowOut,
        "component": ComponentOut,
    }
    schema = schemas[level]
    return dict(schema.model_validate(row).model_dump(mode="json"))


async def _measured_example(
    db: AsyncSession, principal: MemoryPrincipal, page: Any, site: Site
) -> MeasuredExampleOut:
    """A proposed page: identity plus :func:`measured_capture` of each of
    its captures. Nothing else of the page or its site is read."""
    captures = (
        await db.execute(
            select(Capture)
            .where(Capture.tenant_id == principal.tenant_id, Capture.page_id == page.id)
            .order_by(Capture.created_at.desc())
            .limit(MEASURED_MAX_CAPTURES)
        )
    ).scalars()
    labels = site_labels(site)
    if page.review_state == "pending":
        labels.append("unreviewed")
    return MeasuredExampleOut(
        content="measured_facts",
        confirmation="proposed",
        level="page",
        site=SiteIdentityOut(
            id=site.id,
            domain=measured_domain(site.domain),
            tier=site.tier,  # type: ignore[arg-type]
        ),
        page=PageIdentityOut(
            id=page.id,
            site_id=page.site_id,
            url=measured_url(page.url, site.domain),
            captured_at=page.captured_at,
            viewports=measured_viewports(page.viewports),
        ),
        captures=[measured_capture(c) for c in reversed(list(captures))],
        labels=labels,
    )


async def _page_tokens(
    db: AsyncSession, tenant_id: UUID, page_ids: list[UUID]
) -> dict[UUID, dict[str, Any]]:
    """The newest MEASURED capture's tokens per page.

    A newer capture that carries the stated-unknown sentinel (or no token
    leaves) does not hide an older measurement: an older measurement is still a
    measurement. A page with no measured capture at all is absent from the
    result, and the caller counts it in ``unmeasured_candidates``."""
    measured: dict[UUID, dict[str, Any]] = {}
    if not page_ids:
        return measured
    rows = await db.execute(
        select(Capture.page_id, Capture.tokens)
        .where(Capture.tenant_id == tenant_id, Capture.page_id.in_(page_ids))
        .order_by(Capture.created_at, Capture.id)
    )
    for page_id, value in rows.all():
        if is_measured_token_set(value or {}):
            measured[page_id] = value
    return measured


def _require_measured_query(tokens: dict[str, Any]) -> None:
    """A query token set that is not a measurement (empty, leafless, or the
    stated-unknown sentinel) has no distance to anything: refuse it rather
    than rank every candidate 1.0."""
    if not is_measured_token_set(tokens):
        raise _refusal(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "tokens_not_measured",
            "The query tokens are not a measurement: they carry no token values "
            'or are the stated-unknown sentinel {"state": "unknown"}. Comparing an unknown '
            "token set against anything is not a distance; capture measured "
            "tokens first.",
        )


def _split_measured(
    candidates: list[tuple[Any, Site, dict[str, Any], dict[str, Any]]],
) -> tuple[list[tuple[Any, Site, dict[str, Any], dict[str, Any]]], int]:
    """The candidates that can be ranked, and how many could not be: every
    candidate whose token set is not a measurement (no capture, empty or
    leafless tokens, or the stated-unknown sentinel)."""
    measured = [c for c in candidates if is_measured_token_set(c[2])]
    return measured, len(candidates) - len(measured)


async def _style_candidates(
    db: AsyncSession,
    principal: MemoryPrincipal,
    level: str,
    role: str | None,
    include_holdout: bool,
) -> list[tuple[Any, Site, dict[str, Any], dict[str, Any]]]:
    """Every candidate as ``(row, site, tokens to compare, raw tokens)``
    (``{}`` to compare when it has none); :func:`_split_measured` decides which
    can be ranked. Page level also serves unconfirmed reference sites, through
    the numeric-only filter: what is compared of them is measured numbers,
    never text."""
    found = await candidate_entities(
        db,
        principal.tenant_id,
        level,
        include_holdout=include_holdout,
        proposed_facts=level == "page",
        role=role,
    )
    if level == "component":
        raw = [(row, site, row.tokens or {}) for row, site in found]
    else:
        tokens = await _page_tokens(
            db, principal.tenant_id, [row.id for row, _ in found]
        )
        raw = [(row, site, tokens.get(row.id, {})) for row, site in found]
    out: list[tuple[Any, Site, dict[str, Any], dict[str, Any]]] = []
    for row, site, tokens_ in raw:
        shown = tokens_
        if (
            site.context_state != "confirmed"
            and not include_holdout
            and is_measured_token_set(tokens_)
        ):
            shown, _dropped = numeric_only(tokens_)
            if shown is _DROPPED or not isinstance(shown, dict):
                shown = {}
        out.append((row, site, shown, tokens_))
    return out


def _ours_for(
    site: Site, raw: bool, ours: dict[str, Any], ours_numeric: Any
) -> dict[str, Any]:
    """The caller's tokens as compared against ``site``: for an unconfirmed site
    only their numeric part, so a distance cannot be used to test guesses of a
    withheld (string) value."""
    if raw or site.context_state == "confirmed":
        return ours
    return ours_numeric if isinstance(ours_numeric, dict) else {}


async def read_example(
    db: AsyncSession,
    principal: MemoryPrincipal,
    level: Literal["site", "page", "flow", "component"],
    target_id: UUID,
    *,
    include_holdout: bool,
) -> ExampleOut | MeasuredExampleOut:
    """One record in full, or a proposed page's measured facts only."""
    found = await candidate_entities(
        db,
        principal.tenant_id,
        level,
        include_holdout=include_holdout,
        include_anti_pattern=True,
        proposed_facts=True,
        ids=[target_id],
    )
    if not found:
        raise _not_found(level)
    record, site = found[0]
    if not include_holdout and site.context_state != "confirmed":
        # Only a page of an unconfirmed REFERENCE site reaches here (page
        # level is the only one proposed_facts widens): measured facts only,
        # and never one marked anti_pattern.
        if record.quality == "anti_pattern" or site.quality == "anti_pattern":
            raise _not_found(level)
        return await _measured_example(db, principal, record, site)
    descriptions = list(
        (
            await db.execute(
                select(Description).where(
                    Description.tenant_id == principal.tenant_id,
                    Description.level == level,
                    Description.target_id == target_id,
                    Description.review_state != "rejected",
                )
            )
        ).scalars()
    )
    captures: list[Capture] = []
    components: list[Component] = []
    if level == "page":
        captures = list(
            (
                await db.execute(
                    select(Capture).where(
                        Capture.tenant_id == principal.tenant_id,
                        Capture.page_id == target_id,
                    )
                )
            ).scalars()
        )
        components = list(
            (
                await db.execute(
                    select(Component).where(
                        Component.tenant_id == principal.tenant_id,
                        Component.page_id == target_id,
                        Component.review_state != "rejected",
                    )
                )
            ).scalars()
        )
    ratings: list[PerceptionRating] = []
    comparisons: list[Comparison] = []
    if level in ("site", "page", "component"):
        ratings, comparisons = await _judgements(
            db,
            principal,
            level,
            [target_id],
        )
    personality = list(
        (
            await db.execute(
                select(SitePersonality)
                .where(
                    SitePersonality.tenant_id == principal.tenant_id,
                    SitePersonality.site_id == site.id,
                )
                .order_by(SitePersonality.created_at)
            )
        ).scalars()
    )
    labels = site_labels(site)
    if record.review_state == "pending":
        labels.append("unreviewed")
    return ExampleOut(
        content="full",
        confirmation=site.context_state,  # type: ignore[arg-type]
        level=level,
        record=_record_dict(level, record),
        site=SiteOut.model_validate(site),
        labels=labels,
        descriptions=[DescriptionOut.model_validate(d) for d in descriptions],
        captures=[CaptureOut.model_validate(c) for c in captures],
        components=[ComponentOut.model_validate(c) for c in components],
        ratings=[RatingOut.model_validate(r) for r in ratings],
        comparisons=[ComparisonOut.model_validate(c) for c in comparisons],
        personality=[PersonalityOut.model_validate(p) for p in personality],
    )


async def rank_by_style(
    db: AsyncSession,
    principal: MemoryPrincipal,
    body: SimilarByStyleRequest,
    *,
    include_holdout: bool,
) -> SimilarByStyleResponse:
    """Pages or components, nearest first, by token distance to the query."""
    _require_measured_query(body.tokens)
    candidates, unmeasured = _split_measured(
        await _style_candidates(db, principal, body.level, body.role, include_holdout)
    )
    ours_numeric = numeric_only(body.tokens)[0]
    ranked = sorted(
        (
            (
                token_distance(
                    _ours_for(site, include_holdout, body.tokens, ours_numeric), tokens
                ),
                row,
                site,
            )
            for row, site, tokens, _raw in candidates
        ),
        key=lambda item: (item[0], -item[1].created_at.timestamp()),
    )[: body.limit]
    return SimilarByStyleResponse(
        style_arm="tokens_only",
        unmeasured_candidates=unmeasured,
        results=[
            StyleHit(
                level=body.level,
                target_id=row.id,
                site_id=site.id,
                domain=_shown_domain(site, include_holdout),
                role=getattr(row, "role", None),
                token_distance=distance,
                labels=site_labels(site),
                confirmation=site.context_state,  # type: ignore[arg-type]
            )
            for distance, row, site in ranked
        ],
    )


async def nearest_references(
    db: AsyncSession,
    principal: MemoryPrincipal,
    body: CompareRequest,
    *,
    include_holdout: bool,
) -> CompareResponse:
    """The references nearest to a snapshot, with the per-token differences."""
    level: Literal["page", "component"] = (
        "component" if body.snapshot.role is not None else "page"
    )
    _require_measured_query(body.snapshot.tokens)
    candidates, unmeasured = _split_measured(
        await _style_candidates(
            db, principal, level, body.snapshot.role, include_holdout
        )
    )
    ours_numeric = numeric_only(body.snapshot.tokens)[0]
    ranked = sorted(
        (
            (
                token_distance(
                    _ours_for(
                        site, include_holdout, body.snapshot.tokens, ours_numeric
                    ),
                    tokens,
                ),
                row,
                site,
                tokens,
                raw,
            )
            for row, site, tokens, raw in candidates
        ),
        key=lambda item: (item[0], -item[1].created_at.timestamp()),
    )[: body.limit]
    return CompareResponse(
        fidelity_arm="tokens_only",
        unmeasured_candidates=unmeasured,
        results=[
            CompareHit(
                target_id=row.id,
                level=level,
                site_id=site.id,
                domain=_shown_domain(site, include_holdout),
                role=getattr(row, "role", None),
                token_distance=distance,
                differences=[
                    TokenDifference(token=name, ours=ours, reference=theirs)
                    for name, ours, theirs in token_differences(
                        _ours_for(
                            site, include_holdout, body.snapshot.tokens, ours_numeric
                        ),
                        tokens,
                        raw,
                    )
                ],
                labels=site_labels(site),
                confirmation=site.context_state,  # type: ignore[arg-type]
            )
            for distance, row, site, tokens, raw in ranked
        ],
    )
