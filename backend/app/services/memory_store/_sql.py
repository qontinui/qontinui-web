"""Shared SQL fragments of the memory store.

Predicates and expressions more than one store module splices into its SQL. This
module imports none of the others, which is what keeps the package acyclic. It
holds no ``coord.*`` literal, so it has no entry in the boundary guard's
``WRITE_PATH_FOLLOWUP``.
"""

from __future__ import annotations

from app.services.memory_lifecycle import DECAY_ACCESS_CAP, DECAY_BASE_HORIZON_DAYS


# The liveness predicate of the ``uq_memory_records_tenant_content_hash_live``
# partial unique index (see the ``coord_memory_records`` migration): only
# LIVE rows participate in content-hash dedup, so tombstoning / superseding /
# ending a row's validity frees its content_hash for a fresh write. Every
# dedup lookup and every ON CONFLICT target in this package MUST use exactly
# this predicate — a broader check would resurrect the swallowed-re-write
# data-loss bug this index exists to prevent.
#
# This is DEDUP-liveness and it is NOT what retrieval returns: ``valid_until
# IS NULL`` excludes a row whose validity is dated into the FUTURE, which
# ``/memory/query`` and ``GET /records`` both still return. Anything
# describing "what a query could find" must use
# :data:`_RETRIEVAL_LIVE_PREDICATE` instead.
#
# The supersede guard (`_supersede_target_is_safe`) deliberately keeps THIS
# one rather than the retrieval predicate: it asks "may this row be the target
# of a supersession", and a row whose validity is dated into the future is
# still on its way OUT. Superseding onto it would bury the lineage the moment
# that date passes.
#
# ⚠️ Must remain a FLAT ``AND``-chain of bare column atoms:
# `_live_predicate_for` splits it on " AND " to qualify each atom with a table
# alias. A parenthesised ``OR`` — e.g. "(valid_until IS NULL OR valid_until >
# now())" — would render as "tgt.(valid_until IS NULL ...". It fails at parse
# time rather than silently, but the coupling is easy to miss from here.
# :data:`_RETRIEVAL_LIVE_PREDICATE` HAS that shape, which is the concrete
# reason the two are not interchangeable here.
#
# ``prefix`` is a table alias with its trailing dot (``"live."``), empty for
# the unprefixed form an ``ON CONFLICT ... WHERE`` arbiter clause needs — and
# empty is what :data:`_LIVE_DEDUP_PREDICATE` below is built from, so the
# flat-``AND``-chain contract `_live_predicate_for` depends on is unchanged.
# The prefixed form exists for :func:`~app.services.memory_store.lifecycle.anchor_gone_sweep`'s live-twin probe,
# which correlates two references to this same table and therefore cannot rely
# on unqualified names resolving to the one it means.
def _live_dedup_predicate(prefix: str = "") -> str:
    return (
        f"{prefix}is_tombstone = false "
        f"AND {prefix}superseded_by IS NULL "
        f"AND {prefix}valid_until IS NULL"
    )


_LIVE_DEDUP_PREDICATE = _live_dedup_predicate()


def _live_predicate_for(alias: str) -> str:
    """:data:`_LIVE_DEDUP_PREDICATE` with every column qualified by ``alias``.

    Derived from the one constant rather than re-typed, so a change to the
    liveness definition cannot drift between the dedup lookups and the
    supersede guard below.
    """
    return " AND ".join(
        f"{alias}.{atom.strip()}" for atom in _LIVE_DEDUP_PREDICATE.split(" AND ")
    )


# The KIND-AWARE liveness predicate of the ``uq_memory_jobs_live_input``
# partial unique index (see the ``memory_jobs_02_kind_aware_dedupe``
# migration). An in-flight (pending/claimed) job of either kind dedupes, and
# a DONE synthesis job keeps deduping (a completed cluster must never be
# redone) — but a DONE embedding job does NOT, so a done-but-unapplied
# embedding can re-queue (``fetch_reindex_batch`` gates the re-embed). The
# ``enqueue_jobs`` ON CONFLICT ... WHERE clause MUST match this index
# predicate exactly, so both read from this one constant. (The migration
# carries its own textual copy — a migration cannot import runtime code — but
# it is token-for-token identical modulo whitespace, which is all Postgres's
# partial-index arbiter compares. The test-setup DDL interpolates THIS very
# constant, so it can never drift.)
_LIVE_JOB_INPUT_DEDUP_PREDICATE = (
    "status IN ('pending', 'claimed') OR (status = 'done' AND kind = 'synthesis')"
)


