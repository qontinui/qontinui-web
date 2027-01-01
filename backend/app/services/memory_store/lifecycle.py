"""Lifecycle sweeps over ``coord.memory_records``."""

from __future__ import annotations

from datetime import datetime
from typing import Any, cast
from uuid import UUID

import structlog
from sqlalchemy import CursorResult, bindparam, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.memory_lifecycle import DupCandidate, MergeDecision
from app.services.memory_store._sql import (
    _RETENTION_SCORE_SQL,
    _live_dedup_predicate,
    _live_predicate_for,
    _not_lifecycle_held,
)
from app.services.memory_store.records import (
    UNRESTRICTED,
    ScopeVisibility,
    _expanding_scope_binds,
    _scope_exclusion,
    _supersede_target_is_safe,
)

logger = structlog.get_logger(__name__)

# ===========================================================================
# Phase 4 — lifecycle sweeps (decay / consolidation / reindex)
# ===========================================================================


def parse_pgvector(literal: str) -> list[float]:
    """Parse pgvector's text literal (``[v1,v2,...]``) back to floats."""
    inner = literal.strip().strip("[]")
    if not inner:
        return []
    return [float(part) for part in inner.split(",")]


async def compute_retention_scores(
    session: AsyncSession, tenant_id: UUID, *, now: datetime
) -> dict[UUID, float]:
    """SQL-side retention scores for a tenant's non-tombstone rows.

    Exists so tests can assert the SQL formula agrees with the pure
    Python :func:`~app.services.memory_lifecycle.retention_score` on the same rows.
    """
    rows = await session.execute(
        text(
            f"""
            SELECT memory_id, {_RETENTION_SCORE_SQL} AS score
            FROM coord.memory_records
            WHERE tenant_id = :tenant_id AND is_tombstone = false
            """
        ),
        {"tenant_id": tenant_id, "now": now},
    )
    return {UUID(str(r.memory_id)): float(r.score) for r in rows}


def _anchor_restorable(prefix: str = "") -> str:
    """SQL predicate: this row is one :func:`anchor_gone_sweep` may un-hide.

    A row THIS sweep hid (``source.anchor_gone_at`` — never a user-set
    ``valid_until``, which carries no marker) whose watcher verdict is no
    longer ``gone``, and which no other mechanism has since terminated.

    Prefixable for the same reason :func:`_live_dedup_predicate` is: the
    restore correlates this table against ITSELF to break a tie between
    two mutually-restorable rows, so both sides need the identical
    predicate under different aliases. Writing it twice by hand is
    exactly how the tie-break and the set it is meant to arbitrate would
    drift apart.

    ``prefix`` is a table alias with its trailing dot (``"r."``).
    """
    return f"""
        {prefix}anchor_state <> 'gone'
        AND {prefix}anchors <> '[]'::jsonb
        AND jsonb_exists({prefix}source, 'anchor_gone_at')
        AND {prefix}valid_until IS NOT NULL
        AND {prefix}is_tombstone = false
        AND {prefix}superseded_by IS NULL
        AND {_not_lifecycle_held(prefix)}
    """


async def decay_invalidate(
    session: AsyncSession, *, now: datetime, threshold: float
) -> int:
    """Set-based decay sweep: end validity of rows scoring below threshold.

    Rows become retrieval-invisible (``valid_until = :now``) — NOT
    deleted. Each is stamped ``source.decayed_at`` so the later physical
    prune can distinguish decay-invalidated rows from rows whose
    ``valid_until`` was set by an explicit temporal validity. Returns
    the number of rows invalidated.

    Rows held by :func:`_not_lifecycle_held` are skipped. Decay is fully
    automatic (daily ``memory_decay``), so it is exactly the class of
    writer the hold exists to hold OFF: a held record left to decay goes
    retrieval-invisible while a human is still adjudicating it, and the
    ``source.decayed_at`` stamp it earns here is what later makes it
    eligible for the PHYSICAL delete in :func:`decay_prune`.

    **ANCHORED rows are exempt** (``anchors = '[]'::jsonb``; plan
    ``2026-07-29-memory-anchored-derived-records`` §3.2). A record that
    names its ground truth is not a timeless narrative assertion whose
    confidence erodes with age — it is true exactly as long as the
    artifact holds, so age is evidence neither way and its visibility is
    governed by ``anchor_state`` via :func:`anchor_gone_sweep` instead.
    Keying the exemption on the anchor ARRAY (rather than on a separate
    provenance enum) is what makes "decay-exempt but uninvalidatable"
    unrepresentable: exempt and anchored are the same bit.

    The ``::jsonb`` cast is load-bearing, not decorative — ``jsonb =
    unknown`` has no resolvable operator, and it is the same spelling the
    migration's partial index predicate uses, so the planner can match it.
    """
    result = await session.execute(
        text(
            f"""
            UPDATE coord.memory_records
            SET valid_until = :now,
                updated_at = :now,
                source = source
                    || jsonb_build_object('decayed_at',
                                          CAST(:now_iso AS text))
            WHERE is_tombstone = false
              AND (valid_until IS NULL OR valid_until > CAST(:now AS timestamptz))
              AND anchors = '[]'::jsonb
              AND {_not_lifecycle_held()}
              AND {_RETENTION_SCORE_SQL} < :threshold
            """
        ),
        {"now": now, "now_iso": now.isoformat(), "threshold": threshold},
    )
    return int(cast("CursorResult[Any]", result).rowcount or 0)


