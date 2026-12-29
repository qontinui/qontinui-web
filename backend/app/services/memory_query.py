"""The memory query pipeline: retrieval arms, rank fusion, response shaping.

``memory_retrieval`` stays pure (no SQL, no I/O); this module does the I/O around
it. Calls the store as ``store.X``, so a test that patches the store intercepts it.
"""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core import bounded_read
from app.core.config import settings
from app.schemas.memory import (
    MEMORY_ENUMERATION_DOOR,
    MemoryQueryEcho,
    MemoryQueryHit,
    MemoryQueryRequest,
    MemoryQueryResponse,
)
from app.services import memory_store as store
from app.services.memory_principal import MemoryPrincipal
from app.services.memory_retrieval import rrf_fuse
from app.services.memory_vectors import EMBEDDING_MODEL_TAG

# Scopes a query sees when it doesn't ask for narrower ones. `agent` /
# `session` rows require an explicit opt-in + matching scope_ref.
_DEFAULT_QUERY_SCOPES = ["tenant", "runner"]

# How many heads of the FIRST (vector+FTS) fuse seed the link-expansion
# arm. Deliberately independent of the caller's `limit`: the seed slice
# is taken PRE-limit, so a `limit=3` query still expands from the best
# 10 combined hits. Small on purpose — one hop from a bounded seed set is
# what keeps a graph arm from turning into a full-table scan (the per-arm
# fan-out is separately capped by store.ARM_LIMIT).
LINK_SEED_COUNT = 10

# Per-arm weights on the RRF contribution (`w / (k + rank)`). Arms absent
# here weigh 1.0, so `vector` and `fts` are unchanged textbook RRF.
#
# The link arm is DAMPED because plain RRF assumes every arm's rank-1 means
# roughly the same thing, and "one hop from a seed" is a far weaker claim
# than "nearest neighbour in the embedding space". Measured on the golden
# set (plan 2026-08-08-memory-graph-has-no-writer §4a), an equal vote cost
# MRR 0.8306 -> 0.2918 and nDCG@10 0.8412 -> 0.4402 while recall@20 held at
# 1.0 — a ranking collapse invisible to the widest metric.
#
# 0.1 is the LARGEST swept weight whose regression is within fixture noise
# (MRR 0.8293, nDCG@10 0.8397 — both within 0.002 of the arm-off baseline),
# chosen so the arm keeps as much tie-breaking signal as it safely can
# rather than being damped into a no-op. The full sweep:
#
#     w_link:  1.00   0.50   0.25   0.10   0.05   0.02
#     MRR:   0.2918 0.2918 0.3569 0.8293 0.8306 0.8306   (arm off: 0.8306)
#
# PROVISIONAL, and deliberately not tuned finer: on this 30-record corpus
# `ARM_LIMIT` (50) exceeds the corpus, so the vector arm ranks everything
# and the link arm can only RE-RANK, never add a hit. No weight improved any
# metric — damping makes the arm harmless, not useful. Re-tune against a
# corpus larger than ARM_LIMIT (that plan's Phase 6), where the arm can
# finally contribute hits the other arms missed.
ARM_WEIGHTS = {"link": 0.1}