# The instant validity is evaluated at.
#
# ``valid_from`` and ``valid_until`` are stamped EXCLUSIVELY by the
# database, never by a caller: ``valid_from`` takes the column DEFAULT
# ``now()``, and the two writers that end validity
# (:func:`~app.services.memory_store.records.mark_superseded`, :func:`~app.services.memory_store.records.tombstone_record`) both
# ``SET valid_until = now(), updated_at = now()`` in one statement. No
# request schema exposes either column. So every boundary a row carries
# was produced by the SAME transaction that stamped that row's
# ``created_at`` / ``updated_at``.
#
# Comparing those boundaries to a clock read LATER, on a different
# connection or a different host, is what made retrieval flaky:
#
# * Cross-HOST. Binding an app-side ``datetime.now(UTC)`` made this a
#   comparison between two machines' clocks. In production the API is
#   ECS and the database is RDS — two hosts, two NTP disciplines — so a
#   database clock a few hundred milliseconds ahead of the API host
#   makes a JUST-WRITTEN row fail ``valid_from <= :as_of`` and vanish,
#   and symmetrically leaves a JUST-DELETED row satisfying
#   ``valid_until > :as_of``. A read-your-own-write break either way.
#
# * Non-MONOTONIC. Even one clock is not enough: a wall clock can step
#   BACKWARD when time sync corrects it, so a later ``now()`` on the
#   same server can read EARLIER than the ``now()`` that stamped the
#   row. Measured on the containerised dev Postgres, ``valid_from``
#   landed up to 605 ms in the future of a subsequent ``now()``, hiding
#   freshly written records for the length of the correction.
#
# ``GREATEST(now(), r.updated_at, r.created_at)`` removes both. It is
# never less than any boundary the row itself carries — those were
# stamped by the same transaction as ``created_at``/``updated_at`` — so
# a live row is ALWAYS visible and a validity-ended row is IMMEDIATELY
# invisible, deterministically, whatever the wall clock is doing. It
# still tracks real time for a boundary genuinely dated into the future
# (no writer produces one today, but the columns permit it), because
# ``now()`` dominates the row's own timestamps in that case.
#
# COALESCE preserves the caller-chosen time-travel ``as_of``: an instant
# the CALLER names is legitimately theirs to supply, and asking "what
# did the corpus look like at X" is a wall-clock question by definition.
_EFFECTIVE_NOW_ROW_SQL = "GREATEST(now(), r.updated_at, r.created_at)"

_EFFECTIVE_NOW_SQL = f"COALESCE(CAST(:as_of AS timestamptz), {_EFFECTIVE_NOW_ROW_SQL})"

# RETRIEVAL-liveness: the rows ``/memory/query`` and ``GET /memory/records``
# can actually return, as opposed to the DEDUP-liveness of
# :data:`_LIVE_DEDUP_PREDICATE`. The difference is ``valid_until``: dedup
# demands it be NULL, retrieval admits any boundary still in the future.
# That gap is load-bearing — :func:`~app.services.memory_store.lifecycle.expire_closed_session_records` stamps
# ``valid_until = closed_at + interval '7 days'`` on session-scoped rows, so
# for up to a week those rows are retrievable while dedup counts them dead.
#
# Requires the table to be aliased ``r`` (it embeds
# :data:`_EFFECTIVE_NOW_ROW_SQL`), and it takes no ``:as_of`` bind: this is
# the predicate for aggregates over the corpus AS IT IS, not at a
# caller-named instant.
#
# NOT reproduced here: ``_validity_filters``'s scope rule
# (``scope NOT IN ('agent','session') OR scope_ref = :scope_ref``), which is
# caller-dependent and has no tenant-wide answer. Any aggregate built on
# this constant is therefore retrieval-live MODULO scope_ref narrowing, and
# must say so where it is published.
_RETRIEVAL_LIVE_PREDICATE = (
    "r.is_tombstone = false"
    " AND r.superseded_by IS NULL"
    f" AND r.valid_from <= {_EFFECTIVE_NOW_ROW_SQL}"
    f" AND (r.valid_until IS NULL OR r.valid_until > {_EFFECTIVE_NOW_ROW_SQL})"
)