async def anchor_gone_sweep(
    session: AsyncSession, *, now: datetime
) -> tuple[int, int, int]:
    """The ``gone``/un-``gone`` half of the daily pass (plan §3.2 + Phase 3).

    Two set-based UPDATEs over disjoint row sets plus one observability
    count, returning ``(hidden, restored, restore_blocked)``:

    1. **Hide.** ``anchor_state = 'gone'`` — every anchor the record has
       resolved to "no longer exists" (the roll-up is unanimity-gated, so
       a single dead anchor among live ones is ``moved``, never this) —
       gets ``valid_until = :now``, which is the existing retrieval
       -invisibility mechanism and needs no new machinery.
    2. **Restore.** A row this sweep hid whose ``anchor_state`` is no
       longer ``gone`` gets ``valid_until`` back to NULL.

    Two constraints make this safe, and both are load-bearing:

    * **It must NOT stamp ``source.decayed_at``.** :func:`decay_prune`
      physically DELETEs any row whose ``valid_until`` is older than the
      90-day grace AND which carries a terminal marker — tombstone,
      ``superseded_by``, or ``jsonb_exists(source, 'decayed_at')``.
      Reusing ``decayed_at`` would let a single watcher misfire
      permanently destroy a true memory 90 days later. This sweep stamps
      a DISTINCT ``source.anchor_gone_at``, which no prune predicate
      reads — so a ``gone`` record is hidden but always recoverable.
      Hiding is reversible; deletion is not.
    * **``anchor_gone_at`` is also the provenance token that makes
      un-invalidation safe.** A file is restored, a revert lands, a
      resolver bug is fixed — without step 2 a single false ``gone`` is
      permanent, which is exactly what the watcher's failure discipline
      was written to avoid. Step 2 therefore keys on the marker, NEVER on
      ``valid_until`` alone: a user-set ``valid_until`` carries no marker
      and is never touched.

    Both halves honour :func:`_not_lifecycle_held`, symmetrically. The
    hide half must (it is an automatic writer that hides a live record —
    the hold's whole purpose); the restore half does for the same reason
    read the other way — while a human is mid-adjudication the automatic
    path leaves the row exactly as they found it. A held row is not
    stranded by this: ``anchor_gone_at`` is not a prune marker, and
    releasing the hold lets the next daily pass restore it.

    Both halves are idempotent: after the hide, ``valid_until`` is no
    longer in the future so the row drops out; after the restore, the
    marker is gone so the row drops out.

    **The restore is the only writer in this module that sets
    ``valid_until`` back to NULL, which makes it the only one that can
    push a row back INTO the partial unique index**
    ``uq_memory_records_tenant_content_hash_live`` (partial on
    ``is_tombstone = false AND superseded_by IS NULL AND valid_until IS
    NULL``). Ending validity is what FREES a content hash for a fresh
    write; un-ending it can therefore collide with whatever took the hash
    in the meantime. Three guards follow from that, and none is
    optional — the first two each close a DIFFERENT way the collision
    arises, and the third keeps the restore from resurrecting a row some
    other mechanism deliberately terminated:

    * **The live-twin guard.** Row R is hidden as ``gone``; any writer
      re-writes the same content, sees no live row for that hash, and
      inserts R2; the anchor comes back and the restore tries to make R
      live again -> ``duplicate key value violates unique constraint``.
      Because the whole daily pass runs in ONE transaction
      (``scheduler._run_committed``), that exception rolls back
      :func:`decay_invalidate` and skips :func:`decay_prune` and
      :func:`expire_closed_session_records` — and it re-raises at 03:10
      every night thereafter. One restorable anchor would permanently
      disable the entire memory lifecycle. So a row with a live twin is
      SKIPPED, and — deliberately — **keeps its ``anchor_gone_at``
      marker** so a later night retries once the twin is gone. Dropping
      the marker would make R permanently unrestorable; tombstoning R
      would destroy a row on the strength of a watcher verdict. Nothing
      is lost by waiting: R2 carries byte-identical content and is live.
      The skip is counted and returned so it is observable rather than
      silent.
    * **The mutual-restore tie-break.** The live-twin probe alone is not
      enough, because two rows sharing a hash can BOTH be restorable in
      the same pass, and then neither has a live twin — being non-live is
      what makes them restorable. One statement would push both into the
      index and raise the same fatal violation. The restore is therefore
      capped at one row per ``(tenant_id, content_hash)``, lowest
      ``memory_id`` winning, with the deferred rows folded into the
      blocked count. See ``earlier_restorable_peer`` below for the full
      reachability argument; the short version is that it needs no race,
      only a re-post of identical content while the anchor is gone.
    * **The liveness guards.** The restore carries ``is_tombstone =
      false`` and ``superseded_by IS NULL`` — the hide half's guard plus
      the one it did not need. A hidden row is still supersedable
      (:func:`~app.services.memory_store.records.get_record` has no liveness gate), and
      :func:`~app.services.memory_store.records._validity_filters` enforces supersession PURELY through
      ``valid_until``, never through ``superseded_by``. So NULLing
      ``valid_until`` on a superseded row would return it to retrieval to
      compete with its own successor, and leave it permanently
      unprunable. §7.5b is about un-hiding a WATCHER verdict; it is never
      about resurrecting a row a human or the consolidation path
      terminated.

    ``anchors <> '[]'::jsonb`` on both halves is what lets the planner
    use the partial index ``idx_memory_records_tenant_anchor_state``; it
    is also simply true of every row either half can legitimately touch.
    """
    # One text for the restorable set and one each for the two ways a
    # restore must stand down, all shared by the UPDATE and the
    # blocked-count query so they can never drift into disagreeing about
    # what was skipped.
    restorable = _anchor_restorable("r.")
    live_twin = f"""
        EXISTS (
            SELECT 1
            FROM coord.memory_records live
            WHERE live.tenant_id = r.tenant_id
              AND live.content_hash = r.content_hash
              AND live.memory_id <> r.memory_id
              AND {_live_dedup_predicate("live.")}
        )
    """
    # The MUTUAL-restore collision the live-twin probe cannot see. Two
    # rows can share a content hash and both be restorable at once, and
    # then neither has a LIVE twin — being non-live is exactly what makes
    # them restorable — so the probe above passes for both and one
    # statement pushes both into the partial unique index.
    #
    # It is reachable by ordinary operations, not by a race: row A
    # anchored to X is hidden when X goes gone, which frees hash H;
    # ``existing_hashes`` and the ON CONFLICT arbiter both key on
    # :data:`~app.services.memory_store._sql._LIVE_DEDUP_PREDICATE`, so a writer re-posting identical
    # content sees nothing live and inserts B with the same H — and,
    # identical content implying identical ground truth, the same anchor;
    # X is still gone so B is hidden too; X comes back and A and B roll
    # up to ``fresh`` in lockstep.
    #
    # So the restore is made AT MOST ONE ROW PER (tenant_id,
    # content_hash) by a deterministic tie-break: lowest ``memory_id``
    # wins. UUIDs carry a total order, so the winner is stable across
    # runs and does not depend on scan order. The deferred rows keep
    # their ``anchor_gone_at`` marker and are folded into the blocked
    # count, so the warning fires for them; from the next pass on they
    # are blocked by the ordinary live-twin probe instead, because the
    # winner is live by then. Nothing is lost either way — every row in
    # the group carries byte-identical content.
    earlier_restorable_peer = f"""
        EXISTS (
            SELECT 1
            FROM coord.memory_records o
            WHERE o.tenant_id = r.tenant_id
              AND o.content_hash = r.content_hash
              AND o.memory_id < r.memory_id
              AND {_anchor_restorable("o.")}
        )
    """
    hidden = await session.execute(
        text(
            f"""
            UPDATE coord.memory_records
            SET valid_until = :now,
                updated_at = :now,
                source = source
                    || jsonb_build_object('anchor_gone_at',
                                          CAST(:now_iso AS text))
            WHERE anchor_state = 'gone'
              AND anchors <> '[]'::jsonb
              AND is_tombstone = false
              AND (valid_until IS NULL OR valid_until > CAST(:now AS timestamptz))
              AND {_not_lifecycle_held()}
            """
        ),
        {"now": now, "now_iso": now.isoformat()},
    )
    restored = await session.execute(
        text(
            f"""
            UPDATE coord.memory_records AS r
            SET valid_until = NULL,
                updated_at = :now,
                source = r.source - 'anchor_gone_at'
            WHERE {restorable}
              AND NOT {live_twin}
              AND NOT {earlier_restorable_peer}
            """
        ),
        {"now": now},
    )
    blocked = (
        await session.execute(
            text(
                f"""
                SELECT count(*)
                FROM coord.memory_records AS r
                WHERE {restorable}
                  AND ({live_twin} OR {earlier_restorable_peer})
                """
            )
        )
    ).scalar_one()
    return (
        int(cast("CursorResult[Any]", hidden).rowcount or 0),
        int(cast("CursorResult[Any]", restored).rowcount or 0),
        int(blocked),
    )


