"""Sites of the design reference library: domains, the holdout split, visibility.

* **The holdout split** — :func:`intake_split`: the domain hash alone,
  assigned when the site is created.
* **Read filters** — :func:`public_tier_select` (the public-tier filter: zero
  private rows), :func:`agent_visible` / :func:`is_agent_reference` (confirmed
  reference sites only), :func:`is_hidden_holdout` (confirmed holdouts, hidden
  from CRUD) and :func:`facts_visible` (reference sites, any confirmation).
* **Principle support** — :func:`reference_support`.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterable
from typing import Any, Final
from uuid import UUID

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.design_refs import (
    Comparison,
    Component,
    DesignPrincipleEvidence,
    Flow,
    Page,
    PerceptionRating,
    Site,
)

#: The share of each style family's sites held out (Human judgement item 6).
HOLDOUT_BUCKETS: Final = 5  # 1 in 5 = 20%

LEVEL_MODELS: Final[dict[str, Any]] = {
    "site": Site,
    "page": Page,
    "flow": Flow,
    "component": Component,
}


def normalise_domain(value: str) -> str:
    """A bare lower-case host: scheme, path, port and a leading ``www.`` gone."""
    host = value.strip().lower()
    host = re.sub(r"\A[a-z][a-z0-9+.-]*://", "", host)
    host = host.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    host = host.rsplit("@", 1)[-1].split(":", 1)[0]
    return host.removeprefix("www.")


def url_domain_and_path(url: str) -> tuple[str, str]:
    rest = re.sub(r"\A[a-z][a-z0-9+.-]*://", "", url.strip(), flags=re.I)
    host, _, path = rest.partition("/")
    return normalise_domain(host), "/" + path.split("?", 1)[0].split("#", 1)[0]


def domain_bucket(domain: str) -> int:
    """``hash(domain)`` reduced to one of :data:`HOLDOUT_BUCKETS` buckets."""
    digest = hashlib.sha256(normalise_domain(domain).encode()).digest()
    return int.from_bytes(digest[:8], "big") % HOLDOUT_BUCKETS


async def intake_split(db: AsyncSession, tenant_id: UUID, domain: str) -> str:
    """The split a new site gets at intake (``POST /sites``).

    The domain hash alone: ``holdout`` when :func:`domain_bucket` is 0, else
    ``reference``. A domain already split in this tenant (its other-tier
    record, including a row assigned by the retired forced-balance rule) keeps
    that split, so one site is never a reference in one tier and a holdout in
    the other. The split is immutable once written (the DB trigger).
    """
    sibling = (
        await db.execute(
            select(Site.split).where(
                Site.tenant_id == tenant_id,
                Site.domain == normalise_domain(domain),
                Site.split.is_not(None),
            )
        )
    ).scalar()
    if sibling is not None:
        return str(sibling)
    return "holdout" if domain_bucket(domain) == 0 else "reference"


def public_tier_select(model: Any) -> Select[Any]:
    """THE public-tier read filter: rows of ``model`` a public route may
    serve — ``tier = 'public'`` and never ``rejected``. Every public route
    (Phase 6) builds on this; it returns zero private rows by construction."""
    stmt = select(model).where(model.tier == "public")
    if hasattr(model, "review_state"):
        stmt = stmt.where(model.review_state != "rejected")
    return stmt


def apply_public_tier(stmt: Select[Any], model: Any) -> Select[Any]:
    """The same filter applied to an existing statement over ``model``."""
    stmt = stmt.where(model.tier == "public")
    if hasattr(model, "review_state"):
        stmt = stmt.where(model.review_state != "rejected")
    return stmt


def agent_visible(stmt: Select[Any]) -> Select[Any]:
    """Exclude holdout sites and sites whose context is not yet confirmed (a
    statement joined to :class:`Site`): an agent-facing read serves a
    CONFIRMED REFERENCE site only."""
    return stmt.where(Site.split == "reference", Site.context_state == "confirmed")


def facts_visible(stmt: Select[Any]) -> Select[Any]:
    """Keep reference-split sites whatever their confirmation state (a
    statement joined to :class:`Site`). Used only by the measured-facts arms,
    which serve machine-measured numbers of an unconfirmed reference site."""
    return stmt.where(Site.split == "reference")


def is_agent_reference(site: Site) -> bool:
    """:func:`agent_visible`, per row: a confirmed reference site."""
    return is_agent_reference_state(site.split, site.context_state)


def is_agent_reference_state(split: str, context_state: str) -> bool:
    """:func:`is_agent_reference` over the ``(split, context_state)`` pair
    :func:`site_splits` returns."""
    return split == "reference" and context_state == "confirmed"


def is_hidden_holdout(site: Site) -> bool:
    """A confirmed holdout: hidden from every non-operator CRUD read. A
    holdout whose context is not yet confirmed stays visible to CRUD (the
    worker finds and uploads to it), and to no agent-facing read."""
    return site.split == "holdout" and site.context_state == "confirmed"


def site_labels(site: Site) -> list[str]:
    labels: list[str] = []
    if site.split == "holdout":
        labels.append("holdout")
    if site.context_state != "confirmed":
        labels.append("context_unconfirmed")
    return labels


async def target_sites(
    db: AsyncSession, tenant_id: UUID, kind: str, ids: Iterable[UUID]
) -> dict[UUID, UUID]:
    """``{target_id: site_id}`` for the tenant's site/page/component ids;
    an id the tenant does not hold is absent."""
    wanted = list(set(ids))
    if not wanted:
        return {}
    if kind == "site":
        stmt = select(Site.id, Site.id).where(
            Site.tenant_id == tenant_id, Site.id.in_(wanted)
        )
    elif kind == "page":
        stmt = select(Page.id, Page.site_id).where(
            Page.tenant_id == tenant_id, Page.id.in_(wanted)
        )
    elif kind == "component":
        stmt = (
            select(Component.id, Page.site_id)
            .join(Page, Page.id == Component.page_id)
            .where(Component.tenant_id == tenant_id, Component.id.in_(wanted))
        )
    else:
        raise ValueError(f"unknown judgement target kind {kind!r}")
    return {row[0]: row[1] for row in (await db.execute(stmt)).all()}


async def evidence_site_ids(
    db: AsyncSession, tenant_id: UUID, kind: str, evidence_id: UUID
) -> list[UUID] | None:
    """The sites a rating or comparison touches (both of a comparison's), or
    None when the tenant holds no such evidence row."""
    if kind == "perception_rating":
        rating = (
            await db.execute(
                select(PerceptionRating).where(
                    PerceptionRating.tenant_id == tenant_id,
                    PerceptionRating.id == evidence_id,
                )
            )
        ).scalar_one_or_none()
        if rating is None:
            return None
        sites = await target_sites(
            db, tenant_id, rating.target_kind, [rating.target_id]
        )
        return sorted(set(sites.values()), key=str)
    if kind == "comparison":
        comparison = (
            await db.execute(
                select(Comparison).where(
                    Comparison.tenant_id == tenant_id, Comparison.id == evidence_id
                )
            )
        ).scalar_one_or_none()
        if comparison is None:
            return None
        sites = await target_sites(
            db, tenant_id, comparison.target_kind, [comparison.a_id, comparison.b_id]
        )
        return sorted(set(sites.values()), key=str)
    raise ValueError(f"unknown evidence kind {kind!r}")


async def site_splits(
    db: AsyncSession, tenant_id: UUID, site_ids: Iterable[UUID]
) -> dict[UUID, tuple[str, str]]:
    """``{site_id: (split, context_state)}`` for the tenant's sites."""
    ids = list(set(site_ids))
    if not ids:
        return {}
    rows = await db.execute(
        select(Site.id, Site.split, Site.context_state).where(
            Site.tenant_id == tenant_id, Site.id.in_(ids)
        )
    )
    return {row[0]: (row[1], row[2]) for row in rows.all()}


async def reference_support(
    db: AsyncSession, tenant_id: UUID, principle_id: UUID
) -> set[UUID]:
    """The distinct REFERENCE sites a principle's supporting evidence spans."""
    rows = (
        await db.execute(
            select(DesignPrincipleEvidence.site_ids).where(
                DesignPrincipleEvidence.tenant_id == tenant_id,
                DesignPrincipleEvidence.principle_id == principle_id,
                DesignPrincipleEvidence.role == "supports",
            )
        )
    ).scalars()
    sites: set[UUID] = set()
    for ids in rows:
        sites.update(ids)
    splits = await site_splits(db, tenant_id, sites)
    return {
        sid
        for sid, (split, state) in splits.items()
        if is_agent_reference_state(split, state)
    }