# The SQL retention-score expression. MUST stay in lockstep with
# ``memory_lifecycle.retention_score`` — the DB test asserts agreement.
# Age is measured against COALESCE(last_accessed_at, created_at) in days.
#
# ``now_expr`` exists so the SAME expression can serve two different
# clocks without being written twice. The sweeps bind an explicit
# ``:now`` (one instant for the whole pass, and the instant the test
# asserts Python agreement at); the Phase 5 anchored-recall ranking uses
# the database's ``now()`` directly, because it is a RANKING and has no
# business introducing an app-host clock read (or a second meaning for
# ``:now``) into a request path that deliberately has none — see
# :data:`_EFFECTIVE_NOW_SQL`. ``importance * exp(-age/horizon)`` IS
# "importance x freshness", so the anchored arm ranks on the store's one
# freshness curve rather than inventing a second one.
def _retention_score_sql(now_expr: str = "CAST(:now AS timestamptz)") -> str:
    return f"""
    importance * exp(
        -(EXTRACT(EPOCH FROM ({now_expr}
                              - COALESCE(last_accessed_at, created_at)))
          / 86400.0)
        / ({DECAY_BASE_HORIZON_DAYS}
           * (0.5 + LEAST(access_count, {DECAY_ACCESS_CAP})
                    / CAST({DECAY_ACCESS_CAP} AS double precision)))
    )
"""


_RETENTION_SCORE_SQL = _retention_score_sql()


def _not_lifecycle_held(prefix: str = "") -> str:
    """SQL predicate: this row is NOT held out of the automatic lifecycle path.

    ``source.lifecycle_hold = true`` takes one record out of every
    AUTOMATIC lifecycle sweep while a human adjudicates it. That is more
    than supersession — every scheduled writer that can end, hide or
    delete a record must honour it, or the hold protects nothing:

    * consolidation — :func:`~app.services.memory_store.lifecycle.find_near_duplicate_pairs` (1 supersede per
      pair), :func:`~app.services.memory_store.lifecycle.fetch_cluster_candidates` (N-1 per cluster) and
      :func:`~app.services.memory_store.lifecycle.supersede_many` (the in-flight-job apply gate),
    * decay — :func:`~app.services.memory_store.lifecycle.decay_invalidate` and :func:`~app.services.memory_store.lifecycle.decay_prune`,
    * session expiry — :func:`~app.services.memory_store.lifecycle.expire_closed_session_records`,
    * the MEMORY.md bridge — :func:`~app.services.memory_store.bridge.list_bridged_records`.

    Honouring only some leaves the record reachable by the rest.

    The comparison is on TEXT (``->>``), deliberately never a
    ``::boolean`` cast. A cast raises on a malformed value
    (``"lifecycle_hold": "yes"``) and that error aborts the ENTIRE sweep
    for EVERY tenant — the same failure class :data:`~app.services.memory_store.lifecycle._UUID_TEXT_RE`
    exists to keep away from ``scope_ref::uuid``. Text comparison cannot
    throw. It fails OPEN (a malformed value leaves that record eligible),
    which is the correct trade: a mis-set flag on one record is
    recoverable, a sweep that aborts fleet-wide is not.

    ``lower(...)`` keeps that no-cast/never-throws property while still
    catching a hand-typed ``"True"``/``"TRUE"``, and a case mismatch would
    silently leave the record fully collectable while reading as
    protected. :func:`~app.services.memory_store.lifecycle.set_lifecycle_hold` is now the supported writer and
    emits a real JSON boolean, so nothing this predicate reads from the
    API path can be mis-cased or malformed — but holds applied by raw SQL
    before it existed are still out there, and raw SQL remains available,
    so the case-folding and the fail-open text comparison both stay. This
    predicate defends against the value it CANNOT constrain, not against
    the one writer that is well-behaved.

    ``IS DISTINCT FROM`` (not ``!=``) because ``->>`` yields NULL for an
    absent key, and NULL ``!= 'true'`` is NULL, not TRUE — every unflagged
    row would drop out of the result set. It also gives the explicit
    ``"lifecycle_hold": false`` its meaning: NOT held. That value records
    "this record was adjudicated and released", a state a presence-only
    check (``jsonb_exists``, the idiom used for ``source.decayed_at``)
    could not express.

    ``prefix`` is a table alias with its trailing dot (``"a."``) for the
    self-join, empty for a single-table query.
    """
    return f"lower({prefix}source->>'lifecycle_hold') IS DISTINCT FROM 'true'"
