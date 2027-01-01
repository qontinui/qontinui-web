"""Supersede-corruption detection and embedding reindex."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.memory_lifecycle import ClusterItem
from app.services.memory_store._sql import _LIVE_DEDUP_PREDICATE, _live_predicate_for
from app.services.memory_store.records import format_pgvector

# ===========================================================================
# Corruption detection (Change 4)
#
# The 2026-08-04 incident's whole cost was that supersede corruption was only
# discoverable by wedging a migration — and therefore the fleet. These are the
# cheap periodic reads that surface it BEFORE it becomes a migration-time
# abort. Read-only by construction: none of them writes.
# ===========================================================================

# A part-suffixed title, reduced to its DOCUMENT identity. Chunked imports
# title parts "<doc> (part i/n)"; `memhold_adjudicate_02._CHUNK_TITLE` matches
# the same shape.
_PART_SUFFIX_RE = r"\s*\(part\s+\d+\s*/\s*\d+\)\s*$"


async def find_supersede_cycles(
    session: AsyncSession, *, tenant_id: UUID | None = None
) -> list[dict[str, Any]]:
    """Supersede 2-cycles: A→B while B→A. Expected empty.

    This is the shape `memhold_adjudicate_01` minted on 2026-08-01 and the
    one that failed `_02`'s ``not_live`` invariant. Measured 0 fleet-wide on
    2026-08-05 — this exists to keep it 0.

    ``a.memory_id < b.memory_id`` de-duplicates the symmetric join: a cycle
    satisfies the join from BOTH ends, so without it every cycle is reported
    twice and any count derived from this reads double.
    """
    where = "WHERE b.superseded_by = a.memory_id AND a.memory_id < b.memory_id"
    params: dict[str, Any] = {}
    if tenant_id is not None:
        where += " AND a.tenant_id = :tenant_id"
        params["tenant_id"] = tenant_id
    rows = await session.execute(
        text(
            f"""
            SELECT a.memory_id AS a_id, b.memory_id AS b_id,
                   a.tenant_id, a.title AS a_title, b.title AS b_title
              FROM coord.memory_records a
              JOIN coord.memory_records b ON b.memory_id = a.superseded_by
            {where}
            """
        ),
        params,
    )
    return [dict(r) for r in rows.mappings()]


async def find_supersede_edges_into_non_live(
    session: AsyncSession, *, tenant_id: UUID | None = None
) -> list[dict[str, Any]]:
    """Rows superseded onto a target that is itself NOT live.

    The GENERAL defect a liveness-as-sort-key ranking produces; the 2-cycle
    is only its most spectacular special case. A cycle check alone would have
    MISSED ``4a14e94e…``, whose damage is a chain — part 1/2 → a dead
    sync-conflict sidecar → the live part 2/2 — not a cycle.
    """
    where = (
        "WHERE m.superseded_by IS NOT NULL AND NOT (" + _live_predicate_for("s") + ")"
    )
    params: dict[str, Any] = {}
    if tenant_id is not None:
        where += " AND m.tenant_id = :tenant_id"
        params["tenant_id"] = tenant_id
    rows = await session.execute(
        text(
            f"""
            SELECT m.memory_id, m.tenant_id, m.title,
                   s.memory_id AS target_id, s.title AS target_title
              FROM coord.memory_records m
              JOIN coord.memory_records s ON s.memory_id = m.superseded_by
            {where}
            ORDER BY m.title
            """
        ),
        params,
    )
    return [dict(r) for r in rows.mappings()]


async def find_orphaned_document_parts(
    session: AsyncSession, *, tenant_id: UUID | None = None
) -> list[dict[str, Any]]:
    """Non-live part-N of a multi-part document whose other parts are LIVE.

    The shape that silently loses half a document: the orphan leaves
    retrieval while its siblings stay, and `decay_prune` physically DELETEs
    it once ``valid_until`` passes the 90-day grace.

    ⚠️ The predicate requires the superseder to be a DIFFERENT document.
    Without that term this also matches ordinary re-import dedup — part 1 of
    an import superseded onto part 1 of a LATER import of the same file — and
    "reviving" one of those resurrects a duplicate. Measured 2026-08-05: the
    loose shape matches 8 rows, of which 1 is exactly that false positive
    (``f689235f``, ``MEMORY.pre-compaction-2026-07-08``).
    """
    where = ""
    params: dict[str, Any] = {}
    if tenant_id is not None:
        where = "AND p.tenant_id = :tenant_id"
        params["tenant_id"] = tenant_id
    rows = await session.execute(
        text(
            f"""
            WITH parts AS (
                SELECT memory_id, tenant_id, title, source,
                       regexp_replace(title, '{_PART_SUFFIX_RE}', '') AS doc,
                       superseded_by, valid_until, is_tombstone,
                       ({_LIVE_DEDUP_PREDICATE}) AS is_live
                  FROM coord.memory_records
                 WHERE title ~ '\\(part\\s+\\d+\\s*/\\s*\\d+\\)'
            )
            SELECT p.memory_id, p.tenant_id, p.doc, p.valid_until,
                   p.superseded_by, s.title AS superseder_title
              FROM parts p
              JOIN coord.memory_records s ON s.memory_id = p.superseded_by
             WHERE NOT p.is_live
               AND p.is_tombstone = false
               AND EXISTS (
                    SELECT 1 FROM parts sib
                     WHERE sib.tenant_id = p.tenant_id AND sib.doc = p.doc
                       AND sib.is_live AND sib.memory_id <> p.memory_id
               )
               AND regexp_replace(s.title, '{_PART_SUFFIX_RE}', '')
                   IS DISTINCT FROM p.doc
               {where}
             ORDER BY p.doc
            """
        ),
        params,
    )
    return [dict(r) for r in rows.mappings()]


def cluster_items_from_rows(rows: list[dict[str, Any]]) -> list[ClusterItem]:
    """Adapt :func:`~app.services.memory_store.lifecycle.fetch_cluster_candidates` rows to clustering items."""
    return [
        ClusterItem(
            memory_id=r["memory_id"],
            embedding=r["embedding"],
            created_at=r["created_at"],
        )
        for r in rows
    ]


@dataclass(frozen=True)
class ReindexRow:
    """One row :func:`fetch_reindex_batch` selected for (re-)embedding.

    ``agent_partition`` is the job-grouping key of a private ``agent`` row —
    ``agent:<lower(scope_ref)>`` (``agent:`` for a NULL ref) — and ``None``
    for every other scope. The sweep groups its jobs on
    ``(tenant_id, agent_partition)``.
    """

    tenant_id: UUID
    memory_id: UUID
    content: str
    agent_partition: str | None


async def fetch_reindex_batch(
    session: AsyncSession, *, current_tag: str, limit: int
) -> list[ReindexRow]:
    """One batch of rows needing (re-)embedding, as :class:`ReindexRow`.

    ``tenant_id`` rides along because the sweep now ENQUEUES these rows
    rather than embedding them, and a job is tenant-bound (the claim is);
    the sweep itself stays tenant-agnostic, so its caller groups by tenant.

    ``agent_partition`` rides along for the same reason one level down
    (plan ``2026-11-04-web-memory-agent-scope-accepts-any-device-scope-ref``
    D3): a device may claim a job only when it can see EVERY target, and it
    sees only its own ``agent`` rows. So each device's agent rows go into
    jobs of their own — a job mixing two devices' agent rows, or one
    device's agent rows with tenant rows, would be claimable by the owner
    alone or by nobody, and the tenant rows in it would wait on that one
    device.

    Targets rows whose ``embedding_model`` differs from the deployed tag
    (including NULL) or whose ``embedding`` is NULL (the Bug-1b drift
    class), skipping tombstones. Oldest-first for stable progress.

    Rows with an IN-FLIGHT (``pending`` / ``claimed``) embedding job are
    excluded. This is what makes the sweep's enqueue loop TERMINATE: the
    sweep no longer embeds inline, so a row it queues stays un-embedded
    until a runner drains it, and without this exclusion every batch in
    the loop — and every subsequent daily run — would re-select the same
    oldest rows forever. ``done`` is deliberately NOT excluded here: a
    row that was actually embedded now has a non-NULL ``embedding`` at the
    deployed tag, so it drops out of this query on its own merits
    regardless of any ``done`` job. A ``done``-BUT-UNAPPLIED embedding job
    (the runner marked the job done without writing vectors, so the row's
    ``embedding`` is still NULL / at the wrong tag) legitimately
    re-selects here — and the kind-aware ``enqueue_jobs`` dedupe (a done
    embedding no longer participates in the live-input index) is what lets
    it be re-queued, even under the SAME tag. Excluding only in-flight
    jobs here is therefore the exact complement of that dedupe: together
    they let a stuck row heal without ever double-queuing a live one.

    **``session`` rows are never selected, so no embedding job ever targets
    one.** An embedding job hands its targets' CONTENTS to whichever runner
    claims it, and the claimer is a device principal, which the session
    partition is withheld from. So a session row stays as embedded as its
    writer made it — a row written without a vector is FTS-only for its
    whole life. If session rows ever need the vector arm, coord (which can
    prove the session) is the writer to send the vector, not this sweep.

    A session row whose vector predates a model bump is therefore never
    RE-embedded here either; ``degrade_stale_session_vectors`` drops that
    vector instead, so the row falls back to FTS-only rather than holding
    ``has_unmigrated_vectors`` True (and the tenant's cosine arm off) forever.
    """
    rows = await session.execute(
        text(
            """
            SELECT r.tenant_id, r.memory_id, r.content,
                   CASE WHEN r.scope = 'agent'
                        THEN 'agent:' || coalesce(lower(r.scope_ref), '')
                   END AS agent_partition
            FROM coord.memory_records r
            WHERE r.is_tombstone = false
              AND r.scope <> 'session'
              AND (r.embedding_model IS DISTINCT FROM :current_tag
                   OR r.embedding IS NULL)
              AND NOT EXISTS (
                  SELECT 1
                  FROM coord.memory_jobs j
                  WHERE j.kind = 'embedding'
                    AND j.status IN ('pending', 'claimed')
                    AND j.target_ids @> ARRAY[r.memory_id]
              )
            -- Justified, not overlooked: a work-queue scan wants progress
            -- and fairness, not recency, so a UUID tiebreak is harmless.
            ORDER BY r.created_at ASC, r.memory_id ASC
            LIMIT :limit
            """
        ),
        {"current_tag": current_tag, "limit": limit},
    )
    return [
        ReindexRow(
            tenant_id=UUID(str(r.tenant_id)),
            memory_id=UUID(str(r.memory_id)),
            content=str(r.content),
            agent_partition=r.agent_partition,
        )
        for r in rows
    ]


async def degrade_stale_session_vectors(
    session: AsyncSession, *, current_tag: str
) -> int:
    """Drop a ``session`` row's vector once it is not at the deployed tag.

    ``fetch_reindex_batch`` never selects a session row (an embedding job
    would hand its content to a device principal), so a session row's
    vector written under an older model is never rewritten. Left alone it
    would count in ``_UNMIGRATED_PROBE`` for good, and
    ``has_unmigrated_vectors`` would keep the cosine arm off for EVERY
    principal of that tenant. NULLing the vector and its tag degrades the
    row to FTS-only — the same posture a session row written without a
    vector already has — and lets the tenant's migration finish.

    Returns the number of rows degraded. Tombstones are left alone: the
    probe ignores them already.
    """
    result = await session.execute(
        text(
            """
            UPDATE coord.memory_records
            SET embedding = NULL,
                embedding_model = NULL,
                updated_at = now()
            WHERE scope = 'session'
              AND is_tombstone = false
              AND embedding IS NOT NULL
              AND embedding_model IS DISTINCT FROM :current_tag
            """
        ),
        {"current_tag": current_tag},
    )
    return int(getattr(result, "rowcount", 0) or 0)


async def update_embeddings(
    session: AsyncSession,
    updates: list[tuple[UUID, list[float]]],
    *,
    tag: str,
    now: datetime,
) -> None:
    """Write re-computed embeddings + the current model tag (executemany)."""
    if not updates:
        return
    await session.execute(
        text(
            """
            UPDATE coord.memory_records
            SET embedding = CAST(:embedding AS vector),
                embedding_model = :tag,
                updated_at = :now
            WHERE memory_id = :memory_id
            """
        ),
        [
            {
                "memory_id": memory_id,
                "embedding": format_pgvector(vector),
                "tag": tag,
                "now": now,
            }
            for memory_id, vector in updates
        ],
    )