async def decay_prune(session: AsyncSession, *, now: datetime, grace_days: int) -> int:
    """Physically delete rows invisible for longer than the grace period.

    Eligible rows: ``valid_until`` older than ``grace_days`` AND at
    least one terminal marker — tombstoned, superseded, or
    decay-invalidated (``source.decayed_at``). Rows with an explicit
    (user-set) ``valid_until`` and no terminal marker are never pruned.

    Inbound ``superseded_by`` references from surviving rows are NULLed
    in the same statement so the self-FK never blocks the delete.

    One CTE-based statement: victims are derived in SQL, never
    materialized into bind lists (a large sweep would otherwise expand
    thousands of ``IN (...)`` binds three times over).

    Rows held by :func:`_not_lifecycle_held` are never victims, and this
    is the most important of the hold's gates. Every other sweep only
    makes a record invisible; this one DELETES it, and permanent loss of
    the evidence a human is mid-adjudication over is the worst outcome
    the lifecycle can produce — a hold that still permits it protects
    nothing.

    It also matters INDEPENDENTLY of :func:`decay_invalidate`'s gate. The
    ``superseded_by IS NOT NULL`` arm makes any already-superseded row a
    victim once the grace window passes, including rows superseded BEFORE
    the hold was applied — which is the common case, since being wrongly
    auto-superseded is usually what prompts the hold. Without this
    predicate a hold would preserve that evidence only until the grace
    expired; with it, indefinitely.
    """
    prune_predicate = f"""
        valid_until IS NOT NULL
        AND valid_until < CAST(:now AS timestamptz)
                          - make_interval(days => :grace_days)
        AND (is_tombstone = true
             OR superseded_by IS NOT NULL
             OR jsonb_exists(source, 'decayed_at'))
        AND {_not_lifecycle_held()}
    """
    # The UPDATE and DELETE target disjoint row sets (cleared explicitly
    # excludes victims), and the self-FK's deferred check runs after the
    # whole statement — by which point every surviving inbound reference
    # has been NULLed.
    result = await session.execute(
        text(
            f"""
            WITH victims AS (
                SELECT memory_id FROM coord.memory_records
                WHERE {prune_predicate}
            ),
            cleared AS (
                UPDATE coord.memory_records
                SET superseded_by = NULL, updated_at = :now
                WHERE superseded_by IN (SELECT memory_id FROM victims)
                  AND memory_id NOT IN (SELECT memory_id FROM victims)
            )
            DELETE FROM coord.memory_records
            WHERE memory_id IN (SELECT memory_id FROM victims)
            """
        ),
        {"now": now, "grace_days": grace_days},
    )
    return int(cast("CursorResult[Any]", result).rowcount or 0)


async def list_tenants_with_live_records(
    session: AsyncSession, *, now: datetime
) -> list[UUID]:
    """Tenants holding at least one live (visible) memory record."""
    rows = await session.execute(
        text(
            """
            SELECT DISTINCT tenant_id
            FROM coord.memory_records
            WHERE is_tombstone = false
              AND (valid_until IS NULL OR valid_until > CAST(:now AS timestamptz))
            ORDER BY tenant_id
            """
        ),
        {"now": now},
    )
    return [UUID(str(r.tenant_id)) for r in rows]