async def run_query(
    db: AsyncSession,
    principal: MemoryPrincipal,
    payload: MemoryQueryRequest,
    visibility: store.ScopeVisibility,
) -> MemoryQueryResponse:
    """Run every retrieval arm ``payload`` asks for, fuse, and shape the answer.

    ``payload`` carries the RESOLVED agent ``scope_ref``; the route documents
    the wire contract.
    """
    # Left as ``None`` when the caller names no instant, so validity is
    # evaluated against the row's OWN transaction-stamped timestamps
    # rather than a clock read here. Substituting an app-host
    # ``datetime.now(UTC)`` made a just-written record invisible to the
    # query that follows it whenever the database clock ran ahead of this
    # host's. See ``memory_store._EFFECTIVE_NOW_SQL``.
    as_of = payload.as_of
    scopes: list[str] = (
        list(payload.scopes) if payload.scopes else list(_DEFAULT_QUERY_SCOPES)
    )
    kinds: list[str] | None = list(payload.kinds) if payload.kinds else None
    scope_ref = payload.scope_ref

    filter_kwargs: dict[str, Any] = {
        "tenant_id": principal.tenant_id,
        "as_of": as_of,
        "kinds": kinds,
        "scopes": scopes,
        "scope_ref": scope_ref,
        "min_importance": payload.min_importance,
        "since": payload.since,
        # Applied inside the shared WHERE fragment, so every arm below
        # (vector, FTS, link expansion, anchored) honours it.
        "title_prefix": payload.title_prefix,
    }
    vector_arm: Literal["hybrid", "skipped_no_embedding", "skipped_migrating"]
    vector_hits: list[tuple[UUID, float]]
    if payload.query_embedding is None:
        # Checked first: a caller with no vector needs no corpus probe.
        vector_hits = []
        vector_arm = "skipped_no_embedding"
    elif await store.has_unmigrated_vectors(
        db, tenant_id=principal.tenant_id, current_tag=EMBEDDING_MODEL_TAG
    ):
        vector_hits = []
        vector_arm = "skipped_migrating"
    else:
        vector_hits = await store.vector_search(
            db, query_embedding=payload.query_embedding, **filter_kwargs
        )
        vector_arm = "hybrid"
    fts_ids = await store.fts_search(db, query_text=payload.query_text, **filter_kwargs)

    vector_ids = [mid for mid, _sim in vector_hits]
    # First fuse: picks the SEEDS. They must be the best COMBINED
    # evidence, not the head of either arm alone — hence a fuse rather
    # than a concatenation, and hence two fuses rather than one.
    fused_2 = rrf_fuse({"vector": vector_ids, "fts": fts_ids})

    link_arm: Literal["expanded", "skipped_disabled", "skipped_no_seeds"]
    link_ids: list[UUID] = []
    seed_ids = [h.id for h in fused_2[:LINK_SEED_COUNT]]
    if not payload.link_expansion:
        link_arm = "skipped_disabled"
        fused = fused_2
    elif not seed_ids:
        # Nothing matched either arm, so there is nothing to hop FROM.
        # Reported distinctly from `expanded`: no expansion query ran.
        link_arm = "skipped_no_seeds"
        fused = fused_2
    else:
        link_ids = await store.link_expansion(db, seed_ids=seed_ids, **filter_kwargs)
        link_arm = "expanded"
        # Second fuse: the answer. Pure in-memory math over <= 3x50 ids.
        fused = rrf_fuse(
            {"vector": vector_ids, "fts": fts_ids, "link": link_ids},
            weights=ARM_WEIGHTS,
        )

    # Bound disclosure (plan 2026-09-05-every-bounded-read-is-a-page-that-
    # reads-as-a-corpus, Phase 3), measured BEFORE the cut below. An arm
    # that returned a full ARM_LIMIT was capped in SQL, so the fused pool
    # may be missing matches no arm returned; only when no arm was capped
    # is the pool the whole match set.
    #
    # The link arm is treated as capped WHENEVER it ran. Its per-seed
    # LATERAL ``LIMIT :arm_limit`` (``memory_store.link_expansion``) cuts
    # each seed's neighbours BEFORE the record filters are applied, so a
    # seed whose fan-out was cut can return far fewer than ARM_LIMIT ids
    # after filtering — a saturated seed is undetectable from the final
    # list. Assuming capped is the safe direction: it can only turn an
    # ``exact`` into ``at_least`` / ``unknown``, never claim a completeness
    # nothing measured.
    pool_capped = link_arm == "expanded" or any(
        len(arm) >= store.ARM_LIMIT for arm in (vector_ids, fts_ids)
    )

    # Sliced only AFTER the re-fuse, so a link-only hit can displace a
    # weaker lexical one instead of being cut before it competes.
    top = fused[: payload.limit]

    # Anchor-keyed proactive recall (Phase 5). Runs only when the caller
    # asked AND the flag is on; the arm's own state is reported either
    # way, so an empty ``anchored_hits`` is never ambiguous between
    # "found nothing" and "never ran".
    anchored_arm: Literal["ran", "not_requested", "skipped_disabled"]
    anchored_ids: list[UUID] = []
    if not payload.anchored_to:
        anchored_arm = "not_requested"
    elif not settings.MEMORY_ANCHORED_RECALL_ENABLED:
        anchored_arm = "skipped_disabled"
    else:
        anchored_ids = await store.anchored_search(
            db,
            anchored_to=[(c.repo, c.path_glob) for c in payload.anchored_to],
            limit=payload.limit,
            **filter_kwargs,
        )
        anchored_arm = "ran"

    rows = await store.fetch_records(
        db, principal.tenant_id, [h.id for h in top] + anchored_ids
    )
    similarity = dict(vector_hits)

    hits: list[MemoryQueryHit] = []
    for fh in top:
        row = rows.get(fh.id)
        if row is None:  # pragma: no cover — arm results are tenant-bound
            continue
        hits.append(
            MemoryQueryHit(
                memory_id=fh.id,
                title=row["title"],
                content=row["content"],
                kind=row["kind"],
                scope=row["scope"],
                importance=row["importance"],
                created_at=row["created_at"],
                source=row["source"] or {},
                anchor_state=row["anchor_state"],
                rrf_score=fh.rrf_score,
                vector_rank=fh.vector_rank,
                fts_rank=fh.fts_rank,
                link_rank=fh.link_rank,
                # A link-only hit has no cosine score, and inventing one
                # would misreport how it was found. `None` is the answer.
                cosine_similarity=similarity.get(fh.id),
            )
        )

    anchored_hits: list[MemoryQueryHit] = []
    for anchored_id in anchored_ids:
        row = rows.get(anchored_id)
        if row is None:  # pragma: no cover — the arm is tenant-bound
            continue
        anchored_hits.append(
            MemoryQueryHit(
                memory_id=anchored_id,
                title=row["title"],
                content=row["content"],
                kind=row["kind"],
                scope=row["scope"],
                importance=row["importance"],
                created_at=row["created_at"],
                source=row["source"] or {},
                anchor_state=row["anchor_state"],
                # This arm ranks by importance x freshness, not by RRF —
                # ``anchored_ids`` is already best-first. A fabricated
                # rrf_score would read as a fusion rank it never had.
                rrf_score=0.0,
            )
        )

    await store.bump_access(
        db,
        principal.tenant_id,
        [h.memory_id for h in hits] + [h.memory_id for h in anchored_hits],
    )

    # The denominator, computed HERE rather than left to a second call
    # against /memory/stats: one round trip, and no window in which the
    # corpus moves between the count and the hits it is meant to
    # explain. Same predicate as the facets aggregate — see
    # ``store.live_row_count``.
    live_rows = await store.live_row_count(
        db, principal.tenant_id, visibility=visibility
    )

    # The meta describes ``hits`` only; ``anchored_hits`` is its own list.
    meta = bounded_read.from_ranked_pool(
        shown=len(hits),
        limit=payload.limit,
        pool_size=len(fused),
        pool_capped=pool_capped,
        enumerate_via=MEMORY_ENUMERATION_DOOR,
    )
    return MemoryQueryResponse(
        **meta.model_dump(),
        hits=hits,
        vector_arm=vector_arm,
        link_arm=link_arm,
        anchored_arm=anchored_arm,
        anchored_hits=anchored_hits,
        anchored_hit_count=len(anchored_hits),
        live_row_count=live_rows,
        # The RESOLVED values. ``kinds``/``scopes``/``scope_ref``/``as_of``
        # are the local bindings the arms actually ran on (they are what
        # went into ``filter_kwargs`` above), NOT ``payload.kinds`` /
        # ``payload.scopes`` / ``payload.as_of`` — those are the raw
        # body, and echoing them back would re-report what the caller
        # already knows while hiding every default the server applied,
        # which is the whole point of the field. The remainder are
        # pydantic-defaulted on ``payload`` itself, so the payload
        # attribute IS the resolved value there.
        query_echo=MemoryQueryEcho(
            query_text=payload.query_text,
            kinds=kinds,
            scopes=scopes,
            scope_ref=scope_ref,
            limit=payload.limit,
            link_expansion=payload.link_expansion,
            min_importance=payload.min_importance,
            since=payload.since,
            as_of=as_of,
            anchored_to_count=len(payload.anchored_to or []),
        ),
    )
