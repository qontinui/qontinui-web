"""Hybrid search: the candidates an agent read may serve, and their rank."""

from __future__ import annotations

import math
import re
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from typing import Any, Final
from uuid import UUID

from sqlalchemy import (
    Float,
    Select,
    and_,
    bindparam,
    case,
    cast,
    func,
    or_,
    select,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.design_refs import (
    MEASURED_FACETS,
    Capture,
    Component,
    Description,
    Page,
    Site,
    SitePersonality,
)
from app.schemas.design_refs import DesignRefSearchRequest, SearchHit, SearchResponse
from app.services.design_refs.sites import (
    LEVEL_MODELS,
    agent_visible,
    facts_visible,
    site_labels,
)
from app.services.memory_principal import MemoryPrincipal

#: Candidates a search ranks at most (the corpus is curated, not web-scale).
SEARCH_CANDIDATE_CAP: Final = 2000

_DNS_LABEL: Final = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"

_DOMAIN_RE: Final = re.compile(rf"\A{_DNS_LABEL}(?:\.{_DNS_LABEL})*\Z")


def measured_domain(domain: Any) -> str | None:
    """``domain`` when it is a DNS host name (lower-case labels), else None."""
    if isinstance(domain, str) and len(domain) <= 253 and _DOMAIN_RE.match(domain):
        return domain
    return None


@dataclass
class SearchQuery:
    level: str
    text: str | None = None
    facets: dict[str, Any] | None = None
    industry: str | None = None
    business_type: str | None = None
    price_tier: str | None = None
    style_family: str | None = None
    tier: str | None = None
    query_embedding: list[float] | None = None
    query_embedding_model: str | None = None
    personality_target: dict[str, int] | None = None
    personality_tolerance: int | None = None
    include_unconfirmed: bool = False
    include_anti_pattern: bool = False
    include_holdout: bool = False
    limit: int = 20
    #: ``{facet: (min, max)}`` over the per-page median; page level only.
    measured: dict[str, tuple[float | None, float | None]] | None = None


@dataclass
class SearchOutcome:
    vector_arm: str
    hits: list[Hit]
    #: The candidate cap bound, so the result may be incomplete.
    candidates_capped: bool = False
    #: See ``SearchResponse.measured_unknown``.
    measured_unknown: int = 0
    #: More hits matched than ``limit`` returned.
    truncated: bool = False


@dataclass
class Hit:
    level: str
    target_id: UUID
    site: Site
    record: Any
    facet_exact: bool = False
    text_rank: float | None = None
    vector_similarity: float | None = None
    personality_distance: float | None = None
    personality_basis: str | None = None
    snippet: str | None = None
    labels: list[str] = field(default_factory=list)
    #: Per-facet median over the page's newest run (page level only).
    measured: dict[str, float] = field(default_factory=dict)


def _entity_select(level: str) -> tuple[Any, Select[Any]]:
    model = LEVEL_MODELS[level]
    if model is Site:
        return model, select(Site, Site)
    if model is Component:
        return model, (
            select(Component, Site)
            .join(Page, Page.id == Component.page_id)
            .join(Site, Site.id == Page.site_id)
        )
    return model, select(model, Site).join(Site, Site.id == model.site_id)


def _proposed_group(stmt: Select[Any], include_anti_pattern: bool) -> Select[Any]:
    """The unconfirmed reference pages: also never a page of a site the
    operator marked ``anti_pattern`` (unless asked)."""
    stmt = facts_visible(stmt).where(Site.context_state == "proposed")
    if not include_anti_pattern:
        stmt = stmt.where(or_(Site.quality.is_(None), Site.quality != "anti_pattern"))
    return stmt


def _median_facets(tenant_id: UUID, facets: Sequence[str]) -> Any:
    """A subquery ``(page_id, <facet>...)``: per page, the median of each
    facet over the captures of the page's NEWEST ``run_id`` (the median
    :func:`correlation_report` uses). A facet that is absent or not a number
    in every capture of that run is NULL, never zero."""
    newest = (
        select(Capture.page_id, Capture.run_id)
        .where(Capture.tenant_id == tenant_id)
        .distinct(Capture.page_id)
        .order_by(Capture.page_id, Capture.created_at.desc())
        .subquery("newest_run")
    )
    columns = [
        func.percentile_cont(0.5)
        .within_group(
            case(
                (
                    func.jsonb_typeof(Capture.facets[facet]) == "number",
                    cast(Capture.facets[facet].astext, Float),
                )
            )
        )
        .label(facet)
        for facet in facets
    ]
    return (
        select(Capture.page_id, *columns)
        .join(
            newest,
            and_(
                newest.c.page_id == Capture.page_id, newest.c.run_id == Capture.run_id
            ),
        )
        .where(Capture.tenant_id == tenant_id)
        .group_by(Capture.page_id)
        .subquery("page_medians")
    )


@dataclass
class Candidates:
    rows: list[tuple[Any, Site]]
    #: The candidate cap bound: more rows matched than were returned.
    capped: bool = False
    #: Candidates dropped because a ``measured`` facet had no value.
    measured_unknown: int = 0


async def candidate_entities(
    db: AsyncSession, tenant_id: UUID, level: str, **kwargs: Any
) -> list[tuple[Any, Site]]:
    """:func:`candidates` without the cap and unknown accounting."""
    return (await candidates(db, tenant_id, level, **kwargs)).rows


async def candidates(
    db: AsyncSession,
    tenant_id: UUID,
    level: str,
    *,
    include_holdout: bool,
    include_anti_pattern: bool = False,
    proposed_facts: bool = False,
    tier: str | None = None,
    industry: str | None = None,
    business_type: str | None = None,
    price_tier: str | None = None,
    style_family: str | None = None,
    role: str | None = None,
    ids: Sequence[UUID] | None = None,
    measured: dict[str, tuple[float | None, float | None]] | None = None,
) -> Candidates:
    """The tenant's records at ``level`` that an agent-facing read may see:
    never ``rejected``, ``anti_pattern`` only when asked, holdout only when
    the (operator-gated) caller asked for it.

    ``proposed_facts`` widens PAGE level (and only page level) from confirmed
    reference sites to every reference-split site, confirmed or not: the
    measured-facts arms. Each row's confirmation is its site's
    ``context_state``. Holdouts stay out at every confirmation state, and
    component, site and flow levels stay confirmed-only (plan D4).

    ``measured`` (page level) keeps pages whose per-page median of each named
    facet lies in ``[min, max]``. It is applied in SQL, BEFORE the candidate
    cap, so a corpus above the cap cannot silently return an incomplete set.
    A page missing a named facet is not a match; it is counted in
    ``measured_unknown``."""
    model, stmt = _entity_select(level)
    stmt = stmt.where(
        model.tenant_id == tenant_id,
        Site.tenant_id == tenant_id,
        model.review_state != "rejected",
    )
    if model is not Site:
        stmt = stmt.where(Site.review_state != "rejected")
    if not include_anti_pattern:
        stmt = stmt.where(or_(model.quality.is_(None), model.quality != "anti_pattern"))
    two_groups = proposed_facts and level == "page" and not include_holdout
    if not include_holdout and not two_groups:
        stmt = agent_visible(stmt)
    if tier is not None:
        stmt = stmt.where(model.tier == tier)
    for column, value in (
        (Site.industry, industry),
        (Site.business_type, business_type),
        (Site.price_tier, price_tier),
        (Site.style_family, style_family),
    ):
        if value is not None:
            stmt = stmt.where(column == value)
    if role is not None and model is Component:
        stmt = stmt.where(Component.role == role)
    if ids is not None:
        stmt = stmt.where(model.id.in_(list(ids)))
    if measured and model is not Page:
        raise ValueError("measured filters apply to page-level queries only")
    # With ``proposed_facts``: agent_visible OR (facts_visible AND proposed),
    # each group under its OWN cap and newest-first order, so a flood of
    # unconfirmed pages cannot crowd confirmed ones out of the candidates.
    groups = (
        [
            agent_visible(stmt),
            _proposed_group(stmt, include_anti_pattern),
        ]
        if two_groups
        else [stmt]
    )
    medians = _median_facets(tenant_id, list(measured)) if measured else None
    rows: list[tuple[Any, Site]] = []
    capped = False
    unknown = 0
    for group in groups:
        if measured and medians is not None:
            group = group.outerjoin(medians, medians.c.page_id == Page.id)
            in_range = []
            missing = []
            for facet, (low, high) in measured.items():
                column = medians.c[facet]
                missing.append(column.is_(None))
                in_range.append(column.is_not(None))
                if low is not None:
                    in_range.append(column >= low)
                if high is not None:
                    in_range.append(column <= high)
            unknown += int(
                (
                    await db.execute(
                        select(func.count()).select_from(
                            group.where(or_(*missing))
                            .with_only_columns(Page.id)
                            .subquery()
                        )
                    )
                ).scalar_one()
            )
            group = group.where(and_(*in_range))
        group = group.order_by(model.created_at.desc()).limit(SEARCH_CANDIDATE_CAP + 1)
        found = [(row[0], row[1]) for row in (await db.execute(group)).all()]
        capped = capped or len(found) > SEARCH_CANDIDATE_CAP
        rows.extend(found[:SEARCH_CANDIDATE_CAP])
    rows.sort(key=lambda pair: pair[0].created_at, reverse=True)
    return Candidates(rows=rows, capped=capped, measured_unknown=unknown)


async def page_medians(
    db: AsyncSession, tenant_id: UUID, page_ids: Sequence[UUID]
) -> dict[UUID, dict[str, float]]:
    """``{page_id: {facet: median}}`` for the facets each page has a value for."""
    ids = list(set(page_ids))
    if not ids:
        return {}
    medians = _median_facets(tenant_id, MEASURED_FACETS)
    rows = (await db.execute(select(medians).where(medians.c.page_id.in_(ids)))).all()
    out: dict[UUID, dict[str, float]] = {}
    for row in rows:
        values = {
            facet: float(row._mapping[facet])
            for facet in MEASURED_FACETS
            if row._mapping[facet] is not None
        }
        if values:
            out[row._mapping["page_id"]] = values
    return out


async def latest_personality(
    db: AsyncSession,
    tenant_id: UUID,
    site_ids: Iterable[UUID],
    *,
    include_unconfirmed: bool,
) -> dict[UUID, tuple[dict[str, int], bool]]:
    """``{site_id: ({trait: value}, used_unconfirmed)}`` — the latest
    CONFIRMED value per trait, falling back to the latest proposed one only
    when ``include_unconfirmed``."""
    ids = list(set(site_ids))
    if not ids:
        return {}
    rows = (
        await db.execute(
            select(SitePersonality)
            .where(
                SitePersonality.tenant_id == tenant_id, SitePersonality.site_id.in_(ids)
            )
            .order_by(SitePersonality.created_at)
        )
    ).scalars()
    confirmed: dict[UUID, dict[str, int]] = defaultdict(dict)
    proposed: dict[UUID, dict[str, int]] = defaultdict(dict)
    for row in rows:
        target = confirmed if row.state == "confirmed" else proposed
        target[row.site_id][row.trait_key] = row.value
    result: dict[UUID, tuple[dict[str, int], bool]] = {}
    for sid in ids:
        values = dict(confirmed.get(sid, {}))
        used_unconfirmed = False
        if include_unconfirmed:
            for trait, value in proposed.get(sid, {}).items():
                if trait not in values:
                    values[trait] = value
                    used_unconfirmed = True
        result[sid] = (values, used_unconfirmed)
    return result


def personality_distance(
    values: dict[str, int], target: dict[str, int], tolerance: int | None
) -> float | None:
    """Root-mean-square distance over the target's traits (equal weights), or
    None when a trait has no value or one is outside ``tolerance``."""
    if not target:
        return None
    squares = 0.0
    for trait, wanted in target.items():
        if trait not in values:
            return None
        gap = abs(values[trait] - wanted)
        if tolerance is not None and gap > tolerance:
            return None
        squares += gap * gap
    return round(math.sqrt(squares / len(target)), 6)


async def search(
    db: AsyncSession, tenant_id: UUID, query: SearchQuery
) -> SearchOutcome:
    """Hybrid search. Returns the vector arm, the hits and the accounting.

    Ranking: facet-exact matches first; then (with a personality target) the
    closest personality; then the hybrid score (full-text rank plus cosine
    similarity when the query carried an embedding); newest last. Without
    ``query_embedding`` the vector arm is skipped and said so
    (``skipped_no_embedding``) — the backend never computes an embedding.
    """
    vector_arm = (
        "hybrid" if query.query_embedding is not None else "skipped_no_embedding"
    )
    # D6: an unconfirmed site's page enters a result only when nothing a
    # description or a proposed site-context value could steer is in the
    # query; a description signal, a personality target or a context filter
    # applied to an unconfirmed site would leak hidden content through the
    # ranking or the filter.
    browse = query.level == "page" and not (
        (query.text and query.text.strip())
        or query.facets is not None
        or query.query_embedding is not None
        or query.personality_target
        or query.industry is not None
        or query.business_type is not None
        or query.price_tier is not None
        or query.style_family is not None
    )
    found = await candidates(
        db,
        tenant_id,
        query.level,
        include_holdout=query.include_holdout,
        include_anti_pattern=query.include_anti_pattern,
        proposed_facts=browse,
        tier=query.tier,
        industry=query.industry,
        business_type=query.business_type,
        price_tier=query.price_tier,
        style_family=query.style_family,
        measured=query.measured,
    )
    hits: dict[UUID, Hit] = {}
    for record, site in found.rows:
        hits[record.id] = Hit(
            level=query.level, target_id=record.id, site=site, record=record
        )
    if not hits:
        return SearchOutcome(vector_arm, [], found.capped, found.measured_unknown)

    has_text = bool(query.text and query.text.strip())
    signals = has_text or query.facets is not None or query.query_embedding is not None
    if signals:
        d = Description
        columns: list[Any] = [d.target_id]
        if query.facets is not None:
            columns.append(
                func.bool_or(
                    d.facets.op("@>")(bindparam("facets", query.facets, type_=JSONB))
                )
            )
        else:
            columns.append(text("false"))
        if has_text:
            tsq = func.plainto_tsquery("english", query.text)
            columns.append(
                func.max(func.ts_rank_cd(d.body_tsv, tsq)).filter(
                    d.body_tsv.op("@@")(tsq)
                )
            )
        else:
            columns.append(text("NULL::float"))
        if query.query_embedding is not None:
            columns.append(
                func.max(1 - d.embedding.cosine_distance(query.query_embedding)).filter(
                    d.embedding_model == query.query_embedding_model
                )
            )
        else:
            columns.append(text("NULL::float"))
        columns.append(func.min(func.left(d.body, 280)))
        stmt = (
            select(*columns)
            .where(
                d.tenant_id == tenant_id,
                d.level == query.level,
                d.review_state != "rejected",
                d.target_id.in_(list(hits)),
            )
            .group_by(d.target_id)
        )
        matched: set[UUID] = set()
        for target_id, facet_exact, rank, similarity, snippet in (
            await db.execute(stmt)
        ).all():
            hit = hits[target_id]
            hit.facet_exact = bool(facet_exact)
            hit.text_rank = None if rank is None else round(float(rank), 6)
            hit.vector_similarity = (
                None if similarity is None else round(float(similarity), 6)
            )
            hit.snippet = snippet
            if (
                hit.facet_exact
                or (hit.text_rank or 0) > 0
                or hit.vector_similarity is not None
            ):
                matched.add(target_id)
        hits = {tid: hit for tid, hit in hits.items() if tid in matched}

    if query.personality_target:
        personalities = await latest_personality(
            db,
            tenant_id,
            [hit.site.id for hit in hits.values()],
            include_unconfirmed=query.include_unconfirmed,
        )
        kept: dict[UUID, Hit] = {}
        for tid, hit in hits.items():
            values, used_unconfirmed = personalities.get(hit.site.id, ({}, False))
            distance = personality_distance(
                values, query.personality_target, query.personality_tolerance
            )
            if distance is None:
                continue
            hit.personality_distance = distance
            hit.personality_basis = "unconfirmed" if used_unconfirmed else "confirmed"
            if used_unconfirmed:
                hit.labels.append("personality_unconfirmed")
            kept[tid] = hit
        hits = kept

    for hit in hits.values():
        hit.labels = site_labels(hit.site) + hit.labels
        if hit.record.review_state == "pending":
            hit.labels.append("unreviewed")

    def rank_key(hit: Hit) -> tuple[Any, ...]:
        hybrid = (hit.text_rank or 0.0) + (hit.vector_similarity or 0.0)
        return (
            0 if hit.facet_exact else 1,
            hit.personality_distance if hit.personality_distance is not None else 0.0,
            0 if hit.record.review_state == "approved" else 1,
            -hybrid,
            -hit.record.created_at.timestamp(),
        )

    ranked = sorted(hits.values(), key=rank_key)
    truncated = len(ranked) > query.limit
    ordered = ranked[: query.limit]
    if query.level == "page":
        medians = await page_medians(db, tenant_id, [hit.target_id for hit in ordered])
        for hit in ordered:
            hit.measured = medians.get(hit.target_id, {})
    for hit in ordered:
        if hit.site.context_state != "confirmed" and not query.include_holdout:
            # A proposed hit carries measured facts and the curation state;
            # nothing a description or a person wrote about the site.
            hit.snippet = None
            hit.text_rank = None
            hit.vector_similarity = None
            hit.personality_distance = None
            hit.personality_basis = None
    return SearchOutcome(
        vector_arm, ordered, found.capped, found.measured_unknown, truncated
    )


def _shown_domain(site: Site, raw: bool) -> str | None:
    """A site's domain as an agent read serves it: verbatim once the operator
    confirmed the site (or to an operator's own review read), else only when it
    is a DNS host name, since an unconfirmed site's domain is device-written."""
    return (
        site.domain
        if raw or site.context_state == "confirmed"
        else (measured_domain(site.domain))
    )


async def answer_search(
    db: AsyncSession,
    principal: MemoryPrincipal,
    body: DesignRefSearchRequest,
    *,
    include_holdout: bool,
) -> SearchResponse:
    """The search read: the query, and every hit as an agent may see it."""
    dumped = body.model_dump()
    measured = {
        facet: (bounds["min"], bounds["max"])
        for facet, bounds in (dumped.pop("measured") or {}).items()
    }
    outcome = await search(
        db,
        principal.tenant_id,
        SearchQuery(
            **{
                **dumped,
                "include_holdout": include_holdout,
                "measured": measured or None,
            }
        ),
    )
    return SearchResponse(
        vector_arm=outcome.vector_arm,  # type: ignore[arg-type]
        candidates_capped=outcome.candidates_capped,
        measured_unknown=outcome.measured_unknown,
        truncated=outcome.truncated,
        results=[
            SearchHit(
                level=hit.level,  # type: ignore[arg-type]
                target_id=hit.target_id,
                site_id=hit.site.id,
                domain=_shown_domain(hit.site, include_holdout),
                tier=hit.record.tier,
                review_state=hit.record.review_state,
                quality=hit.record.quality,
                facet_exact=hit.facet_exact,
                text_rank=hit.text_rank,
                vector_similarity=hit.vector_similarity,
                personality_distance=hit.personality_distance,
                personality_basis=hit.personality_basis,  # type: ignore[arg-type]
                labels=hit.labels,
                snippet=hit.snippet,
                confirmation=hit.site.context_state,  # type: ignore[arg-type]
                measured=hit.measured,
            )
            for hit in outcome.hits
        ],
    )
