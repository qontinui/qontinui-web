"""Judgements: which ones a caller may see, and the correlation report.

The report is Human judgement item 5 of the design reference library's plan.
"""

from __future__ import annotations

import math
import statistics
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Final
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.design_refs import (
    MEASURED_FACETS,
    Capture,
    Comparison,
    Page,
    PerceptionRating,
    Site,
    SitePersonality,
)
from app.services.design_refs.access import is_operator
from app.services.design_refs.sites import (
    is_agent_reference_state,
    site_splits,
    target_sites,
)
from app.services.memory_principal import MemoryPrincipal

#: Correlation flag thresholds (Human judgement item 5).
FLAG_MIN_N: Final = 20

FLAG_MIN_ABS_R: Final = 0.4


@dataclass(frozen=True)
class Correlation:
    variable_kind: str  # "dimension" | "trait"
    key: str
    facet: str
    n: int
    r: float | None
    flagged: bool


def pearson(xs: Sequence[float], ys: Sequence[float]) -> float | None:
    """Pearson's r, or None when either series has no variance."""
    n = len(xs)
    if n < 2:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    if sxx == 0 or syy == 0:
        return None
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys, strict=True))
    return sxy / math.sqrt(sxx * syy)


async def correlation_report(db: AsyncSession, tenant_id: UUID) -> list[Correlation]:
    """Correlations between judgements and measured capture facets, over
    REFERENCE sites only (Human judgement item 5).

    Per target, the median of each rater's latest score on a dimension; per
    site, the median over its targets. Per site and trait, the latest
    confirmed value. Per site and facet, the median over the site's captures.
    A correlation with ``n >= 20`` and ``|r| >= 0.4`` is FLAGGED: at risk of
    being learned, so a principle scoped to that dimension or trait needs a
    counterexample before it can be approved.
    """
    reference = {
        row[0]
        for row in (
            await db.execute(
                select(Site.id).where(
                    Site.tenant_id == tenant_id,
                    Site.split == "reference",
                    Site.context_state == "confirmed",
                )
            )
        ).all()
    }
    if not reference:
        return []

    # Facets per site: median over the site's captures.
    facet_values: dict[str, dict[UUID, list[float]]] = defaultdict(
        lambda: defaultdict(list)
    )
    capture_rows = await db.execute(
        select(Page.site_id, Capture.facets)
        .join(Page, Page.id == Capture.page_id)
        .where(Capture.tenant_id == tenant_id, Page.site_id.in_(reference))
    )
    for site_id, facets in capture_rows.all():
        for facet in MEASURED_FACETS:
            value = (facets or {}).get(facet)
            if isinstance(value, int | float) and not isinstance(value, bool):
                facet_values[facet][site_id].append(float(value))
    site_facet: dict[str, dict[UUID, float]] = {
        facet: {sid: statistics.median(vals) for sid, vals in per_site.items()}
        for facet, per_site in facet_values.items()
    }

    # Ratings: each rater's latest per (target, dimension).
    latest: dict[tuple[str, UUID, str, str, str], tuple[datetime, int]] = {}
    for row in (
        await db.execute(
            select(PerceptionRating).where(PerceptionRating.tenant_id == tenant_id)
        )
    ).scalars():
        latest_key = (
            row.target_kind,
            row.target_id,
            row.dimension_key,
            row.rater_kind,
            row.rater_id,
        )
        if latest_key not in latest or row.created_at > latest[latest_key][0]:
            latest[latest_key] = (row.created_at, row.score)
    by_target: dict[tuple[str, UUID, str], list[int]] = defaultdict(list)
    for (kind, tid, dim, _rk, _rid), (_at, score) in latest.items():
        by_target[(kind, tid, dim)].append(score)
    target_ids_by_kind: dict[str, set[UUID]] = defaultdict(set)
    for kind, tid, _dim in by_target:
        target_ids_by_kind[kind].add(tid)
    site_of: dict[tuple[str, UUID], UUID] = {}
    for kind, ids in target_ids_by_kind.items():
        for tid, sid in (await target_sites(db, tenant_id, kind, ids)).items():
            site_of[(kind, tid)] = sid
    per_site_dim: dict[str, dict[UUID, list[float]]] = defaultdict(
        lambda: defaultdict(list)
    )
    for (kind, tid, dim), scores in by_target.items():
        target_site = site_of.get((kind, tid))
        if target_site is None or target_site not in reference:
            continue
        per_site_dim[dim][target_site].append(float(statistics.median(scores)))
    variables: list[tuple[str, str, dict[UUID, float]]] = [
        ("dimension", dim, {sid: statistics.median(v) for sid, v in per_site.items()})
        for dim, per_site in per_site_dim.items()
    ]

    # Traits: latest confirmed value per (site, trait).
    trait_latest: dict[tuple[UUID, str], tuple[datetime, int]] = {}
    for row in (
        await db.execute(
            select(SitePersonality).where(
                SitePersonality.tenant_id == tenant_id,
                SitePersonality.state == "confirmed",
                SitePersonality.site_id.in_(reference),
            )
        )
    ).scalars():
        tkey = (row.site_id, row.trait_key)
        if tkey not in trait_latest or row.created_at > trait_latest[tkey][0]:
            trait_latest[tkey] = (row.created_at, row.value)
    per_trait: dict[str, dict[UUID, float]] = defaultdict(dict)
    for (sid, trait), (_at, value) in trait_latest.items():
        per_trait[trait][sid] = float(value)
    variables.extend(("trait", trait, vals) for trait, vals in per_trait.items())

    report: list[Correlation] = []
    for kind, key, values in sorted(variables, key=lambda v: (v[0], v[1])):
        for facet in MEASURED_FACETS:
            facet_by_site = site_facet.get(facet, {})
            common = sorted(set(values) & set(facet_by_site), key=str)
            xs = [values[s] for s in common]
            ys = [facet_by_site[s] for s in common]
            r = pearson(xs, ys)
            flagged = (
                r is not None and len(common) >= FLAG_MIN_N and abs(r) >= FLAG_MIN_ABS_R
            )
            report.append(
                Correlation(
                    variable_kind=kind,
                    key=key,
                    facet=facet,
                    n=len(common),
                    r=None if r is None else round(r, 4),
                    flagged=flagged,
                )
            )
    return report