# A canonical UUID text shape — used to guard ``scope_ref::uuid`` casts so a
# malformed (non-UUID) scope_ref never reaches the cast and aborts the sweep.
_UUID_TEXT_RE = (
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}"
    r"-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)


async def expire_closed_session_records(session: AsyncSession, *, now: datetime) -> int:
    """Expire ``scope='session'`` rows 7 days after their session closed.

    Two set-based UPDATEs, both idempotent (a second run is a no-op) and
    both defended against a malformed ``scope_ref``:

    1. **Closed-session rows.** Live (``is_tombstone=false`` &&
       ``superseded_by IS NULL``) ``scope='session'`` rows whose
       ``scope_ref`` names a ``coord.sessions`` row in ``state='closed'``
       get ``valid_until = closed_at + 7 days`` — but only when that
       tightens (or first sets) their validity, so re-running changes
       nothing.
    2. **Orphan rows.** Live ``scope='session'`` rows older than 24h
       whose ``scope_ref`` matches NO ``coord.sessions`` row (including
       non-UUID scope_refs) get ``valid_until = created_at + 7 days``.
       A session id that never existed must not grant a row immortality.

    The ``scope_ref::uuid`` cast is only ever reached for rows whose
    ``scope_ref`` matches :data:`_UUID_TEXT_RE`: pass 1 filters + casts
    inside a MATERIALIZED CTE (the regex WHERE runs before the projected
    cast, and MATERIALIZED forbids the planner from inlining/reordering);
    pass 2 wraps the cast in a ``CASE`` so a non-matching scope_ref
    yields NULL (no session match) instead of a cast error.

    Both passes skip rows held by :func:`_not_lifecycle_held`. This sweep
    is automatic (bundled into the daily ``decay_once``) and ends a live
    row's validity, so a held session-scoped record would go
    retrieval-invisible mid-adjudication — and, once invisible, becomes
    prune-eligible by way of any other terminal marker it carries.

    Returns the total number of rows expired across both passes.
    """
    closed = await session.execute(
        text(
            f"""
            WITH candidates AS MATERIALIZED (
                SELECT r.memory_id,
                       r.valid_until,
                       r.scope_ref::uuid AS session_uuid
                FROM coord.memory_records r
                WHERE r.scope = 'session'
                  AND r.is_tombstone = false
                  AND r.superseded_by IS NULL
                  AND {_not_lifecycle_held("r.")}
                  AND r.scope_ref ~ '{_UUID_TEXT_RE}'
            )
            UPDATE coord.memory_records r
            SET valid_until = s.closed_at + interval '7 days',
                updated_at = CAST(:now AS timestamptz)
            FROM candidates c
            JOIN coord.sessions s ON s.id = c.session_uuid
            WHERE r.memory_id = c.memory_id
              AND s.state = 'closed'
              AND s.closed_at IS NOT NULL
              AND (
                    c.valid_until IS NULL
                    OR c.valid_until > s.closed_at + interval '7 days'
                  )
            """
        ),
        {"now": now},
    )
    closed_count = int(cast("CursorResult[Any]", closed).rowcount or 0)

    orphans = await session.execute(
        text(
            f"""
            UPDATE coord.memory_records r
            SET valid_until = r.created_at + interval '7 days',
                updated_at = CAST(:now AS timestamptz)
            WHERE r.scope = 'session'
              AND r.is_tombstone = false
              AND r.superseded_by IS NULL
              AND {_not_lifecycle_held("r.")}
              AND r.created_at < CAST(:now AS timestamptz) - interval '24 hours'
              AND (
                    r.valid_until IS NULL
                    OR r.valid_until > r.created_at + interval '7 days'
                  )
              AND NOT EXISTS (
                    SELECT 1
                    FROM coord.sessions s
                    WHERE s.id = CASE
                        WHEN r.scope_ref ~ '{_UUID_TEXT_RE}'
                        THEN r.scope_ref::uuid
                        ELSE NULL
                    END
                  )
            """
        ),
        {"now": now},
    )
    orphan_count = int(cast("CursorResult[Any]", orphans).rowcount or 0)

    total = closed_count + orphan_count
    if total:
        logger.info(
            "memory_session_expiry_completed",
            closed_expired=closed_count,
            orphans_expired=orphan_count,
        )
    return total


