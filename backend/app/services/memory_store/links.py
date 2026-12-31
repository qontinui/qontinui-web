"""The ``coord.memory_links`` graph layer."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import Float, Text, bindparam, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.memory_store._sql import _LIVE_DEDUP_PREDICATE
from app.services.memory_store.records import (
    ARM_LIMIT,
    UNRESTRICTED,
    ScopeVisibility,
    _expanding_scope_binds,
    _scope_exclusion,
    _target_scope_exclusion,
    _validity_filters,
)

# ===========================================================================
# Librarian Phase 4 — coord.memory_links graph layer
# ===========================================================================
#
# Typed, directed edges between memory records (schema:
# ``backend/alembic/versions/coord_memory_links.py``). All edge SQL lives
# here with the rest of the ``coord.*`` memory literals.

# Ranking weights for the link-expansion retrieval arm
# (``2026-07-29-memory-link-expansion-retrieval-arm.md`` §3). Relation is
# WEIGHTED, never filtered: a stronger relation orders its neighbour
# earlier in the arm, but the arm's fused contribution is still
# ``1/(k + rank)``, so no weight can swamp the semantic arm. Higher is
# better. ``supersedes`` leads because the successor is almost always the
# record the caller actually wanted. Any relation absent from this map
# (a future vocabulary addition) weighs 0.0 — ranked last, never dropped.
LINK_RELATION_WEIGHTS: dict[str, float] = {
    "supersedes": 1.0,
    "depends_on": 0.8,
    "implements": 0.6,
    "related": 0.4,
}


@dataclass(frozen=True)
class MemoryLinkInsert:
    """One edge in a set-based :func:`insert_links_batch` call."""

    source_id: UUID
    target_id: UUID
    relation: str
    description: str | None


async def resolve_link_targets(
    session: AsyncSession,
    tenant_id: UUID,
    refs: list[str],
    visibility: ScopeVisibility = UNRESTRICTED,
) -> dict[str, UUID]:
    """Resolve link ``target_ref`` strings to LIVE record ids, tenant-bound.

    ``visibility`` (the endpoint's ``scope_visibility`` answer) is applied
    in all three lookups, so a ref naming a withheld record — by id, by
    content hash or by title — resolves to nothing and drops like a
    nonexistent one. That keeps a link write from confirming a withheld id,
    content or title. In the title lookup it is applied BEFORE the
    ``GROUP BY``, so ambiguity is judged over the rows this caller may see.

    Each ref is tried as a ``memory_id`` (UUID string) first, then as a
    ``content_hash``, then as an **exact title**. Only LIVE rows (the
    dedup-liveness predicate — tombstoned / superseded / validity-ended rows
    never anchor an edge) resolve. Returns ``{ref: memory_id}`` for the refs
    that resolved; unresolved refs are simply absent (the caller drops +
    counts them).

    **Why title resolution exists.** ``memory_id`` and ``content_hash`` are
    the only two identifiers an edge could name until now, and a caller
    recording a memory knows neither for the record it wants to link to — it
    knows the TITLE, because it just read it. That gap is why
    ``coord.memory_links`` had no writer at all: the field was expressible
    only by a caller that had already round-tripped the target. Plan
    ``2026-08-08-memory-graph-has-no-writer``.

    **Order is load-bearing.** UUID and content_hash are exact identifiers and
    must never be shadowed by a title that happens to collide with one, so
    titles are tried LAST and only for refs nothing else claimed.

    **Ambiguity drops rather than guessing.** A title matching more than one
    LIVE record resolves to nothing and is dropped+counted by the caller.
    Binding silently to "the newest one" would make the edge assert a target
    the author never named — and an edge is an assertion. Dropping is also
    the existing contract for an unresolvable ref, so this adds no new
    failure mode for callers to handle.
    """
    if not refs:
        return {}
    scope_clause, scope_params = _scope_exclusion(visibility, alias="memory_records")
    unique_refs = list(dict.fromkeys(refs))
    resolved: dict[str, UUID] = {}

    uuid_by_ref: dict[str, UUID] = {}
    for ref in unique_refs:
        try:
            uuid_by_ref[ref] = UUID(ref)
        except ValueError:
            continue
    if uuid_by_ref:
        stmt = text(
            f"""
            SELECT memory_id FROM coord.memory_records
            WHERE tenant_id = :tenant_id AND memory_id IN :ids
              AND {_LIVE_DEDUP_PREDICATE}{scope_clause}
            """
        ).bindparams(
            bindparam("ids", expanding=True), *_expanding_scope_binds(scope_params)
        )
        rows = await session.execute(
            stmt,
            {
                "tenant_id": tenant_id,
                "ids": list(set(uuid_by_ref.values())),
                **scope_params,
            },
        )
        found_ids = {UUID(str(r.memory_id)) for r in rows}
        for ref, candidate in uuid_by_ref.items():
            if candidate in found_ids:
                resolved[ref] = candidate

    remaining = [r for r in unique_refs if r not in resolved]
    if remaining:
        stmt = text(
            f"""
            SELECT memory_id, content_hash FROM coord.memory_records
            WHERE tenant_id = :tenant_id AND content_hash IN :hashes
              AND {_LIVE_DEDUP_PREDICATE}{scope_clause}
            """
        ).bindparams(
            bindparam("hashes", expanding=True), *_expanding_scope_binds(scope_params)
        )
        rows = await session.execute(
            stmt, {"tenant_id": tenant_id, "hashes": remaining, **scope_params}
        )
        by_hash = {str(r.content_hash): UUID(str(r.memory_id)) for r in rows}
        for ref in remaining:
            if ref in by_hash:
                resolved[ref] = by_hash[ref]

    # Third and last: exact title. ``HAVING count(*) = 1`` is what makes
    # ambiguity drop instead of resolving arbitrarily — a title held by two
    # LIVE records yields no row at all, so the ref falls through unresolved
    # exactly like a nonexistent one. Doing the disambiguation in SQL rather
    # than by fetching candidates keeps it a single round trip and makes the
    # rule impossible to bypass by reading the result differently.
    #
    # SCALING NOTE: there is no index on ``(tenant_id, title)``, so this
    # filters the tenant's rows on title rather than seeking. Deliberate for
    # now — it runs only on a write that DECLARES links (currently none in
    # production, which is what this whole path exists to change) and only for
    # refs that neither exact identifier claimed. Add the index when either
    # tenant corpora or link-carrying writes grow; it is a `coord.*` DDL
    # change and so belongs in a web alembic migration, not here.
    remaining = [r for r in unique_refs if r not in resolved]
    if remaining:
        stmt = text(
            f"""
            SELECT title, min(memory_id::text) AS memory_id
            FROM coord.memory_records
            WHERE tenant_id = :tenant_id AND title IN :titles
              AND {_LIVE_DEDUP_PREDICATE}{scope_clause}
            GROUP BY title
            HAVING count(*) = 1
            """
        ).bindparams(
            bindparam("titles", expanding=True), *_expanding_scope_binds(scope_params)
        )
        rows = await session.execute(
            stmt, {"tenant_id": tenant_id, "titles": remaining, **scope_params}
        )
        by_title = {str(r.title): UUID(str(r.memory_id)) for r in rows}
        for ref in remaining:
            if ref in by_title:
                resolved[ref] = by_title[ref]
    return resolved


async def insert_links_batch(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    items: list[MemoryLinkInsert],
) -> int:
    """Set-based edge upsert: ``ON CONFLICT DO NOTHING`` on the edge key.

    The conflict target is the ``uq_memory_links_edge`` unique index
    ``(tenant_id, source_id, target_id, relation)`` — re-declaring an
    existing edge is a silent no-op. Returns the number of edges
    actually inserted.
    """
    if not items:
        return 0
    stmt = text(
        """
        INSERT INTO coord.memory_links
            (tenant_id, source_id, target_id, relation, description)
        SELECT :tenant_id, u.source_id, u.target_id, u.relation, u.description
        FROM unnest(
                 CAST(:source_ids AS uuid[]),
                 CAST(:target_ids AS uuid[]),
                 CAST(:relations AS text[]),
                 CAST(:descriptions AS text[])
             ) AS u(source_id, target_id, relation, description)
        ON CONFLICT (tenant_id, source_id, target_id, relation) DO NOTHING
        RETURNING link_id
        """
    ).bindparams(
        bindparam("source_ids", type_=ARRAY(Text())),
        bindparam("target_ids", type_=ARRAY(Text())),
        bindparam("relations", type_=ARRAY(Text())),
        bindparam("descriptions", type_=ARRAY(Text())),
    )
    rows = await session.execute(
        stmt,
        {
            "tenant_id": tenant_id,
            "source_ids": [str(i.source_id) for i in items],
            "target_ids": [str(i.target_id) for i in items],
            "relations": [i.relation for i in items],
            "descriptions": [i.description for i in items],
        },
    )
    return len(rows.fetchall())


async def fetch_outbound_links(
    session: AsyncSession,
    tenant_id: UUID,
    source_ids: list[UUID],
    visibility: ScopeVisibility = UNRESTRICTED,
) -> dict[UUID, list[dict[str, Any]]]:
    """Outbound edges for ``source_ids``, grouped by source. Tenant-bound.

    ``visibility`` (the endpoint's ``scope_visibility`` answer) drops an
    edge whose TARGET is a record it hides, so a visible row's
    links cannot disclose the id of a row the caller may not see. Empty →
    every edge.
    """
    if not source_ids:
        return {}
    target_clause, scope_params = _target_scope_exclusion("l.target_id", visibility)
    stmt = text(
        f"""
        SELECT l.link_id, l.source_id, l.target_id, l.relation, l.description,
               l.created_at
        FROM coord.memory_links l
        WHERE l.tenant_id = :tenant_id AND l.source_id IN :ids{target_clause}
        -- Justified, not overlooked: no LIMIT truncates this full-set
        -- read, so the random-UUID tiebreak selects nothing.
        ORDER BY l.created_at ASC, l.link_id ASC
        """
    ).bindparams(bindparam("ids", expanding=True))
    stmt = stmt.bindparams(*_expanding_scope_binds(scope_params))
    rows = await session.execute(
        stmt, {"tenant_id": tenant_id, "ids": source_ids, **scope_params}
    )
    out: dict[UUID, list[dict[str, Any]]] = {}
    for r in rows.mappings():
        d = dict(r)
        d["link_id"] = UUID(str(d["link_id"]))
        d["source_id"] = UUID(str(d["source_id"]))
        d["target_id"] = UUID(str(d["target_id"]))
        out.setdefault(d["source_id"], []).append(d)
    return out


async def link_expansion(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    seed_ids: list[UUID],
    as_of: datetime | None,
    kinds: list[str] | None,
    scopes: list[str],
    scope_ref: str | None,
    min_importance: float | None,
    since: datetime | None,
    title_prefix: str | None = None,
    arm_limit: int = ARM_LIMIT,
) -> list[UUID]:
    """Graph arm: one-hop neighbours of ``seed_ids``, best-first ids.

    The third RRF arm
    (``2026-07-29-memory-link-expansion-retrieval-arm.md``). ``seed_ids``
    are the head of the vector+FTS fuse, in rank order; the result is the
    records one edge away from them that the caller is allowed to see.

    Four properties are load-bearing:

    * **Bidirectional, spelled as a ``UNION ALL`` of two directional
      halves — never a single ``OR``.** An ``implements`` edge is
      evidence in both directions, so restricting to outbound (as
      :func:`graph_edges` does) would halve the recall benefit. But
      ``WHERE tenant_id = :t AND (source_id = ANY(...) OR target_id =
      ANY(...))`` leaves the planner to find a BitmapOr and degrades to a
      scan of the tenant's edge partition when it doesn't. Two halves let
      each drive its own index (``idx_memory_links_tenant_source`` /
      ``idx_memory_links_tenant_target``).
    * **Each half is a correlated ``LATERAL`` per seed, not a join
      against a seed relation.** This is the difference between the arm
      costing one index descent per seed and costing a scan of the
      tenant's whole edge partition, and it is NOT a matter of taste —
      it was measured (PostgreSQL 16, 100k records / 60k edges for the
      subject tenant among 201 tenants, EXPLAIN of the SQL SQLAlchemy
      actually emits, ``plan_cache_mode = force_generic_plan``). Spelled
      as a join against a ``seeds`` relation, PostgreSQL prices
      ``tenant_id = $1`` off ``ndistinct`` under a **generic** plan —
      ~309 rows, not the tenant's real ~60k — and picks a hash join,
      reading every edge the tenant owns and discarding ~99.9% of them:
      ``Index Cond: (tenant_id = $4)`` alone with **59,990 rows scanned
      to produce 7**, at 317 ms cold / 131 ms warm. Which half flips is
      planner-dependent
      (a variant of the same shape degraded in both halves at 72 ms), so
      neither half can be assumed safe. Two candidate fixes were measured
      and both FAILED: ``NOT MATERIALIZED`` on the seeds CTE still hash
      joins the full partition (25 ms), and the seed ids inlined as
      ``= ANY(:seeds)`` or ``IN (...)`` land the ScalarArrayOp as a
      post-scan ``Filter`` rather than an index cond (16 / 24 ms — still
      59,990 rows removed by filter). A ``LATERAL`` carrying a ``LIMIT``
      cannot be flattened into a hash join, so the parameterized inner
      index scan is *structural* rather than a planner preference:
      measured
      ``Index Cond: ((tenant_id = $4) AND (source_id = s.seed_id))`` on
      ``idx_memory_links_tenant_source`` and
      ``Index Cond: ((tenant_id = $4) AND (target_id = s_1.seed_id))``
      on ``idx_memory_links_tenant_target``, no ``Seq Scan`` at any node,
      at 1.6 ms. (Plan §7 item 7 is exactly this assertion.)
    * **Validity- and scope-filtered exactly like the other two arms.**
      The neighbour is JOINed to ``coord.memory_records`` and put through
      :func:`_validity_filters`. Without that join this arm would surface
      tombstoned records, validity-expired records, and — worst — another
      agent's or another session's ``scope_ref``-gated rows to a caller
      who never named that ref. That is a cross-principal leak, not a
      staleness bug. (:func:`graph_edges` has this hole today; the plan
      leaves ``POST /graph`` alone but the arm must not inherit it.)
    * **Seeds are excluded.** A seed already ranks in the arms that
      produced it; re-emitting it here would double-count it in the fuse.
      The exclusion sits INSIDE each ``LATERAL`` so a seed-to-seed edge
      cannot consume a fan-out slot it can never be emitted from.

    **Ranking is round-robin across seeds, not seed-major.** Each seed's
    neighbours are ranked within that seed (``relation_weight``
    descending — :data:`LINK_RELATION_WEIGHTS` — then ``neighbour_id`` as
    the deterministic tie-break), and the arm is ordered by
    ``(fanout_rank, seed_rank, relation_weight DESC, neighbour_id)``:
    every seed's best neighbour before any seed's second. Ordering
    seed-major instead (``seed_rank`` first) lets ONE hub seed drain the
    whole arm — a seed with 200 ``related`` edges would fill all
    ``arm_limit`` slots ordered by lowest UUID, which is uncorrelated
    with relevance, and seeds 2..N would contribute nothing. ``seed_rank``
    is 1-based (``WITH ORDINALITY``) and stays in the key as the
    tie-break between seeds at equal fan-out depth, so seed quality still
    matters — it just no longer starves.

    **Fan-out is capped per seed, before the validity join and the
    sort.** ``arm_limit`` doubles as the per-seed bound: no single seed
    can contribute more than the whole arm, so a tighter cap would be
    lossy (one seed legitimately supplies all 50 when the others have no
    neighbours) and a looser one would let a hub's degree drive the join
    and the sort. Uncapped, every edge touching any seed was
    materialized, joined and ``DISTINCT ON``-sorted before being cut to
    ``arm_limit`` — join and sort work that scaled with the hub's degree
    rather than with the arm's size. Measured on the same fixture, the
    validity join dropped from 217 probes to 66.

    Consequence for bound disclosure: because the cut runs BEFORE the
    validity filter, a seed whose fan-out was capped can yield far fewer
    than ``arm_limit`` ids here, so saturation is NOT observable from the
    returned list. ``POST /memory/query`` therefore treats an expanded
    link arm as capped unconditionally (``at_least`` / ``unknown``, never
    ``exact``) — plan
    ``2026-09-05-every-bounded-read-is-a-page-that-reads-as-a-corpus``.

    A neighbour reachable from several seeds or relations is emitted
    ONCE, under its BEST (lowest fan-out rank, then lowest seed_rank,
    then highest weight) pairing.
    """
    if not seed_ids:
        return []
    where, params = _validity_filters(
        kinds=kinds,
        scopes=scopes,
        scope_ref=scope_ref,
        min_importance=min_importance,
        since=since,
        title_prefix=title_prefix,
    )
    stmt = text(
        f"""
        WITH seeds(seed_id, seed_rank) AS (
            SELECT s.seed_id, s.ord
            FROM unnest(CAST(:seed_ids AS uuid[]))
                 WITH ORDINALITY AS s(seed_id, ord)
        ),
        weights(relation, weight) AS (
            SELECT w.relation, w.weight
            FROM unnest(CAST(:link_relations AS text[]),
                        CAST(:link_weights AS float8[]))
                 AS w(relation, weight)
        ),
        neighbours(neighbour_id, seed_rank, relation_weight) AS (
            SELECT n.neighbour_id, s.seed_rank, n.relation_weight
            FROM seeds s
            CROSS JOIN LATERAL (
                SELECT l.target_id AS neighbour_id,
                       COALESCE(w.weight, 0.0) AS relation_weight
                FROM coord.memory_links l
                LEFT JOIN weights w ON w.relation = l.relation
                WHERE l.tenant_id = :tenant_id
                  AND l.source_id = s.seed_id
                  AND l.target_id <> ALL (CAST(:seed_ids AS uuid[]))
                ORDER BY COALESCE(w.weight, 0.0) DESC, l.target_id ASC
                LIMIT :arm_limit
            ) n
            UNION ALL
            SELECT n.neighbour_id, s.seed_rank, n.relation_weight
            FROM seeds s
            CROSS JOIN LATERAL (
                SELECT l.source_id AS neighbour_id,
                       COALESCE(w.weight, 0.0) AS relation_weight
                FROM coord.memory_links l
                LEFT JOIN weights w ON w.relation = l.relation
                WHERE l.tenant_id = :tenant_id
                  AND l.target_id = s.seed_id
                  AND l.source_id <> ALL (CAST(:seed_ids AS uuid[]))
                ORDER BY COALESCE(w.weight, 0.0) DESC, l.source_id ASC
                LIMIT :arm_limit
            ) n
        ),
        per_seed AS (
            SELECT DISTINCT ON (n.seed_rank, n.neighbour_id)
                   n.seed_rank AS seed_rank,
                   n.neighbour_id AS neighbour_id,
                   n.relation_weight AS relation_weight
            FROM neighbours n
            ORDER BY n.seed_rank, n.neighbour_id, n.relation_weight DESC
        ),
        capped AS (
            SELECT q.neighbour_id, q.seed_rank, q.relation_weight, q.fanout_rank
            FROM (
                SELECT p.neighbour_id, p.seed_rank, p.relation_weight,
                       ROW_NUMBER() OVER (
                           PARTITION BY p.seed_rank
                           ORDER BY p.relation_weight DESC, p.neighbour_id ASC
                       ) AS fanout_rank
                FROM per_seed p
            ) q
            WHERE q.fanout_rank <= :arm_limit
        ),
        best AS (
            SELECT DISTINCT ON (c.neighbour_id)
                   c.neighbour_id AS neighbour_id,
                   c.fanout_rank AS fanout_rank,
                   c.seed_rank AS seed_rank,
                   c.relation_weight AS relation_weight
            FROM capped c
            JOIN coord.memory_records r ON r.memory_id = c.neighbour_id
            WHERE {where}
            ORDER BY c.neighbour_id, c.fanout_rank ASC, c.seed_rank ASC,
                     c.relation_weight DESC
        )
        SELECT neighbour_id
        FROM best
        ORDER BY fanout_rank ASC, seed_rank ASC,
                 relation_weight DESC, neighbour_id ASC
        LIMIT :arm_limit
        """
    ).bindparams(
        bindparam("scopes", expanding=True),
        bindparam("seed_ids", type_=ARRAY(Text())),
        bindparam("link_relations", type_=ARRAY(Text())),
        bindparam("link_weights", type_=ARRAY(Float())),
    )
    if "kinds" in params:
        stmt = stmt.bindparams(bindparam("kinds", expanding=True))
    rows = await session.execute(
        stmt,
        {
            **params,
            "tenant_id": tenant_id,
            "as_of": as_of,
            "seed_ids": [str(s) for s in seed_ids],
            "link_relations": list(LINK_RELATION_WEIGHTS),
            "link_weights": list(LINK_RELATION_WEIGHTS.values()),
            "arm_limit": arm_limit,
        },
    )
    return [UUID(str(r.neighbour_id)) for r in rows]


async def graph_edges(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    root_id: UUID,
    depth: int,
    relations: list[str] | None,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> list[dict[str, Any]]:
    """Bounded outbound traversal from ``root_id`` over ``coord.memory_links``.

    One ``WITH RECURSIVE`` walk: level 1 is the root's outbound edges;
    each further level follows the targets' outbound edges, up to
    ``depth`` levels. Every arm is tenant-bound. Cycle safety is the
    depth cap itself — a cycle re-surfaces edges at increasing depth
    until the cap terminates the recursion, and the final DISTINCT
    collapses the repeats. Returns unique edge rows.

    ``visibility`` (the endpoint's ``scope_visibility`` answer) stops the
    walk stepping ONTO a record it hides, in both arms: the
    edge into it is not returned, and since the recursion only continues
    from a returned edge's target, nothing reached solely through it is
    either. The caller checks the root itself. Empty → the walk is
    unchanged.
    """
    target_clause, scope_params = _target_scope_exclusion("l.target_id", visibility)
    walk_clause = (" AND l.relation IN :relations" if relations else "") + target_clause
    stmt = text(
        f"""
        WITH RECURSIVE walk
            (link_id, source_id, target_id, relation, description,
             created_at, depth) AS (
            SELECT l.link_id, l.source_id, l.target_id, l.relation,
                   l.description, l.created_at, 1
            FROM coord.memory_links l
            WHERE l.tenant_id = :tenant_id
              AND l.source_id = :root_id{walk_clause}
            UNION
            SELECT l.link_id, l.source_id, l.target_id, l.relation,
                   l.description, l.created_at, w.depth + 1
            FROM coord.memory_links l
            JOIN walk w ON l.source_id = w.target_id
            WHERE l.tenant_id = :tenant_id
              AND w.depth < :depth{walk_clause}
        )
        SELECT DISTINCT link_id, source_id, target_id, relation,
                        description, created_at
        FROM walk
        -- Justified, not overlooked: no LIMIT truncates this full-set
        -- read, so the random-UUID tiebreak selects nothing.
        ORDER BY created_at ASC, link_id ASC
        """
    )
    if relations:
        stmt = stmt.bindparams(bindparam("relations", expanding=True))
    stmt = stmt.bindparams(*_expanding_scope_binds(scope_params))
    params: dict[str, Any] = {
        "tenant_id": tenant_id,
        "root_id": root_id,
        "depth": depth,
        **scope_params,
    }
    if relations:
        params["relations"] = relations
    rows = await session.execute(stmt, params)
    out: list[dict[str, Any]] = []
    for r in rows.mappings():
        d = dict(r)
        d["link_id"] = UUID(str(d["link_id"]))
        d["source_id"] = UUID(str(d["source_id"]))
        d["target_id"] = UUID(str(d["target_id"]))
        out.append(d)
    return out