def flagged_keys(report: Iterable[Correlation]) -> set[str]:
    """Dimension and trait keys that appear in any flagged correlation."""
    return {c.key for c in report if c.flagged}


async def _judgements(
    db: AsyncSession,
    principal: MemoryPrincipal,
    kind: str,
    target_ids: list[UUID],
) -> tuple[list[PerceptionRating], list[Comparison]]:
    """The judgements of ``target_ids`` this caller may see.

    A non-operator never sees an OPERATOR row that touches a site which is
    not a confirmed reference (a holdout, or unconfirmed) — decided per row over
    EVERY target the row names, so a comparison of a reference page against
    a holdout one stays hidden when read through the reference side."""
    if not target_ids:
        return [], []
    rating_stmt = select(PerceptionRating).where(
        PerceptionRating.tenant_id == principal.tenant_id,
        PerceptionRating.target_kind == kind,
        PerceptionRating.target_id.in_(target_ids),
    )
    comparison_stmt = select(Comparison).where(
        Comparison.tenant_id == principal.tenant_id,
        Comparison.target_kind == kind,
        or_(Comparison.a_id.in_(target_ids), Comparison.b_id.in_(target_ids)),
    )
    ratings = list(
        (await db.execute(rating_stmt.order_by(PerceptionRating.created_at))).scalars()
    )
    comparisons = list(
        (await db.execute(comparison_stmt.order_by(Comparison.created_at))).scalars()
    )
    if is_operator(principal):
        return ratings, comparisons
    involved: set[UUID] = {r.target_id for r in ratings if r.rater_kind != "ai"}
    for c in comparisons:
        if c.rater_kind != "ai":
            involved |= {c.a_id, c.b_id}
    sites = await target_sites(db, principal.tenant_id, kind, list(involved))
    splits = await site_splits(db, principal.tenant_id, set(sites.values()))

    def reference(target: UUID) -> bool:
        site = sites.get(target)
        state = splits.get(site) if site is not None else None
        return state is not None and is_agent_reference_state(*state)

    ratings = [r for r in ratings if r.rater_kind == "ai" or reference(r.target_id)]
    comparisons = [
        c
        for c in comparisons
        if c.rater_kind == "ai" or (reference(c.a_id) and reference(c.b_id))
    ]
    return ratings, comparisons