async def set_lifecycle_hold(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    memory_id: UUID,
    held: bool,
    now: datetime,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> bool:
    """Apply (``held=True``) or release (``held=False``) one record's hold.

    ``visibility`` (the endpoint's ``scope_visibility`` answer) makes a
    row it hides match NOTHING, inside the same ``UPDATE`` — so it is
    neither written nor distinguishable from an unknown id (both return
    False → 404).

    The WRITER for the flag :func:`_not_lifecycle_held` reads. Until this
    existed the seven gates listed there were reachable only by raw SQL
    against the live database, which is why that predicate case-folds:
    hand-typed was the only way a hold could be set.

    Three properties this writer establishes that raw SQL could not:

    * **The value is a real JSON boolean**, built by
      ``jsonb_build_object`` from a bound ``bool`` — never a string. So
      ``source->>'lifecycle_hold'`` is exactly ``'true'`` or ``'false'``
      here, and the malformed (``"yes"``) and mixed-case (``"True"``)
      values that forced the predicate's ``lower()`` and its fail-open
      text comparison cannot ORIGINATE from this path. Those defences
      stay: they still cover the holds already applied by hand, and
      fail-open on a value this function cannot produce is strictly
      better than a cast that aborts a fleet-wide sweep.
    * **Release writes an explicit ``false``, never a key deletion.**
      ``false`` means "adjudicated and released" — a state
      :func:`_not_lifecycle_held` deliberately distinguishes from an
      absent key, and the marker that makes "still held" a countable
      measure of what is left to adjudicate (see
      :func:`count_lifecycle_held`).
    * **Shallow-merges into ``source``**, so the ``origin`` / ``import``
      / ``decayed_at`` keys other paths key on survive untouched.

    Deliberately carries NO liveness filter, and that is a load-bearing
    choice rather than an omission. The hold's most important gate is
    :func:`decay_prune`, whose ``superseded_by IS NOT NULL`` arm makes
    an ALREADY-superseded row a victim once the grace window passes — and
    a record that was wrongly auto-superseded is the common reason to
    apply a hold in the first place. A liveness filter here would refuse
    the hold on exactly the rows that most need it, leaving their
    evidence to be physically deleted at the grace boundary. Tombstoned
    and superseded records are therefore holdable, matching
    :func:`~app.services.memory_store.records.get_record`, which the API's 404 check uses and which is
    likewise validity-blind.

    Returns True when a row in ``tenant_id`` matched (False maps to 404;
    a cross-tenant ``memory_id`` is never disclosed as existing).
    """
    scope_clause, scope_params = _scope_exclusion(visibility, alias="memory_records")
    updated = (
        await session.execute(
            text(
                f"""
                UPDATE coord.memory_records
                SET source = COALESCE(source, '{{}}'::jsonb)
                             || jsonb_build_object('lifecycle_hold',
                                                   CAST(:held AS boolean)),
                    updated_at = :now
                WHERE tenant_id = :tenant_id
                  AND memory_id = :memory_id{scope_clause}
                RETURNING memory_id
                """
            ).bindparams(*_expanding_scope_binds(scope_params)),
            {
                "tenant_id": tenant_id,
                "memory_id": memory_id,
                "held": held,
                "now": now,
                **scope_params,
            },
        )
    ).scalar_one_or_none()
    return updated is not None


async def count_lifecycle_held(session: AsyncSession, tenant_id: UUID) -> int:
    """How many of ``tenant_id``'s records are held out of the lifecycle.

    Expressed as the exact negation of :func:`_not_lifecycle_held` rather
    than as its own copy of the comparison, so the count and the seven
    gates can never drift apart — including on the malformed-value
    edge, where a row the gates leave collectable is correctly NOT
    counted as held.

    Counts regardless of liveness, for the same reason
    :func:`set_lifecycle_hold` writes regardless of it: a hold on a
    superseded row is the case that matters most, and a live-only count
    would under-report the adjudication backlog by exactly the rows the
    hold is protecting from :func:`decay_prune`.
    """
    row = (
        await session.execute(
            text(
                f"""
                SELECT count(*) AS held
                FROM coord.memory_records
                WHERE tenant_id = :tenant_id
                  AND NOT ({_not_lifecycle_held()})
                """
            ),
            {"tenant_id": tenant_id},
        )
    ).one()
    return int(row.held)


async def find_near_duplicate_pairs(
    session: AsyncSession,
    tenant_id: UUID,
    *,
    now: datetime,
    min_similarity: float,
    window_days: int,
    pair_limit: int,
) -> list[tuple[DupCandidate, DupCandidate]]:
    """Near-duplicate candidate pairs via a bounded pgvector self-join.

    Same tenant, same kind, both live and embedded, cosine similarity
    above ``min_similarity`` (``<=>`` distance below ``1 - min_similarity``).

    **Same ``(scope, scope_ref)`` too.** :func:`apply_merge` supersedes the
    loser onto the survivor, so a pair across a partition boundary would
    fold a private ``session`` (or ``agent``) row into a ``tenant`` row, or
    one session's row into another session's — moving content across the
    one boundary ``scope_ref`` exists to enforce. ``IS NOT DISTINCT FROM``
    because ``tenant`` rows carry a NULL ``scope_ref``.
    The left side is bounded to rows created inside ``window_days`` and
    the pair batch is capped at ``pair_limit`` per run, tightest pairs
    first. ``a.memory_id < b.memory_id`` de-duplicates the symmetric join.

    Rows held by :func:`_not_lifecycle_held` are excluded from BOTH sides:
    a held row is under human adjudication, and ``apply_merge`` supersedes
    the loser of every pair returned here, so a held row that reached this
    result set would be collapsed by the heuristic the hold exists to
    pre-empt. Excluding one side would not be enough — the hold has to
    survive whichever side of the join the row lands on.

    **ANCHORED rows are excluded from BOTH sides too, on the same
    grounds and by the same both-sides reasoning** (plan
    ``2026-07-29-memory-anchored-derived-records`` §3.2; the predicate is
    spelled exactly as in :func:`decay_invalidate` and
    :func:`fetch_cluster_candidates` so all three read as ONE rule).
    :func:`apply_merge` supersedes the loser unconditionally, and
    ``superseded_by`` IS one of :func:`decay_prune`'s terminal markers —
    so without this a near-dup merge invalidates an anchored record as
    thoroughly as decay would have AND puts it on a path to a physical
    delete, which is precisely what the exemption exists to prevent.

    This arm is BROADER than the clustering one: 0.95 cosine over a
    90-day window across ALL kinds, where :func:`fetch_cluster_candidates`
    only ever sees ``episode`` (it read ``episode``/``observation`` until
    #932 narrowed it, which widens this gap rather than closing it). It
    also runs FIRST in
    ``consolidate_tenant``, so an anchored row reaches it before the
    clustering gate ever gets a chance.

    Gating the SELECTOR (rather than :func:`apply_merge`) is the hold's
    precedent: with anchored rows excluded from both join sides, no pair
    this returns was anchored AS OF THIS SELECT, so ``apply_merge``'s
    fold — which carries ``importance`` and ``access_count`` across but
    NOT ``anchors`` — has nothing to drop.

    **"As of this SELECT" is the whole caveat, and it is a real window,
    not a formality.** ``consolidate_tenant`` runs at READ COMMITTED, so
    an anchor committed BETWEEN this SELECT and :func:`apply_merge` is
    invisible here and the loser is still superseded — exactly the window
    that function's own docstring already documents for the sibling
    lifecycle-hold gate, and left open there for the same reasons. The
    consequence is worse for anchors than for holds: ``apply_merge`` sets
    ``superseded_by``, which IS one of :func:`decay_prune`'s terminal
    markers, so a record anchored inside that window is not merely hidden
    but on a 90-day path to physical deletion.

    Re-checking in :func:`apply_merge`'s loser UPDATE would NOT be the
    fix — it would no-op the loser while the survivor UPDATE still folded
    in that loser's ``importance`` and ``access_count``, double-counting
    them into a row whose partner never died. Closing this properly means
    making the pair application atomic with its selection, which is the
    same open question the hold has; it is deliberately not solved here.
    Do not read the paragraph above as "anchored rows cannot reach
    ``apply_merge``" — read it as "anchored rows cannot be SELECTED",
    which is a narrower claim and the only one this predicate makes.
    """
    rows = await session.execute(
        text(
            f"""
            SELECT a.memory_id  AS id_a,
                   a.importance AS importance_a,
                   a.access_count AS access_a,
                   a.created_at AS created_a,
                   b.memory_id  AS id_b,
                   b.importance AS importance_b,
                   b.access_count AS access_b,
                   b.created_at AS created_b
            FROM coord.memory_records a
            JOIN coord.memory_records b
              ON b.tenant_id = a.tenant_id
             AND b.kind = a.kind
             AND b.scope = a.scope
             AND b.scope_ref IS NOT DISTINCT FROM a.scope_ref
             AND b.memory_id > a.memory_id
            WHERE a.tenant_id = :tenant_id
              AND a.is_tombstone = false AND b.is_tombstone = false
              AND (a.valid_until IS NULL
                   OR a.valid_until > CAST(:now AS timestamptz))
              AND (b.valid_until IS NULL
                   OR b.valid_until > CAST(:now AS timestamptz))
              AND a.embedding IS NOT NULL AND b.embedding IS NOT NULL
              AND a.created_at > CAST(:now AS timestamptz)
                                 - make_interval(days => :window_days)
              AND a.anchors = '[]'::jsonb
              AND b.anchors = '[]'::jsonb
              AND {_not_lifecycle_held("a.")}
              AND {_not_lifecycle_held("b.")}
              AND (a.embedding <=> b.embedding) < :max_distance
            ORDER BY (a.embedding <=> b.embedding)
            LIMIT :pair_limit
            """
        ),
        {
            "tenant_id": tenant_id,
            "now": now,
            "window_days": window_days,
            "max_distance": 1.0 - min_similarity,
            "pair_limit": pair_limit,
        },
    )
    pairs: list[tuple[DupCandidate, DupCandidate]] = []
    for r in rows:
        pairs.append(
            (
                DupCandidate(
                    memory_id=UUID(str(r.id_a)),
                    importance=float(r.importance_a),
                    access_count=int(r.access_a),
                    created_at=r.created_a,
                ),
                DupCandidate(
                    memory_id=UUID(str(r.id_b)),
                    importance=float(r.importance_b),
                    access_count=int(r.access_b),
                    created_at=r.created_b,
                ),
            )
        )
    return pairs


async def apply_merge(
    session: AsyncSession,
    tenant_id: UUID,
    decision: MergeDecision,
    *,
    now: datetime,
) -> None:
    """Apply one near-dup merge: supersede loser, then fold into survivor.

    The supersede runs FIRST, and the fold is skipped when it is refused.
    Folding first would leave the fold standing on a refusal — and
    ``folded_access_count`` is a SUM, so a pair that keeps failing the guard
    (both rows still live, same kind, still inside the ``window_days``
    selector) re-folds every pass and the survivor's ``access_count`` compounds
    without bound. ``access_count`` feeds ``retention_score``, so that inflates
    the survivor's decay resistance off a merge that never happened.
    """
    result = await session.execute(
        text(
            f"""
            UPDATE coord.memory_records
            SET superseded_by = :survivor_id,
                valid_until = :now,
                updated_at = :now
            WHERE tenant_id = :tenant_id AND memory_id = :loser_id
              AND {_supersede_target_is_safe(target="survivor_id")}
            """
        ),
        {
            "tenant_id": tenant_id,
            "survivor_id": decision.survivor_id,
            "loser_id": decision.loser_id,
            "now": now,
        },
    )
    if int(cast("CursorResult[Any]", result).rowcount or 0) != 0:
        await session.execute(
            text(
                """
                UPDATE coord.memory_records
                SET importance = :importance,
                    access_count = :access_count,
                    updated_at = :now
                WHERE tenant_id = :tenant_id AND memory_id = :survivor_id
                """
            ),
            {
                "tenant_id": tenant_id,
                "survivor_id": decision.survivor_id,
                "importance": decision.folded_importance,
                "access_count": decision.folded_access_count,
                "now": now,
            },
        )
    if int(cast("CursorResult[Any]", result).rowcount or 0) == 0:
        logger.warning(
            "memory_supersede_refused_near_duplicate_fold",
            loser_id=str(decision.loser_id),
            survivor_id=str(decision.survivor_id),
            tenant_id=str(tenant_id),
            reason=(
                "survivor is not live, or it already points back at the loser "
                "(back-edge). The importance/access_count fold was SKIPPED too, "
                "so the merge is a complete no-op; the two rows stay separate "
                "and live."
            ),
        )


async def fetch_cluster_candidates(
    session: AsyncSession,
    tenant_id: UUID,
    *,
    now: datetime,
    limit: int,
) -> list[dict[str, Any]]:
    """Live ``episode`` rows for synthesis clustering.

    Returns oldest-first dicts with the parsed embedding (each carries
    ``memory_id, title, content, importance, created_at, embedding``).

    **Never a ``session`` row, for any claimer.** A cluster becomes a
    ``synthesis`` job whose ``input_texts`` are its members' contents, and
    the job's result is a ``scope='tenant'`` ``mental_model`` that
    supersedes them. A session episode in a cluster would therefore be
    handed to whichever runner claims the job, and condensed into a row
    every principal in the tenant can read — the private partition
    published by the consolidation sweep.

    **Never an ``agent`` row either** (plan
    ``2026-11-04-web-memory-agent-scope-accepts-any-device-scope-ref`` D3),
    for the same reason: an agent row is one device's private partition,
    and synthesis would publish it as a tenant ``mental_model``. A cluster
    mixing two devices' agent rows would also be claimable by no device
    (the claim hides a job with any target the claimer cannot see), so it
    would sit pending forever.

    ## Why ``episode`` only

    This selector used to read ``kind IN ('episode', 'observation')``, and that
    ``observation`` term cost 597 hand-authored documents.

    Consolidation is destructive by construction: `record_synthesis_result`
    supersedes every member behind the distilled ``mental_model``, and
    ``superseded_by`` is one of the three terminal markers `decay_prune` reads,
    so a consumed member is deleted 90 days later. That endpoint is correct for
    EPISODES — a hundred "ran the suite, green" events genuinely are disposable
    once you hold "the suite is stable" — and this function's own producer says
    so: `synthesis_job_input` is documented as "One episode cluster, as a
    ``synthesis`` job."

    ``observation`` is a different animal. It is the DEFAULT kind for
    general-purpose writes (`coord_memory_record`'s mapping sends `project`
    notes there), so including it pointed a summarizer at the general case
    rather than the episodic one. On 2026-07-28 the weekly sweep consumed 597
    imported topic-file documents that way — an 11,235-byte document replaced in
    retrieval by a 1,203-byte paraphrase, 1.5 ms after the paraphrase was
    written. Measured afterwards: 643 invisible ``origin='topic-file'`` rows,
    597 superseded onto a ``source.synthesis_job`` row, and ZERO clock-decayed.
    Supersession, not decay, is what consumed the corpus.

    Narrowing to the kind this path was designed for fixes that at the source
    rather than by exempting classes one at a time. The alternative considered
    and rejected was re-keying those documents onto a non-consolidatable kind:
    it repairs a closed historical population (the file sync retired in Phase
    3b) while leaving every NEW ``observation`` — which is what agents write
    today — enrolled in the same lifecycle.

    Near-duplicate merge (`find_near_duplicate_pairs`, cosine > 0.95) is a
    SEPARATE supersede path, and the KIND narrowing above deliberately does
    not extend to it: collapsing genuine duplicates is not lossy in the way
    distillation is, so it still runs across all kinds. (It does carry the
    anchor term below — that exemption is about the anchor, not the kind, and
    applies to every path that supersedes a row it did not author.)

    Rows held by :func:`_not_lifecycle_held` are excluded. This is the
    DOMINANT supersede path of the two: a cluster that survives synthesis
    has every member but the distilled replacement superseded (N-1 rows
    per cluster, via ``supersede_many`` when the runner posts its result),
    and clustering only needs cosine > ``CLUSTER_SIMILARITY`` (0.75) — far
    looser than the near-dup 0.95. Excluding a held row here is what keeps
    it out of a cluster in the first place, so no synthesis job enqueued
    AFTER the flag was set ever names it as a member. Jobs enqueued
    BEFORE it was set already do, which is why ``supersede_many`` re-checks
    the hold at apply time.

    **ANCHORED rows are excluded on exactly the same grounds as the decay
    exemption**, and the predicate is written byte-for-byte the same
    (``anchors = '[]'::jsonb``) so the two read as ONE rule applied to the
    two lifecycle mechanisms rather than as two coincidences —
    see :func:`decay_invalidate`, plan
    ``2026-07-29-memory-anchored-derived-records`` §3.2. Without it the
    plan's thesis is defeated in the most direct way available: Phase 3
    makes an anchored record immune to the clock, and then a clustering
    job supersedes it anyway. Supersession invalidates it exactly as
    thoroughly as decay would have, and is STRICTLY WORSE — unlike the
    ``anchor_gone_at`` marker, ``superseded_by`` IS one of
    :func:`decay_prune`'s terminal markers, so it ends in a physical
    delete 90 days later. A record that survives the clock and dies to a
    clustering job has not been invalidated by its ground truth.

    Keyed on ``anchors``, never on kind or origin — §3.2's "one column
    decides both the lifecycle and the invalidation source", so no record
    can sit in an inconsistent combination of the two. Do not "clean up"
    this predicate without also removing the decay one; they are the same
    rule and neither is meaningful alone.

    ## The two terms are INDEPENDENT — do not collapse them

    ``kind = 'episode'`` and ``anchors = '[]'::jsonb`` arrived from two
    different investigations and neither implies the other. Spelled out
    because they now sit on adjacent lines of one ``WHERE``, which is exactly
    the shape that invites a future reader to delete one as redundant:

    * The KIND term says ``observation`` was never the right kind for a
      distillation path that supersedes its members — it is about which
      POPULATION consolidation was designed for. It would be correct even if
      anchors had never been built.
    * The ANCHOR term says a record whose truth is owned by an external
      artifact is invalidated by that artifact and by nothing else — it is
      about the INVALIDATION SOURCE, and it is applied identically to
      ``decay_invalidate``, ``supersede_many`` and both join sides of
      ``find_near_duplicate_pairs``, none of which carry the kind term.
      It would be correct even if consolidation still read observations.

    Their conjunction has a real, INTENDED consequence: **an anchored episode
    stops consolidating.** That is not an accident of stacking two filters. An
    anchored episode is a claim about a live artifact, and the whole point of
    Phase 3 is that such a claim is retired by its anchor going ``gone``, not
    by being folded into a summary that then prunes it. Removing either term
    to "let anchored episodes cluster again" reopens a defect that cost 597
    documents (the kind term) or defeats the plan's central thesis (the anchor
    term). Remove neither without the other's investigation redone.
    """
    rows = await session.execute(
        text(
            f"""
            SELECT memory_id, title, content, importance, created_at,
                   CAST(embedding AS text) AS embedding_text
            FROM coord.memory_records
            WHERE tenant_id = :tenant_id
              AND kind = 'episode'
              AND scope NOT IN ('session', 'agent')
              AND is_tombstone = false
              AND superseded_by IS NULL
              AND (valid_until IS NULL OR valid_until > CAST(:now AS timestamptz))
              AND embedding IS NOT NULL
              AND anchors = '[]'::jsonb
              AND {_not_lifecycle_held()}
            -- Justified, not overlooked: a work-queue scan wants progress
            -- and fairness, not recency, so a UUID tiebreak is harmless.
            ORDER BY created_at ASC, memory_id ASC
            LIMIT :limit
            """
        ),
        {"tenant_id": tenant_id, "now": now, "limit": limit},
    )
    out: list[dict[str, Any]] = []
    for r in rows.mappings():
        d = dict(r)
        d["memory_id"] = UUID(str(d["memory_id"]))
        d["embedding"] = parse_pgvector(d.pop("embedding_text"))
        d["importance"] = float(d["importance"])
        out.append(d)
    return out


async def supersede_many(
    session: AsyncSession,
    tenant_id: UUID,
    member_ids: list[UUID],
    new_memory_id: UUID,
    *,
    now: datetime,
) -> None:
    """Point ``member_ids`` at their consolidated replacement (set-based).

    Rows held by :func:`_not_lifecycle_held` are skipped. This is the LAST
    gate of the automatic supersede path, and it is what makes "a held
    record is never superseded automatically" a TOTAL invariant rather
    than a best-effort one. ``fetch_cluster_candidates`` keeps a held row
    out of new clusters, but a synthesis job enqueued BEFORE the flag was
    set already names it in ``target_ids``, and this is the only place
    that job's supersession is applied. Consolidation enqueues every 10
    minutes, so there is almost always such a job in flight at the moment
    a hold is set: without this predicate the hold has a race window, and
    a hold with a race window is worse than no hold — it reads as
    protection while silently failing.

    The one objection — a ``mental_model`` whose ``consolidated_from``
    cites a still-live row — is benign. ``consolidated_from`` is
    PROVENANCE, not an exclusivity claim, and a live member alongside an
    additive synthesized row is exactly the pre-supersession state. It
    self-corrects when the hold is released and the next cluster forms.

    Deliberately ASYMMETRIC with :func:`~app.services.memory_store.records.mark_superseded`, which honours no
    hold: automatic supersession respects the flag, explicit
    caller-initiated supersession (how a held record is adjudicated)
    overrides it.

    **The anchor exemption is applied here too, for the same reason the
    hold is** — and following the hold's idiom rather than inventing a
    second one. :func:`fetch_cluster_candidates` keeps an anchored row out
    of NEW clusters, but consolidation enqueues every 10 minutes, so a job
    that named a row while it was still anchorless is almost always in
    flight at the moment Phase 6's dedup-merge backfills an anchor onto
    it. This is the only place that job's supersession is applied, so
    without the re-check the exemption has exactly the race window the
    hold's own docstring calls "worse than no hold — it reads as
    protection while silently failing".
    """
    if not member_ids:
        return
    stmt = text(
        f"""
        UPDATE coord.memory_records
        SET superseded_by = :new_memory_id,
            valid_until = :now,
            updated_at = :now
        WHERE tenant_id = :tenant_id AND memory_id IN :member_ids
          AND anchors = '[]'::jsonb
          AND {_not_lifecycle_held()}
          AND {_supersede_target_is_safe(target="new_memory_id")}
        """
    ).bindparams(bindparam("member_ids", expanding=True))
    result = await session.execute(
        stmt,
        {
            "tenant_id": tenant_id,
            "member_ids": member_ids,
            "new_memory_id": new_memory_id,
            "now": now,
        },
    )
    # A skipped member is either lifecycle-HELD or guard-REFUSED, and the two
    # mean opposite things: a held member is routine (the hold is working), a
    # refusal means the target is dead or a cycle exists. Reporting one mixed
    # count would bury the corruption signal in routine noise on every pass.
    #
    # They separate cleanly because the guard reads the TARGET only, and the
    # target is the same for every member: either it is safe and every skip is
    # a hold, or it is unsafe and every member was refused. So one probe of the
    # target attributes the whole batch — no per-row query.
    skipped = len(member_ids) - int(cast("CursorResult[Any]", result).rowcount or 0)
    if skipped > 0:
        # Spelled out rather than reusing `_supersede_target_is_safe`: that
        # fragment's back-edge arm is CORRELATED to the UPDATE's current row
        # (`memory_records.memory_id`), which has no referent in a bare SELECT.
        # The batch question is "does the target point back at ANY member".
        target_safe = bool(
            await session.scalar(
                text(
                    f"""
                    SELECT EXISTS (
                        SELECT 1 FROM coord.memory_records tgt
                         WHERE tgt.memory_id = :new_memory_id
                           AND {_live_predicate_for("tgt")}
                    )
                    AND NOT EXISTS (
                        SELECT 1 FROM coord.memory_records back
                         WHERE back.memory_id = :new_memory_id
                           AND back.superseded_by
                               = ANY(CAST(:member_ids AS uuid[]))
                    )
                    """
                ),
                {
                    "new_memory_id": new_memory_id,
                    "member_ids": [str(m) for m in member_ids],
                },
            )
        )
        if target_safe:
            logger.info(
                "memory_supersede_skipped_held_members",
                held=skipped,
                requested=len(member_ids),
                new_memory_id=str(new_memory_id),
                tenant_id=str(tenant_id),
            )
        else:
            logger.warning(
                "memory_supersede_refused_unsafe_target",
                refused=skipped,
                requested=len(member_ids),
                new_memory_id=str(new_memory_id),
                tenant_id=str(tenant_id),
                reason=(
                    "the consolidation target is not live, or it already points "
                    "back at a member (a back-edge that would form a cycle)"
                ),
            )
