"""``coord.memory_records`` CRUD, quota, facets and the retrieval arms."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any, cast
from uuid import UUID, uuid4

from sqlalchemy import CursorResult, Float, Text, bindparam, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.memory import MEMORY_KINDS, MEMORY_SCOPES, RECENT_TITLES_SAMPLE
from app.services.memory_store._sql import (
    _EFFECTIVE_NOW_ROW_SQL,
    _EFFECTIVE_NOW_SQL,
    _LIVE_DEDUP_PREDICATE,
    _RETRIEVAL_LIVE_PREDICATE,
    _live_predicate_for,
    _retention_score_sql,
)

# Mirror the migration's tenant_policies column defaults — used when the
# tenant has no ``coord.tenant_policies`` row (COALESCE on a LEFT JOIN,
# so a missing policy row means "the defaults", never a failure).
DEFAULT_MEMORY_QUOTA_BYTES = 256 * 1024 * 1024

DEFAULT_MEMORY_ROW_QUOTA = 500_000

# How many candidates each retrieval arm contributes to RRF fusion.
ARM_LIMIT = 50

# Scopes that are only visible when the caller explicitly requests them
# AND supplies the matching ``scope_ref``.
NARROW_SCOPES = ("agent", "session")


class SupersedeRefused(RuntimeError):
    """An explicit ``superseded_by`` write was rejected by the safety guard.

    Raised only by :func:`mark_superseded` (the explicit, caller-initiated
    path). The automatic set-based writers skip and log instead — aborting a
    scheduled sweep is what turns a data defect into a fleet-wide outage.
    """


def _supersede_target_is_safe(
    *,
    target: str,
    subject: str = "memory_records.memory_id",
    table: str = "coord.memory_records",
) -> str:
    """SQL guard every ``superseded_by`` write MUST carry.

    Two conditions, both as a WHERE **predicate** rather than a ranking key:

    1. **The target must be LIVE.** Pointing a supersession at a row that is
       itself tombstoned / superseded / validity-ended buries the lineage for
       nothing: the subject leaves retrieval and the row that replaced it is
       not in retrieval either, so the document is simply gone. This is the
       shape that orphaned ``4a14e94e…`` — part 1/2 was superseded onto a
       DEAD sync-conflict sidecar which itself pointed at the live part 2/2.
    2. **No back-edge.** Refuse A→B when B→A already exists, which is what
       mints a supersede 2-cycle. `memhold_adjudicate_01` created one
       (2026-08-01) because it treated liveness as an ``ORDER BY`` key and
       never checked the reverse edge; the resulting cycle failed
       `memhold_adjudicate_02`'s ``not_live`` invariant, which deferred every
       migration PR fleet-wide for >5h on 2026-08-04.

    Why a predicate and not a sort key: a ranking PREFERS a live target but
    with a single candidate returns it whatever its state, so ranking cannot
    express "never". Only a WHERE can.

    ⚠️ ``subject`` MUST stay a QUALIFIED column reference naming the UPDATE's
    own target table. An unqualified ``memory_id`` resolves against the
    INNERMOST range table — ``back`` — so the back-edge clause silently
    collapses to ``back.superseded_by = back.memory_id`` ("does the target
    point at itself"), which is never true. Postgres then plans it as an
    uncorrelated ``InitPlan`` that never reads the outer row at all, and the
    guard reads as present while doing nothing. All three call sites UPDATE
    ``coord.memory_records`` without an alias, so ``memory_records.memory_id``
    is the correlated reference.

    Under today's :data:`_LIVE_DEDUP_PREDICATE` the back-edge term is
    REDUNDANT: a row B with ``B.superseded_by = A`` is by definition not live,
    so condition 1 already refuses it. It is kept as the braces to condition
    1's belt — the day someone relaxes liveness (e.g. lets superseded-but-
    still-valid rows count as live), it becomes the only thing standing
    between this codebase and the 2026-08-04 cycle.

    ``target`` is a bind-parameter NAME (rendered ``:name``); ``subject`` and
    ``table`` are SQL identifiers. None of the three ever carries caller data —
    this fragment is interpolated into f-strings, so every call site passes a
    string literal. The guard below enforces that rather than trusting it.
    """
    if not target.isidentifier():
        raise ValueError(f"target must be a bind-parameter name, got {target!r}")
    for ident in (subject, table):
        if not all(part.isidentifier() for part in ident.split(".")):
            raise ValueError(f"not a plain SQL identifier: {ident!r}")
    return f"""
        EXISTS (
            SELECT 1 FROM {table} tgt
             WHERE tgt.memory_id = :{target}
               AND {_live_predicate_for("tgt")}
        )
        AND NOT EXISTS (
            SELECT 1 FROM {table} back
             WHERE back.memory_id = :{target}
               AND back.superseded_by = {subject}
        )
    """


# The dedup-merge for ``anchors`` (plan
# ``2026-07-29-memory-anchored-derived-records`` Phase 2).
#
# Content-hash dedup used to be ``ON CONFLICT ... DO NOTHING``, which made
# re-writing an identical record IN ORDER TO ATTACH AN ANCHOR a silent
# no-op — and that is precisely how Phase 6 backfills anchors ("anchors are
# added when a record is next written"). So the conflict action MERGES the
# incoming array into the stored one, and touches NOTHING else: dedup keeps
# its exact previous meaning (the existing row's id, ``deduped=True``, every
# other column as it was).
#
# * **UNION, never replace.** A second writer of the same content must not
#   be able to drop a first writer's anchor. Replacement would make the
#   last writer of any deduped content the sole owner of its anchors.
# * **Identity is the whole JSON object**, which is why every ``Anchor``
#   variant forbids extra keys — an unconstrained key would mint a
#   near-duplicate that is "the same anchor" to a human.
# * ``DISTINCT ... ORDER BY`` makes the merge IDEMPOTENT and
#   order-independent: writing the same record twice yields a byte-identical
#   array, so a sync mirror never sees spurious churn.
# * The guard ``WHERE excluded.anchors <> '[]'::jsonb`` restores DO NOTHING
#   for the overwhelmingly common anchorless write — no row is locked, no
#   ``updated_at`` moves, and RETURNING yields nothing, exactly as before.
#   (The ``::jsonb`` cast is load-bearing: ``jsonb <> unknown`` has no
#   resolvable operator.)
# * COALESCE is belt-and-braces for a NOT NULL column: the guard already
#   guarantees the concatenation is non-empty, so ``jsonb_agg`` cannot
#   return NULL here.
# * **The merge arm DOES move ``updated_at``, and must.** The anchorless
#   guard above is about not churning rows that gained nothing; a row that
#   actually gained an anchor has changed, and the incremental sync
#   (:func:`list_records_page`, which filters on
#   ``GREATEST(updated_at, created_at) > :since``) is exactly the consumer
#   ``MemoryRecordOut`` exists to feed anchors to. Leaving ``updated_at``
#   still would backfill an anchor that no mirror ever pulls — Phase 6
#   would land in the database and nowhere else.
# * The second guard, ``anchors IS DISTINCT FROM <merged>``, keeps that
#   from becoming churn of its own: re-writing a record with an anchor it
#   already carries computes the same array, changes nothing, and takes no
#   row lock. It also keeps the merge IDEMPOTENT at the ``updated_at``
#   level, not just at the value level. When it suppresses the update the
#   statement returns no row for that hash, which both callers already
#   read as "conflicted" and resolve through their existing-row lookup.
_ANCHOR_UNION_EXPR = """COALESCE(
            (SELECT jsonb_agg(DISTINCT elem ORDER BY elem)
               FROM jsonb_array_elements(
                        memory_records.anchors || excluded.anchors
                    ) AS elem),
            '[]'::jsonb)"""

_ANCHOR_MERGE_CONFLICT_ACTION = f"""
    DO UPDATE SET anchors = {_ANCHOR_UNION_EXPR},
                  updated_at = now()
        WHERE excluded.anchors <> '[]'::jsonb
          AND memory_records.anchors IS DISTINCT FROM {_ANCHOR_UNION_EXPR}
"""


# The scope a device-keyed private partition is stored under.
AGENT_SCOPE = "agent"


@dataclass(frozen=True)
class ScopeVisibility:
    """Which rows the calling principal may see and touch — BOTH halves.

    Plan ``2026-11-04-web-memory-agent-scope-accepts-any-device-scope-ref``
    D1. The endpoint computes one of these per request from the verified
    principal (``memory.scope_visibility``) and hands it to every store call
    that reads or writes a row; it replaced the bare ``exclude_scopes`` set.

    * ``exclude_scopes`` — whole scopes withheld (``session``, for a device
      JWT: plan ``2026-10-30-memory-session-scope-clamp-trusts-an-unproven-
      caller-session`` D6).
    * ``clamp_agent`` — the ``agent`` partition is narrowed to the caller's
      OWN ``scope_ref``. ``agent`` is a PRIVATE per-device partition whose
      only enforcement is an exact ``scope_ref`` match, so whoever names the
      ref makes the access decision; a clamped principal may name only its
      own.
    * ``own_agent_ref`` — that own ref: the verified ``device_id`` claim,
      lower-cased. ``None`` with ``clamp_agent`` set means the principal
      holds NO agent partition and sees no ``agent`` row at all (including a
      NULL-ref one). Ignored when ``clamp_agent`` is false.

    Some enforcement is SQL (the helpers below) and some is Python
    (:meth:`hides`); both read this one value, so they cannot drift apart.
    The default instance restricts nothing — the posture of the server-side
    jobs and of the admitted principals.
    """

    exclude_scopes: frozenset[str] = frozenset()
    clamp_agent: bool = False
    own_agent_ref: str | None = None

    def hides(self, scope: str | None, scope_ref: str | None) -> bool:
        """Whether a row with this ``(scope, scope_ref)`` is hidden.

        The Python twin of :func:`_visible_conditions`, used wherever a row
        has already been read and its scope is tested in Python (the by-id
        reads, supersede's predecessor, the dedup lookups). Case-insensitive
        on the ref, exactly like the SQL form, because coord treats an
        upper-cased device-id ref as the caller's own.
        """
        if scope in self.exclude_scopes:
            return True
        if scope == AGENT_SCOPE and self.clamp_agent:
            if self.own_agent_ref is None:
                return True
            return scope_ref is None or scope_ref.lower() != self.own_agent_ref
        return False


#: The visibility of a caller nothing is withheld from.
UNRESTRICTED = ScopeVisibility()


def _scope_params(visibility: ScopeVisibility) -> dict[str, Any]:
    """The bind params of a visibility predicate; empty when it restricts nothing.

    Every SQL form of the predicate in this module (:func:`_scope_exclusion`,
    :func:`_target_scope_exclusion`, :func:`_anchor_merge_conflict_action`)
    binds under these names: ``exclude_scopes`` as an EXPANDING parameter
    (:func:`_expanding_scope_binds`), ``own_agent_ref`` as a plain one. A
    NULL ``own_agent_ref`` is never bound — see :func:`_visible_conditions`.
    """
    params: dict[str, Any] = {}
    if visibility.exclude_scopes:
        params["exclude_scopes"] = sorted(visibility.exclude_scopes)
    if visibility.clamp_agent and visibility.own_agent_ref is not None:
        params["own_agent_ref"] = visibility.own_agent_ref
    return params


def _visible_conditions(visibility: ScopeVisibility, alias: str) -> list[str]:
    """The SQL conditions a row aliased ``alias`` must meet to be visible.

    ANDed together by the callers; empty when the visibility restricts
    nothing. The agent clamp has two arms, and the second is not optional:

    * with an ``own_agent_ref``: ``NOT (scope = 'agent' AND lower(scope_ref)
      IS DISTINCT FROM :own_agent_ref)`` — a NULL-ref agent row is DISTINCT
      from any ref, so it is hidden;
    * with none: ``scope <> 'agent'``. Binding NULL into the form above
      instead would make ``lower(NULL) IS DISTINCT FROM NULL`` false, and
      every NULL-ref agent row would leak.
    """
    conditions: list[str] = []
    if visibility.exclude_scopes:
        conditions.append(f"{alias}.scope NOT IN :exclude_scopes")
    if visibility.clamp_agent:
        if visibility.own_agent_ref is None:
            conditions.append(f"{alias}.scope <> '{AGENT_SCOPE}'")
        else:
            conditions.append(
                f"NOT ({alias}.scope = '{AGENT_SCOPE}'"
                f" AND lower({alias}.scope_ref) IS DISTINCT FROM :own_agent_ref)"
            )
    return conditions


def _scope_exclusion(
    visibility: ScopeVisibility, alias: str = "r"
) -> tuple[str, dict[str, Any]]:
    """`` AND <the visibility conditions on alias>`` plus its params.

    The predicate on a row's OWN scope. A visibility that restricts nothing
    returns an empty clause and no params, so a statement built for an
    admitted principal is byte-identical to the one it ran before the
    predicate existed.
    """
    conditions = _visible_conditions(visibility, alias)
    if not conditions:
        return "", {}
    return " AND " + " AND ".join(conditions), _scope_params(visibility)


def _target_scope_exclusion(
    target: str, visibility: ScopeVisibility
) -> tuple[str, dict[str, Any]]:
    """`` AND NOT EXISTS (<a hidden record t.memory_id = target>)``.

    The predicate on the visibility of a record a row POINTS AT — a link's
    target (``target="l.target_id"``) or any of a job's targets
    (``target="ANY(j.target_ids)"``). A pointer to a record that no longer
    exists passes, exactly as it did before the predicate existed. A
    visibility that restricts nothing returns an empty clause and no params.
    """
    conditions = _visible_conditions(visibility, "t")
    if not conditions:
        return "", {}
    return (
        " AND NOT EXISTS (SELECT 1 FROM coord.memory_records t"
        f" WHERE t.memory_id = {target} AND NOT ({' AND '.join(conditions)}))",
        _scope_params(visibility),
    )


def _expanding_scope_binds(params: dict[str, Any]) -> list[Any]:
    """The ``bindparams`` a :func:`_scope_exclusion` clause needs, if any."""
    if "exclude_scopes" not in params:
        return []
    return [bindparam("exclude_scopes", expanding=True)]


class DedupAgainstWithheldScope(RuntimeError):
    """A write's content is already held by a LIVE row the writer cannot see.

    ``uq_memory_records_tenant_content_hash_live`` is a UNIQUE index on
    ``(tenant_id, content_hash)`` over live rows, with NO scope column: a
    tenant holds at most one live row per content, whatever its scope. So
    when that row is hidden from the writer (:meth:`ScopeVisibility.hides` —
    a ``session`` row, or another device's ``agent`` row, for a device JWT),
    there is no write that is both honest and allowed — a second live row is
    forbidden by the index, and deduping onto the existing one would hand
    the writer that row's ``memory_id`` and merge its anchors into a
    partition it may not touch. The write is refused instead; the endpoint
    maps this to a 409 that carries no id.
    """


def _anchor_merge_conflict_action(visibility: ScopeVisibility) -> str:
    """:data:`_ANCHOR_MERGE_CONFLICT_ACTION`, never merging onto a hidden row.

    With a restricting ``visibility`` the ``DO UPDATE`` is additionally
    gated on the EXISTING row's visibility, so an anchor-bearing write that
    collides with a hidden row updates nothing and returns no row — which
    the callers already read as "conflicted" and resolve through their
    existing-row lookup, where :class:`DedupAgainstWithheldScope` is raised.
    """
    conditions = _visible_conditions(visibility, "memory_records")
    if not conditions:
        return _ANCHOR_MERGE_CONFLICT_ACTION
    return (
        _ANCHOR_MERGE_CONFLICT_ACTION.rstrip()
        + "".join(f"\n          AND {c}" for c in conditions)
        + "\n"
    )


def _anchors_json(anchors: list[dict[str, Any]] | None) -> str:
    """Render an anchor array for the ``CAST(:anchors AS jsonb)`` bind.

    ``None`` and ``[]`` are the same thing to the store — "this writer
    has no anchors" — and both must land as the empty array, never NULL:
    the column is NOT NULL and the merge guard compares against
    ``'[]'::jsonb``.
    """
    return json.dumps(anchors or [])


def format_pgvector(vector: list[float]) -> str:
    """Render a vector as pgvector's text literal (``[v1,v2,...]``)."""
    return "[" + ",".join(repr(float(v)) for v in vector) + "]"


def _format_pgvector_opt(vector: list[float] | None) -> str | None:
    """:func:`format_pgvector`, passing NULL through.

    ``None`` means "not vectorized (yet)" — a supported state since the
    request path stopped embedding (embeddings are client-supplied). It
    lands as a NULL ``embedding``, which :func:`~app.services.memory_store.corruption.fetch_reindex_batch`
    already targets for later vectorization.
    """
    return None if vector is None else format_pgvector(vector)


def _content_hash(content: str) -> str:
    """sha256 hex over stored content (same rule as the write API)."""
    return hashlib.sha256(content.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class TenantMemoryUsage:
    """Current usage + effective quotas for one tenant."""

    row_count: int
    bytes: int
    quota_bytes: int
    quota_rows: int


async def get_usage(session: AsyncSession, tenant_id: UUID) -> TenantMemoryUsage:
    """Rows/bytes used by ``tenant_id`` plus its effective quotas.

    Only non-tombstone rows count against quota (a delete frees quota
    immediately); superseded / decay-invalidated rows still count until
    the physical prune — they remain retrievable-storage lineage. Bytes
    are ``octet_length(content)``. Both definitions match the coord
    twin-census observer, so quota posture and census never disagree.

    Quotas COALESCE against the migration defaults over a LEFT JOIN, so
    a tenant without a ``coord.tenant_policies`` row gets the defaults —
    matching how coord treats missing policy rows.
    """
    row = (
        await session.execute(
            text(
                """
                SELECT
                    (SELECT count(*)
                       FROM coord.memory_records r
                      WHERE r.tenant_id = :tenant_id
                        AND r.is_tombstone = false) AS row_count,
                    (SELECT COALESCE(sum(octet_length(r.content)), 0)
                       FROM coord.memory_records r
                      WHERE r.tenant_id = :tenant_id
                        AND r.is_tombstone = false) AS bytes,
                    COALESCE(p.memory_quota_bytes, :default_quota_bytes)
                        AS quota_bytes,
                    COALESCE(p.memory_row_quota, :default_row_quota)
                        AS quota_rows
                FROM (SELECT 1) AS one
                LEFT JOIN coord.tenant_policies p
                       ON p.tenant_id = :tenant_id
                """
            ),
            {
                "tenant_id": tenant_id,
                "default_quota_bytes": DEFAULT_MEMORY_QUOTA_BYTES,
                "default_row_quota": DEFAULT_MEMORY_ROW_QUOTA,
            },
        )
    ).one()
    return TenantMemoryUsage(
        row_count=int(row.row_count),
        bytes=int(row.bytes),
        quota_bytes=int(row.quota_bytes),
        quota_rows=int(row.quota_rows),
    )


async def embedding_coverage(session: AsyncSession, tenant_id: UUID) -> float:
    """Fraction of the tenant's rows carrying a non-NULL embedding.

    An empty store counts as fully covered (1.0) — no drift to report.
    """
    row = (
        await session.execute(
            text(
                """
                SELECT count(*) AS total,
                       count(embedding) AS embedded
                FROM coord.memory_records
                WHERE tenant_id = :tenant_id
                """
            ),
            {"tenant_id": tenant_id},
        )
    ).one()
    total = int(row.total)
    return 1.0 if total == 0 else int(row.embedded) / total


@dataclass(frozen=True)
class MemoryFacetAge:
    """Age of the live corpus in days since ``created_at``.

    ``None`` on an empty corpus — there is no median age of nothing, and
    a fabricated ``0.0`` would read as "everything was written today".
    """

    p50_days: float | None
    p90_days: float | None
    oldest_days: float | None


@dataclass(frozen=True)
class MemoryFacetImportance:
    """Importance distribution of the live corpus."""

    p50: float | None
    p90: float | None
    above_0_8: int


@dataclass(frozen=True)
class MemoryContentFacets:
    """What is in the live corpus — see ``schemas.memory.MemoryFacets``
    for the response-level contract and the denominator invariant."""

    live_row_count: int
    by_kind: dict[str, int]
    by_scope: dict[str, int]
    age: MemoryFacetAge
    importance: MemoryFacetImportance
    recent_titles: list[str]


# The per-bucket FILTER columns, generated from the SAME tuples the
# zero-fill would have used, so the exhaustive-bucket guarantee cannot
# drift from the SQL. Both value sets are Literal members of this
# codebase (``[a-z_]+`` only) — never caller input — so interpolating
# them as SQL literals is safe; the assertion below keeps it that way if
# a future kind arrives with punctuation in it.
if not all(re.fullmatch(r"[a-z][a-z_]*", v) for v in (*MEMORY_KINDS, *MEMORY_SCOPES)):
    raise ValueError("memory kind/scope values must be bare lowercase identifiers")

_BUCKET_FACET_COLUMNS = "".join(
    f",\n                    count(*) FILTER (WHERE r.{column} = '{value}')"
    f" AS {column}_{value}"
    for column, values in (("kind", MEMORY_KINDS), ("scope", MEMORY_SCOPES))
    for value in values
)


async def facets(
    session: AsyncSession,
    tenant_id: UUID,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> MemoryContentFacets:
    """Content facets for ``tenant_id`` over RETRIEVAL-LIVE rows only.

    ``visibility`` (the endpoint's ``scope_visibility`` answer) removes
    those scopes' rows at the SOURCE — from the tallies and the title sample
    alike, in the one statement — so every invariant below still holds,
    over the corpus this principal can retrieve. A withheld scope's
    ``by_scope`` bucket then reads ``0``; the comment at the return says
    why that, and not omission, is the honest answer.

    The companion to :func:`get_usage`: that one reports storage posture,
    this one reports what is actually IN the store.

    **Liveness is :data:`_RETRIEVAL_LIVE_PREDICATE`, not
    :data:`_LIVE_DEDUP_PREDICATE`.** The two differ on ``valid_until``,
    and the difference is not hypothetical:
    :func:`~app.services.memory_store.lifecycle.expire_closed_session_records` stamps ``valid_until = closed_at
    + interval '7 days'`` on session-scoped rows, so for up to a week
    those rows are returned by ``/memory/query`` and listed by ``GET
    /records`` while dedup-liveness counts them dead. Measuring them dead
    here would report ``by_scope["session"] == 0`` at a caller whose very
    next query returns session rows — the absence-reads-as-a-value bug
    this surface exists to prevent, in the dangerous direction.

    These counts therefore describe the retrieval-live corpus **modulo
    ``scope_ref`` narrowing**: ``_validity_filters`` additionally requires
    ``agent``/``session`` rows to carry the caller's own ``scope_ref``,
    which is caller-dependent and has no tenant-wide answer. A specific
    caller's ``agent``/``session`` buckets can therefore be SMALLER than
    reported; no bucket can be larger.

    **The predicate is deliberately NOT the one :func:`get_usage` uses**,
    and the two must not be reconciled. ``get_usage`` counts every
    non-tombstone row (superseded and validity-ended rows included)
    because that is what quota charges for and what the coord twin census
    mirrors; a live-only quota count would under-charge, and a
    non-tombstone facet count would promise retrieval hits that
    supersession and validity have already taken away.
    :func:`embedding_coverage` filters on nothing at all, a third
    definition again. The gap is real and is published as
    ``live_row_count`` so no caller has to infer which denominator a facet
    belongs to.

    **One statement, one snapshot.** Every number here — the two grouped
    tallies, the percentiles, ``live_row_count`` and the title sample —
    comes back from a SINGLE ``SELECT``. The request session runs at the
    Postgres default READ COMMITTED, so separate statements would each
    take a fresh snapshot and a concurrent write between them could make
    ``sum(by_kind) != sum(by_scope) != live_row_count`` under a
    ``corpus_complete=True`` flag. Folding them makes::

        sum(by_kind) == sum(by_scope) == live_row_count

    true BY CONSTRUCTION rather than by timing, and collapses three scans
    into one. The ``<= get_usage().row_count`` half of the published
    invariant is NOT snapshot-atomic — ``get_usage`` is a separate call in
    the handler — and the response schema says so.

    ``by_kind`` / ``by_scope`` are exhaustive over
    :data:`~app.schemas.memory.MEMORY_KINDS` /
    :data:`~app.schemas.memory.MEMORY_SCOPES` because the FILTER columns
    are GENERATED from those tuples: a kind with no rows comes back as
    ``0`` instead of vanishing. Omission and emptiness are different
    answers.

    ``recent_titles`` is a bounded vocabulary sample
    (:data:`~app.schemas.memory.RECENT_TITLES_SAMPLE` titles, newest
    first), not a listing — :func:`list_records_page` (``GET
    /memory/records``) is the paginated listing. It rides in the same
    statement as an uncorrelated scalar subquery, so it is drawn from the
    same snapshot as the counts.

    "Newest first" is a WRITE-ORDER guarantee, and that is why both the
    inner ``LIMIT`` and the outer ``array_agg`` order by ``created_at
    DESC, seq DESC`` — the two must agree, or the cap and the ordering
    select different rows. ``seq`` is the monotone write-order key
    (migration ``memseq_01``); the previous ``memory_id DESC`` tiebreak
    made the order *total* but not *recency-faithful*, because a batch
    write (``insert_records_batch``, one statement, one transaction)
    gives every row the identical ``created_at`` and ``memory_id`` is a
    random UUID — so the ``LIMIT`` admitted a write-order-arbitrary
    sample of any batch straddling the cap. ``created_at`` stays the
    PRIMARY sort key: it is the documented notion of recency and callers
    backdate it, so ``seq`` decides only what ``created_at`` cannot
    separate.

    The bucket tallies ride existing indexes
    (``idx_memory_records_tenant_kind_created``,
    ``idx_memory_records_tenant_scope``).

    ``importance`` is REAL, so the 0.8 threshold is cast to REAL too:
    comparing a float4 against a float8 literal promotes the column to
    0.8000000119..., which would count a record stored at exactly 0.8 as
    being ABOVE 0.8. Casting the literal keeps the comparison in the
    column's own precision, where 0.8 is not above 0.8.
    """
    scope_clause, scope_params = _scope_exclusion(visibility)
    agg = (
        await session.execute(
            text(
                f"""
                SELECT
                    count(*) AS live_row_count{_BUCKET_FACET_COLUMNS},
                    percentile_cont(0.5) WITHIN GROUP (
                        ORDER BY {_FACET_AGE_DAYS_SQL}
                    ) AS age_p50_days,
                    percentile_cont(0.9) WITHIN GROUP (
                        ORDER BY {_FACET_AGE_DAYS_SQL}
                    ) AS age_p90_days,
                    max({_FACET_AGE_DAYS_SQL}) AS age_oldest_days,
                    percentile_cont(0.5) WITHIN GROUP (ORDER BY r.importance)
                        AS importance_p50,
                    percentile_cont(0.9) WITHIN GROUP (ORDER BY r.importance)
                        AS importance_p90,
                    count(*) FILTER (
                        WHERE r.importance > CAST(0.8 AS real)
                    ) AS importance_above_0_8,
                    (
                        SELECT COALESCE(
                            array_agg(
                                t.title
                                ORDER BY t.created_at DESC, t.seq DESC
                            ),
                            ARRAY[]::text[]
                        )
                        FROM (
                            SELECT r.title, r.created_at, r.seq
                            FROM coord.memory_records r
                            WHERE r.tenant_id = :tenant_id
                              AND {_RETRIEVAL_LIVE_PREDICATE}{scope_clause}
                            ORDER BY r.created_at DESC, r.seq DESC
                            LIMIT :titles_limit
                        ) t
                    ) AS recent_titles
                FROM coord.memory_records r
                WHERE r.tenant_id = :tenant_id
                  AND {_RETRIEVAL_LIVE_PREDICATE}{scope_clause}
                """
            ).bindparams(*_expanding_scope_binds(scope_params)),
            {
                "tenant_id": tenant_id,
                "titles_limit": RECENT_TITLES_SAMPLE,
                **scope_params,
            },
        )
    ).one()

    def _opt_float(value: Any) -> float | None:
        return None if value is None else float(value)

    return MemoryContentFacets(
        live_row_count=int(agg.live_row_count),
        by_kind={k: int(getattr(agg, f"kind_{k}")) for k in MEMORY_KINDS},
        # A withheld scope stays in ``by_scope`` and reads 0 rather than being
        # omitted. The published contract (``schemas.memory.MemoryFacets``)
        # is that the buckets are exhaustive over MEMORY_SCOPES and count what
        # ``POST /memory/query`` and ``GET /memory/records`` can return. For a
        # principal withheld the session partition both of those return zero
        # session rows, so 0 is exactly that count. Omitting the key would
        # break the exhaustiveness the frontend's generated type relies on,
        # and that contract reads an omitted bucket as "not measured" — false
        # here: it was measured, under this principal's visibility. It also
        # keeps ``sum(by_scope) == live_row_count``: both drop the same rows.
        by_scope={s: int(getattr(agg, f"scope_{s}")) for s in MEMORY_SCOPES},
        age=MemoryFacetAge(
            p50_days=_opt_float(agg.age_p50_days),
            p90_days=_opt_float(agg.age_p90_days),
            oldest_days=_opt_float(agg.age_oldest_days),
        ),
        importance=MemoryFacetImportance(
            p50=_opt_float(agg.importance_p50),
            p90=_opt_float(agg.importance_p90),
            above_0_8=int(agg.importance_above_0_8),
        ),
        recent_titles=[str(t) for t in (agg.recent_titles or [])],
    )


async def insert_record(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    scope: str,
    scope_ref: str | None,
    kind: str,
    title: str,
    content: str,
    content_hash: str,
    embedding: list[float] | None,
    embedding_model: str | None,
    importance: float,
    source: dict[str, Any],
    consolidated_from: list[UUID] | None = None,
    anchors: list[dict[str, Any]] | None = None,
    user_id: UUID | None = None,
    device_id: UUID | None = None,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> tuple[UUID, bool]:
    """Insert one record, deduping on ``(tenant_id, content_hash)``
    against LIVE rows only.

    ``visibility`` (the endpoint's ``scope_visibility`` answer): a
    collision with a live row it hides neither merges anchors
    onto it nor returns its id — :class:`DedupAgainstWithheldScope` is
    raised, and the caller's transaction rolls back.

    The conflict target is the ``uq_memory_records_tenant_content_hash_live``
    partial unique index, so tombstoned / superseded / validity-ended
    rows never swallow a re-write of identical content. Returns
    ``(memory_id, deduped)`` — on conflict the EXISTING live row's id is
    returned with ``deduped=True``. ``consolidated_from`` carries the
    member lineage of a synthesized ``mental_model`` row (Phase 4).

    ``embedding`` / ``embedding_model`` are CLIENT-supplied and travel
    together; both may be ``None``, storing the row unvectorized (still
    FTS-retrievable) for the reindex sweep to embed later. Callers
    validate the pair — this layer stores what it is handed.

    ``anchors`` are MERGED on conflict rather than discarded — see
    :data:`_ANCHOR_MERGE_CONFLICT_ACTION`. A conflicting write with a
    non-empty array is still a dedup (``deduped=True``, the existing
    row's id, every other column untouched); it just no longer throws
    the anchor away.

    ``memory_id`` is generated HERE rather than by the column default.
    That is what makes ``deduped`` exact under the merge: with
    ``DO UPDATE`` the RETURNING clause yields a row for the insert AND
    the merge cases alike, so "did anything come back" no longer
    discriminates them — but "is the id the one I proposed" does,
    deterministically and without leaning on ``xmax`` implementation
    details.

    ``user_id`` / ``device_id`` are the PROVENANCE facets of plan
    ``2026-08-06-user-and-device-facets-on-memories-and-findings``. They
    travel the same route ``tenant_id`` does — resolved from the verified
    caller by ``get_memory_tenant`` into a ``MemoryPrincipal`` and handed
    down — and are NEVER taken from a request body. Both default to
    ``None`` so a caller with no principal (the ``memory_bridge`` job)
    keeps working and simply lands NULLs; a write is never rejected for
    missing provenance.

    ``applies_at`` is deliberately NOT written here. Phase 3 of that plan
    owns it; until then the column's ``DEFAULT 'tenant'`` supplies it,
    which is today's semantics exactly.
    """
    proposed_id = uuid4()
    scope_params = _scope_params(visibility)
    returned = (
        await session.execute(
            text(
                f"""
                INSERT INTO coord.memory_records
                    (memory_id, tenant_id, scope, scope_ref, kind, title,
                     content, content_hash, embedding, embedding_model,
                     importance, source, consolidated_from, anchors,
                     user_id, device_id)
                VALUES
                    (:memory_id, :tenant_id, :scope, :scope_ref, :kind,
                     :title, :content, :content_hash,
                     CAST(:embedding AS vector),
                     :embedding_model, :importance, CAST(:source AS jsonb),
                     CAST(:consolidated_from AS uuid[]),
                     CAST(:anchors AS jsonb),
                     :user_id, :device_id)
                ON CONFLICT (tenant_id, content_hash)
                    WHERE {_LIVE_DEDUP_PREDICATE}
                    {_anchor_merge_conflict_action(visibility)}
                RETURNING memory_id
                """
            ).bindparams(*_expanding_scope_binds(scope_params)),
            {
                **scope_params,
                "memory_id": proposed_id,
                "tenant_id": tenant_id,
                "scope": scope,
                "scope_ref": scope_ref,
                "kind": kind,
                "title": title,
                "content": content,
                "content_hash": content_hash,
                "embedding": _format_pgvector_opt(embedding),
                "embedding_model": embedding_model,
                "importance": importance,
                "source": json.dumps(source),
                "consolidated_from": consolidated_from,
                "anchors": _anchors_json(anchors),
                "user_id": user_id,
                "device_id": device_id,
            },
        )
    ).scalar_one_or_none()
    if returned is not None:
        returned_id = UUID(str(returned))
        # The proposed id came back => the INSERT arm won. Any other id
        # is the pre-existing live row the merge arm updated.
        return returned_id, returned_id != proposed_id

    # Nothing returned: a conflict whose merge guard was false, which is
    # the old DO NOTHING path exactly. EITHER of the two guard terms can
    # be the reason — the incoming array was empty, or (since the
    # ``updated_at`` fix) every incoming anchor was already present, so
    # the union equals the stored array and the row is deliberately left
    # untouched. Both are a plain dedup and resolve the same way.
    existing = (
        (
            await session.execute(
                text(
                    f"""
                    SELECT memory_id, scope, scope_ref FROM coord.memory_records
                    WHERE tenant_id = :tenant_id AND content_hash = :content_hash
                      AND {_LIVE_DEDUP_PREDICATE}
                    """
                ),
                {"tenant_id": tenant_id, "content_hash": content_hash},
            )
        )
        .mappings()
        .one()
    )
    if visibility.hides(existing["scope"], existing["scope_ref"]):
        raise DedupAgainstWithheldScope(content_hash)
    return UUID(str(existing["memory_id"])), True


@dataclass(frozen=True)
class MemoryRecordInsert:
    """One record in a set-based :func:`insert_records_batch` call."""

    scope: str
    scope_ref: str | None
    kind: str
    title: str
    content: str
    content_hash: str
    # Client-supplied; ``None`` (both fields) stores the row unvectorized.
    embedding: list[float] | None
    embedding_model: str | None
    importance: float
    source: dict[str, Any]
    # Typed references to the ground truth this record asserts about
    # (plan §3.1). Defaulted so every existing construction site keeps
    # working and lands the empty array, i.e. today's behaviour.
    anchors: list[dict[str, Any]] = field(default_factory=list)


async def insert_records_batch(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    items: list[MemoryRecordInsert],
    user_id: UUID | None = None,
    device_id: UUID | None = None,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> list[tuple[UUID, bool]]:
    """Set-based multi-row insert with the same live-row dedup semantics
    as :func:`insert_record`, in ONE round-trip (plus one dedup lookup
    when any row conflicted).

    ``visibility`` behaves as on :func:`insert_record`: any item that
    collides with a live row it hides raises
    :class:`DedupAgainstWithheldScope` (no anchor merge onto that row, no id
    returned), and the caller's transaction rolls the whole batch back.

    Returns ``(memory_id, deduped)`` per item, in item order — conflicts
    against an existing LIVE row report that row's id with
    ``deduped=True``, exactly like :func:`insert_record`.

    Anchors merge on conflict here too (:data:`_ANCHOR_MERGE_CONFLICT_ACTION`),
    and ids are proposed client-side for the same reason
    :func:`insert_record` proposes them — under ``DO UPDATE`` the returned
    id, not the presence of a returned row, is what separates an insert
    from a merge.

    **Intra-batch duplicate ``content_hash`` values are collapsed HERE,
    not left to the caller.** ``ON CONFLICT ... DO UPDATE`` cannot touch
    the same row twice in one command — Postgres raises ``ON CONFLICT DO
    UPDATE command cannot affect row a second time`` — where the previous
    ``DO NOTHING`` simply ignored the repeat. Leaving that as a caller
    precondition would be a new, unasserted way for a public store
    function to hard-error, protected only by a dict construction in a
    different module; the one live caller happens to satisfy it, and the
    next one would not.

    The collapse mirrors the write endpoint's own rule exactly, so the
    two cannot disagree: the FIRST occurrence supplies every column, and
    later occurrences contribute only their ANCHORS, unioned in. Union
    rather than "first wins" because dropping a later duplicate's anchors
    would be the same silent anchor loss the ON CONFLICT merge exists to
    prevent, just moved one layer out. Every occurrence still gets its
    own result entry; the later ones report ``deduped=True``.

    ``user_id`` / ``device_id`` are the PROVENANCE facets of plan
    ``2026-08-06-user-and-device-facets-on-memories-and-findings``, and
    they are REQUEST-level rather than per-item for the same reason
    ``tenant_id`` is: they come from the one verified ``MemoryPrincipal``
    that authenticated the call, so every row in a batch necessarily
    shares them. They are never read from a request body.

    **This is the path the fleet actually exercises** — coord's
    ``coord_memory_record`` proxy posts a single-record BATCH, not a
    single record — so a facet persisted only by :func:`insert_record`
    would read as silently NULL in production.

    ``applies_at`` is deliberately not written here; see
    :func:`insert_record`.
    """
    if not items:
        return []
    unique: list[MemoryRecordInsert] = []
    first_of: dict[str, int] = {}
    for item in items:
        seen = first_of.get(item.content_hash)
        if seen is None:
            first_of[item.content_hash] = len(unique)
            unique.append(item)
            continue
        if item.anchors:
            head = unique[seen]
            union = list(head.anchors)
            union.extend(a for a in item.anchors if a not in union)
            unique[seen] = replace(head, anchors=union)
    proposed: dict[str, UUID] = {i.content_hash: uuid4() for i in unique}
    scope_params = _scope_params(visibility)
    stmt = text(
        f"""
        INSERT INTO coord.memory_records
            (memory_id, tenant_id, scope, scope_ref, kind, title, content,
             content_hash, embedding, embedding_model, importance, source,
             anchors, user_id, device_id)
        SELECT CAST(u.memory_id AS uuid), :tenant_id, u.scope, u.scope_ref,
               u.kind, u.title, u.content, u.content_hash,
               CAST(u.embedding AS vector),
               u.embedding_model, u.importance, CAST(u.source AS jsonb),
               CAST(u.anchors AS jsonb),
               CAST(:user_id AS uuid), CAST(:device_id AS uuid)
        FROM unnest(
                 CAST(:memory_ids AS text[]),
                 CAST(:scopes AS text[]),
                 CAST(:scope_refs AS text[]),
                 CAST(:kinds AS text[]),
                 CAST(:titles AS text[]),
                 CAST(:contents AS text[]),
                 CAST(:content_hashes AS text[]),
                 CAST(:embeddings AS text[]),
                 CAST(:embedding_models AS text[]),
                 CAST(:importances AS float8[]),
                 CAST(:sources AS text[]),
                 CAST(:anchors AS text[])
             ) AS u(memory_id, scope, scope_ref, kind, title, content,
                    content_hash, embedding, embedding_model, importance,
                    source, anchors)
        ON CONFLICT (tenant_id, content_hash)
            WHERE {_LIVE_DEDUP_PREDICATE}
            {_anchor_merge_conflict_action(visibility)}
        RETURNING memory_id, content_hash
        """
    ).bindparams(
        *_expanding_scope_binds(scope_params),
        bindparam("memory_ids", type_=ARRAY(Text())),
        bindparam("scopes", type_=ARRAY(Text())),
        bindparam("scope_refs", type_=ARRAY(Text())),
        bindparam("kinds", type_=ARRAY(Text())),
        bindparam("titles", type_=ARRAY(Text())),
        bindparam("contents", type_=ARRAY(Text())),
        bindparam("content_hashes", type_=ARRAY(Text())),
        bindparam("embeddings", type_=ARRAY(Text())),
        bindparam("embedding_models", type_=ARRAY(Text())),
        bindparam("importances", type_=ARRAY(Float())),
        bindparam("sources", type_=ARRAY(Text())),
        bindparam("anchors", type_=ARRAY(Text())),
    )
    rows = await session.execute(
        stmt,
        {
            **scope_params,
            "tenant_id": tenant_id,
            # Request-level, like ``tenant_id``: one verified principal per
            # call, so these are scalars broadcast over the unnest rather
            # than arrays. ``CAST(... AS uuid)`` in the SELECT list is what
            # types them when they are NULL.
            "user_id": user_id,
            "device_id": device_id,
            "memory_ids": [str(proposed[i.content_hash]) for i in unique],
            "scopes": [i.scope for i in unique],
            "scope_refs": [i.scope_ref for i in unique],
            "kinds": [i.kind for i in unique],
            "titles": [i.title for i in unique],
            "contents": [i.content for i in unique],
            "content_hashes": [i.content_hash for i in unique],
            "embeddings": [_format_pgvector_opt(i.embedding) for i in unique],
            "embedding_models": [i.embedding_model for i in unique],
            "importances": [i.importance for i in unique],
            "sources": [json.dumps(i.source) for i in unique],
            "anchors": [_anchors_json(i.anchors) for i in unique],
        },
    )
    returned: dict[str, UUID] = {
        str(r.content_hash): UUID(str(r.memory_id)) for r in rows
    }
    # Split the returned rows: the proposed id came back => INSERT arm;
    # any other id => the merge arm updated the pre-existing live row,
    # which is a dedup exactly as DO NOTHING was.
    inserted: dict[str, UUID] = {
        h: mid for h, mid in returned.items() if proposed.get(h) == mid
    }
    merged: dict[str, UUID] = {
        h: mid for h, mid in returned.items() if proposed.get(h) != mid
    }

    conflicted = [i.content_hash for i in unique if i.content_hash not in returned]
    existing: dict[str, UUID] = {}
    if conflicted:
        lookup = text(
            f"""
            SELECT memory_id, content_hash, scope, scope_ref FROM coord.memory_records
            WHERE tenant_id = :tenant_id AND content_hash IN :hashes
              AND {_LIVE_DEDUP_PREDICATE}
            """
        ).bindparams(bindparam("hashes", expanding=True))
        found = (
            await session.execute(
                lookup, {"tenant_id": tenant_id, "hashes": conflicted}
            )
        ).all()
        for r in found:
            if visibility.hides(r.scope, r.scope_ref):
                raise DedupAgainstWithheldScope(str(r.content_hash))
        existing = {str(r.content_hash): UUID(str(r.memory_id)) for r in found}

    # One entry per ORIGINAL item, in the caller's order. A hash that
    # appeared more than once resolves to the same row every time; only
    # its first occurrence can report ``deduped=False``.
    results: list[tuple[UUID, bool]] = []
    emitted: set[str] = set()
    for item in items:
        repeat = item.content_hash in emitted
        emitted.add(item.content_hash)
        new_id = inserted.get(item.content_hash)
        if new_id is not None:
            results.append((new_id, repeat))
            continue
        merged_id = merged.get(item.content_hash)
        if merged_id is not None:
            # Anchors merged onto the pre-existing live row. Still a
            # dedup — same id, same every-other-column, deduped=True.
            results.append((merged_id, True))
            continue
        # Same invariant as insert_record's scalar_one: a conflict
        # means a live row with this hash exists.
        results.append((existing[item.content_hash], True))
    return results


async def existing_hashes(
    session: AsyncSession, tenant_id: UUID, hashes: list[str]
) -> set[str]:
    """Which of ``hashes`` already exist as LIVE rows for this tenant
    (pre-embed dedup check, so known-duplicate contents are never
    re-embedded). Dead rows (tombstoned / superseded / validity-ended)
    don't count — their content is re-writable."""
    if not hashes:
        return set()
    stmt = text(
        f"""
        SELECT content_hash FROM coord.memory_records
        WHERE tenant_id = :tenant_id AND content_hash IN :hashes
          AND {_LIVE_DEDUP_PREDICATE}
        """
    ).bindparams(bindparam("hashes", expanding=True))
    rows = await session.execute(stmt, {"tenant_id": tenant_id, "hashes": hashes})
    return {str(r.content_hash) for r in rows}


async def find_by_hash(
    session: AsyncSession,
    tenant_id: UUID,
    content_hash: str,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> UUID | None:
    """The tenant's LIVE record id carrying ``content_hash``, if any.

    Raises :class:`DedupAgainstWithheldScope` when ``visibility`` hides
    that row: its id is never returned to such a caller.
    """
    found = (
        (
            await session.execute(
                text(
                    f"""
                    SELECT memory_id, scope, scope_ref FROM coord.memory_records
                    WHERE tenant_id = :tenant_id AND content_hash = :content_hash
                      AND {_LIVE_DEDUP_PREDICATE}
                    """
                ),
                {"tenant_id": tenant_id, "content_hash": content_hash},
            )
        )
        .mappings()
        .one_or_none()
    )
    if found is None:
        return None
    if visibility.hides(found["scope"], found["scope_ref"]):
        raise DedupAgainstWithheldScope(content_hash)
    return UUID(str(found["memory_id"]))


# Row age in days, for :func:`facets`. Measured against the same
# clock-skew-safe effective now, NOT a bare ``now()``: the backward clock
# step documented above (605 ms, measured) can leave ``created_at`` AHEAD
# of a later ``now()``, which would render a freshly written corpus's
# ``p50_days`` as a small NEGATIVE number. ``GREATEST(now(), r.updated_at,
# r.created_at)`` is never less than the row's own ``created_at``, so the
# age is >= 0 by construction.
_FACET_AGE_DAYS_SQL = (
    f"EXTRACT(EPOCH FROM ({_EFFECTIVE_NOW_ROW_SQL} - r.created_at)) / 86400.0"
)


async def live_row_count(
    session: AsyncSession,
    tenant_id: UUID,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> int:
    """Count ``tenant_id``'s RETRIEVAL-LIVE rows — the query denominator.

    ``visibility`` drops the rows hidden from the caller, exactly as
    :func:`facets` does, so this stays the number ``/stats`` publishes for
    the same principal.

    The same number :func:`facets` publishes as
    ``MemoryContentFacets.live_row_count``, and deliberately the same
    SQL predicate: both count on :data:`_RETRIEVAL_LIVE_PREDICATE`, so
    ``POST /memory/query``'s denominator and ``GET /memory/stats``'
    cannot drift into two different notions of "live". Liveness is
    defined in exactly one place; this is a second CALLER of it, not a
    second definition.

    It exists as its own function rather than as a ``facets`` call
    because ``/memory/query`` needs the denominator and nothing else:
    the facets statement also computes two grouped tallies, four
    percentiles and a title sample, all of which the query response
    discards. One ``count(*)`` on the same indexes is the whole cost.

    **Tenant-wide, and NOT narrowed by any request's filters.** It takes
    no ``kinds``/``scopes``/``scope_ref``/``since``/``as_of``, because
    :data:`_RETRIEVAL_LIVE_PREDICATE` takes none — a denominator that
    moved with the caller's filters could itself read 0 for a mistyped
    filter, which is precisely the ambiguity the field exists to remove.
    As with every aggregate over this constant, the count is
    retrieval-live MODULO ``scope_ref`` narrowing (see the constant's
    own note), so it is an UPPER bound on what a narrow-scoped query
    could have matched — which is the direction that keeps "the corpus
    holds N rows and you matched none" true.
    """
    scope_clause, scope_params = _scope_exclusion(visibility)
    stmt = text(
        f"""
        SELECT count(*)
        FROM coord.memory_records r
        WHERE r.tenant_id = :tenant_id
          AND {_RETRIEVAL_LIVE_PREDICATE}{scope_clause}
        """
    ).bindparams(*_expanding_scope_binds(scope_params))
    return int(
        (
            await session.execute(stmt, {"tenant_id": tenant_id, **scope_params})
        ).scalar_one()
    )


def _validity_filters(
    *,
    kinds: list[str] | None,
    scopes: list[str],
    scope_ref: str | None,
    min_importance: float | None,
    since: datetime | None,
    title_prefix: str | None = None,
) -> tuple[str, dict[str, Any]]:
    """Shared WHERE fragment + params for EVERY retrieval arm.

    Tenant binding, tombstone/validity filtering (against ``:as_of`` when
    the caller named an instant, otherwise transaction-consistently — see
    :data:`_EFFECTIVE_NOW_SQL`), the scope rule (``agent``/``session``
    rows require the matching ``scope_ref`` — case-insensitively for
    ``agent``, exactly for ``session``), and the optional
    kind/importance/recency/title-prefix filters.

    ``title_prefix`` lives HERE, not beside the tsquery in the FTS arm,
    so the vector, link-expansion and anchored arms apply it too: every
    arm feeds the same RRF fuse, and a filter on one arm alone would let
    a non-matching row arrive through another. It is a literal,
    case-sensitive prefix — ``%``, ``_`` and the backslash in the value
    are escaped before they reach ``LIKE`` (see :func:`_like_prefix`), so a
    caller can never widen the match with a wildcard.
    """
    clauses = [
        "r.tenant_id = :tenant_id",
        "r.is_tombstone = false",
        f"r.valid_from <= {_EFFECTIVE_NOW_SQL}",
        f"(r.valid_until IS NULL OR r.valid_until > {_EFFECTIVE_NOW_SQL})",
        "r.scope IN :scopes",
        # ``agent`` matches case-insensitively, exactly like the visibility
        # predicate (``_visible_conditions``): a device resolves its query ref
        # to its lower-cased id, and a row an admitted principal stored under
        # an upper-cased ref is still that device's. ``session`` stays exact.
        "(r.scope NOT IN ('agent', 'session')"
        " OR (r.scope = 'agent' AND lower(r.scope_ref) = lower(:scope_ref))"
        " OR (r.scope = 'session' AND r.scope_ref = :scope_ref))",
    ]
    params: dict[str, Any] = {"scopes": scopes, "scope_ref": scope_ref}
    if kinds:
        clauses.append("r.kind IN :kinds")
        params["kinds"] = kinds
    if min_importance is not None:
        clauses.append("r.importance >= :min_importance")
        params["min_importance"] = min_importance
    if since is not None:
        clauses.append("r.created_at >= :since")
        params["since"] = since
    if title_prefix is not None:
        clauses.append(f"r.title LIKE :title_prefix_like ESCAPE '{_LIKE_ESCAPE}'")
        params["title_prefix_like"] = _like_prefix(title_prefix)
    return " AND ".join(clauses), params


# The LIKE escape character. Spelled once so the ``ESCAPE`` clause and the
# escaper below cannot disagree. A backslash inside a Postgres string
# literal is a plain character under ``standard_conforming_strings`` (on
# by default since 9.1, and never turned off here).
_LIKE_ESCAPE = "\\"


def _like_prefix(prefix: str) -> str:
    """``prefix`` as a LIKE pattern matching titles that START with it.

    Every LIKE metacharacter in the caller's text — ``%``, ``_`` and the
    escape character itself — is escaped so the value is matched
    literally; only the trailing ``%`` this function appends is a
    wildcard. The value is still bound as a parameter, never
    interpolated, so escaping here is about match WIDTH, not injection.
    """
    escaped = (
        prefix.replace(_LIKE_ESCAPE, _LIKE_ESCAPE * 2)
        .replace("%", _LIKE_ESCAPE + "%")
        .replace("_", _LIKE_ESCAPE + "_")
    )
    return escaped + "%"


# Asks "is every tag in this tenant's scorable corpus the deployed one?"
# as MIN + MAX + an untagged check, rather than the obvious
# ``EXISTS (... WHERE embedding_model IS DISTINCT FROM :tag)``. Both of
# the obvious spellings measured badly:
#
# * ``IS DISTINCT FROM`` is not an indexable boundary — Postgres seeks to
#   the tenant's range and FILTERS every entry in it, so the steady state
#   (fully migrated, answer "no", nothing to stop early on) pays a scan
#   of the tenant's whole corpus on EVERY query.
# * Splitting it into ``< :tag`` / ``> :tag`` EXISTS branches does not
#   fix it either. EXISTS is startup-cost-dominated, and the planner
#   assumes ``tenant_id`` and ``embedding_model`` are independent — but a
#   migrated tenant's rows are perfectly ANTI-correlated with "some other
#   tag", so it estimates a fat match set, expects to hit one instantly,
#   picks a seq scan on startup cost, and then finds nothing. Measured at
#   100k rows: 79ms and 25k buffers for that one branch.
#
# ``ORDER BY embedding_model LIMIT 1`` removes the choice. A seq scan
# cannot produce it without a sort, so the (tenant_id, embedding_model)
# index wins on total cost regardless of selectivity estimates, and each
# subquery is an Index Only Scan fetching exactly ONE tuple.
#
# ``lo`` is ASC (NULLS LAST) and ``hi`` is DESC (NULLS FIRST), so both
# read straight off the index in its native order — no sort either way.
# ``hi``'s NULLS FIRST would mask the real maximum when an untagged row
# exists, which is exactly why ``untagged`` is probed separately and
# checked FIRST.
_UNMIGRATED_PROBE = text(
    """
    SELECT
        (SELECT r.embedding_model
           FROM coord.memory_records r
          WHERE r.tenant_id = :tenant_id AND r.is_tombstone = false
            AND r.embedding IS NOT NULL
          ORDER BY r.embedding_model ASC
          LIMIT 1) AS lo,
        (SELECT r.embedding_model
           FROM coord.memory_records r
          WHERE r.tenant_id = :tenant_id AND r.is_tombstone = false
            AND r.embedding IS NOT NULL
          ORDER BY r.embedding_model DESC
          LIMIT 1) AS hi,
        EXISTS (SELECT 1
                  FROM coord.memory_records r
                 WHERE r.tenant_id = :tenant_id AND r.is_tombstone = false
                   AND r.embedding IS NOT NULL
                   AND r.embedding_model IS NULL) AS untagged
    """
)


async def has_unmigrated_vectors(
    session: AsyncSession, *, tenant_id: UUID, current_tag: str
) -> bool:
    """True if this tenant still holds VECTORS at a non-deployed tag.

    Gates the cosine arm. The Phase 0 verdict on the fastembed-128 ->
    sentence-transformers-256 change was NOT interchangeable (min cosine
    0.71, k=10 exact-order agreement 0%), so the transition is atomic per
    tenant: a query vector in the new space must never be scored against
    documents still in the old one. While this returns True the caller
    serves FTS-only and reports ``vector_arm='skipped_migrating'``.

    Scoped to rows the vector arm could ACTUALLY score:

    * ``embedding IS NOT NULL`` — a NULL-embedding row is invisible to
      the cosine arm, so it cannot contaminate anything. This matters a
      lot: since Phase 2 the bridge sweep lands rows unvectorized by
      design, so counting them as "unmigrated" would pin every tenant to
      ``skipped_migrating`` permanently and silently kill the semantic
      arm forever.
    * ``is_tombstone = false`` — tombstoned rows are never scored.

    It is deliberately tenant-wide rather than mirroring the calling
    query's kind/scope/validity filters: those would make the answer
    depend on the filters (the same tenant flipping between hybrid and
    skipped_migrating query to query) and would cost an unindexable
    scan. Tenant-wide is the CONSERVATIVE direction — at worst a foreign
    vector outside the query's filters degrades it to FTS-only, which is
    the safe way to be wrong.

    ``embedding_model IS NULL`` alongside a non-NULL vector should not
    exist (the write path rejects a vector without its tag), but if it
    does the row is unattributable — treated as unmigrated, not trusted.
    """
    row = (await session.execute(_UNMIGRATED_PROBE, {"tenant_id": tenant_id})).one()
    if row.untagged:
        # An unattributable vector: we cannot prove which space it is in.
        return True
    if row.lo is None and row.hi is None:
        # No scorable vectors at all (a new tenant, or one whose rows are
        # all still awaiting the runner's sweep). Nothing can be
        # contaminated, so this is NOT a migration — reporting one here
        # would degrade tenants that simply have nothing vectorized yet.
        return False
    # No untagged rows, so `hi` is the true maximum. min == max == the
    # deployed tag proves the whole corpus sits in one space: ours.
    return bool(row.lo != current_tag or row.hi != current_tag)


async def vector_search(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    query_embedding: list[float],
    as_of: datetime | None,
    kinds: list[str] | None,
    scopes: list[str],
    scope_ref: str | None,
    min_importance: float | None,
    since: datetime | None,
    title_prefix: str | None = None,
    arm_limit: int = ARM_LIMIT,
) -> list[tuple[UUID, float]]:
    """Semantic arm: HNSW cosine top-N as ``(memory_id, similarity)``.

    **Ties are broken in Python, deliberately not in SQL.** Cosine ties are
    common — any two records equidistant from the query, and under a sparse
    space every record sharing no vocabulary with it sits at the same
    distance — and Postgres returns tied rows in whatever physical order it
    finds them. Two identical queries therefore produced different
    rankings, which fed different RRF ranks and moved MRR by ~4% between
    runs: enough to masquerade as a ranking regression, and enough to make
    a recorded benchmark baseline meaningless (plan
    ``2026-07-29-memory-recall-efficacy-benchmark`` §6 item 2).

    Adding ``content_hash`` to the SQL ``ORDER BY`` fixes that and is the
    obvious move — but it silently **destroys the HNSW index scan**. A
    secondary sort key the index cannot provide forces the planner to a
    sequential scan plus a top-N sort: measured on 5k rows, `Index Scan
    using hnsw` (0.16 ms) became `Seq Scan` + heapsort (0.94 ms), and that
    gap widens LINEARLY with corpus size against a 500k-row per-tenant
    quota. So the SQL keeps its index-friendly distance-only ordering, and
    the stable tiebreak happens on the ``arm_limit``-bounded result set
    here, where it is free.

    ``content_hash`` is the tiebreak key because it derives from the
    content and is therefore identical across machines and across a
    re-seed; ``memory_id`` is a random UUID, so ordering on it alone is
    reproducible only within one corpus instance.
    """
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
        SELECT r.memory_id,
               1 - (r.embedding <=> CAST(:qvec AS vector)) AS cosine_similarity,
               r.content_hash
        FROM coord.memory_records r
        WHERE {where} AND r.embedding IS NOT NULL
        ORDER BY r.embedding <=> CAST(:qvec AS vector)
        LIMIT :arm_limit
        """
    ).bindparams(bindparam("scopes", expanding=True))
    if "kinds" in params:
        stmt = stmt.bindparams(bindparam("kinds", expanding=True))
    rows = await session.execute(
        stmt,
        {
            **params,
            "tenant_id": tenant_id,
            "as_of": as_of,
            "qvec": format_pgvector(query_embedding),
            "arm_limit": arm_limit,
        },
    )
    # Stable tiebreak over the bounded result set — see the docstring for why
    # this is not an ORDER BY. Sorting on the NEGATED similarity keeps
    # best-first while making `content_hash` the ascending secondary key.
    hits = [
        (UUID(str(r.memory_id)), float(r.cosine_similarity), str(r.content_hash))
        for r in rows
    ]
    hits.sort(key=lambda h: (-h[1], h[2]))
    return [(memory_id, similarity) for memory_id, similarity, _hash in hits]


async def fts_search(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    query_text: str,
    as_of: datetime | None,
    kinds: list[str] | None,
    scopes: list[str],
    scope_ref: str | None,
    min_importance: float | None,
    since: datetime | None,
    title_prefix: str | None = None,
    arm_limit: int = ARM_LIMIT,
) -> list[UUID]:
    """Lexical arm: websearch FTS top-N ids, ``ts_rank_cd``-ordered.

    ``content_hash`` then ``memory_id`` close the ordering for the same
    reproducibility reason as :func:`vector_search`: ``created_at`` alone
    does not break every tie, since records written in one batch share a
    transaction timestamp.

    Here the tiebreak IS in the SQL, unlike the vector arm — and the
    asymmetry is deliberate rather than an oversight. ``ts_rank_cd`` is
    computed per row, so no index can supply this ordering and the plan
    already pays for a top-N heapsort over the ``@@``-matched set; adding
    sort keys to a sort that must happen anyway is free (measured
    identical plan and runtime on 5k rows). The vector arm's ordering, by
    contrast, IS index-supplied, so the same change there would trade the
    HNSW scan for a sequential one.
    """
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
        SELECT r.memory_id,
               ts_rank_cd(r.content_tsv,
                          websearch_to_tsquery('english', :q)) AS fts_score
        FROM coord.memory_records r
        WHERE {where}
          AND r.content_tsv @@ websearch_to_tsquery('english', :q)
        ORDER BY fts_score DESC, r.created_at DESC, r.content_hash, r.memory_id
        LIMIT :arm_limit
        """
    ).bindparams(bindparam("scopes", expanding=True))
    if "kinds" in params:
        stmt = stmt.bindparams(bindparam("kinds", expanding=True))
    rows = await session.execute(
        stmt,
        {
            **params,
            "tenant_id": tenant_id,
            "as_of": as_of,
            "q": query_text,
            "arm_limit": arm_limit,
        },
    )
    return [UUID(str(r.memory_id)) for r in rows]


# POSIX character-class names Postgres accepts inside a bracket expression.
# Anything else (``[:nope:]``) raises "invalid character class" AT MATCH TIME,
# which on this code path means a 500 on a request, so the translator emits a
# named class only when the name is in this set.
_POSIX_CLASS_NAMES = frozenset(
    {
        "alnum",
        "alpha",
        "ascii",
        "blank",
        "cntrl",
        "digit",
        "graph",
        "lower",
        "print",
        "punct",
        "space",
        "upper",
        "word",
        "xdigit",
    }
)


def _scan_bracket_group(glob: str, start: int) -> int | None:
    """Index of the ``]`` closing the group opened at ``start``, or None.

    ``start`` points at the ``[``. Handles the two positions where a
    ``]`` is NOT a terminator: immediately after the (optionally negated)
    opening bracket, where it is a literal; and inside a POSIX
    ``[: :]`` / ``[= =]`` / ``[. .]`` sub-expression, whose own closing
    ``]`` belongs to the sub-expression.

    That second case is the one the first cut of this function got wrong:
    scanning ``[[:alpha:]]`` naively stopped at the class's own ``]``,
    emitted ``[[:alpha:]`` and then escaped the real terminator, handing
    Postgres ``brackets [] not balanced``.
    """
    n = len(glob)
    j = start + 1
    if j < n and glob[j] in ("!", "^"):
        j += 1
    if j < n and glob[j] == "]":
        j += 1
    while j < n:
        if glob[j] == "[" and j + 1 < n and glob[j + 1] in (":", "=", "."):
            close = glob.find(glob[j + 1] + "]", j + 2)
            if close == -1:
                return None
            j = close + 2
            continue
        if glob[j] == "]":
            return j
        j += 1
    return None


def _translate_bracket_group(inner: str) -> str | None:
    """A provably-valid ARE bracket expression, or None to reject.

    This is a WHITELIST, not a sanitizer, and deliberately so. Postgres —
    not Python's ``re`` — is the authority on what ``~`` accepts, and the
    two genuinely disagree (Python happily compiles the malformed
    ``[[:alpha:]\\]`` this function's predecessor emitted). A
    compile-check against ``re`` would therefore hand back false
    confidence. Emitting only shapes we have positively verified is the
    only way a pure function can guarantee the operator will not raise.

    Accepted atoms: an optional leading negation, an optional leading
    literal ``]``, POSIX ``[:name:]`` classes with a known name, single
    literal characters, and ``a-b`` ranges with ``ord(a) <= ord(b)``.
    Everything else — an empty group, a backslash (special inside ARE
    brackets, unlike POSIX), an unknown class name, an equivalence class,
    a reversed range like ``[z-a]``, a ``-`` in a position ARE does not
    allow (``[a-b-c]``) — returns None, and the caller then emits the
    whole group as literal text.
    """
    body: list[str] = []
    if inner[:1] in ("!", "^"):
        body.append("^")
        inner = inner[1:]
    if not inner:
        return None
    out: list[str] = []
    i = 0
    n = len(inner)
    if inner[0] == "]":
        # A literal ']' is only legal as the first element.
        out.append("]")
        i = 1
    while i < n:
        c = inner[i]
        if c == "[" and i + 1 < n and inner[i + 1] == ":":
            close = inner.find(":]", i + 2)
            if close == -1:
                return None
            name = inner[i + 2 : close]
            if name not in _POSIX_CLASS_NAMES:
                return None
            out.append(f"[:{name}:]")
            i = close + 2
            continue
        if c in ("\\", "]") or (c == "[" and i + 1 < n and inner[i + 1] in ("=", ".")):
            return None
        # A range, but only when '-' sits between two literals.
        if i + 2 < n and inner[i + 1] == "-":
            lo, hi = c, inner[i + 2]
            if lo in ("\\", "[") or hi in ("\\", "]", "["):
                return None
            if ord(lo) > ord(hi):
                return None
            out.append(f"{lo}-{hi}")
            i += 3
            # ``[a-b-c]`` is invalid ARE: a '-' straight after a COMPLETED
            # range is neither a literal nor the start of another one.
            # Only a trailing '-' is a literal there.
            if i < n and inner[i] == "-" and i != n - 1:
                return None
            continue
        # A bare '-' is a literal only as the first or the last element.
        if c == "-" and out and i != n - 1:
            return None
        out.append(c)
        i += 1
    if not out:
        return None
    return "[" + "".join(body) + "".join(out) + "]"


def glob_to_posix_regex(glob: str) -> str:
    """Translate a path glob into an anchored POSIX ARE for Postgres ``~``.

    ``*`` -> ``.*``, ``?`` -> ``.``, ``[...]`` (with ``!`` negation
    normalised to ``^``) becomes a bracket expression, and every other
    character is escaped to a literal. ``**`` collapses to ``*``.

    ``*`` deliberately crosses ``/``, so ``backend/*`` matches
    ``backend/app/services/memory_store/records.py``. This is the FORGIVING
    direction on purpose: the failure this feature must not have is
    silently withholding a memory the session needed, and a
    slightly-over-inclusive recall is visible to the reader while a
    missing one is not.

    Translating rather than using ``LIKE`` is what keeps ``[...]``
    working — ``LIKE`` has no character classes, so a glob-to-LIKE
    rewrite would silently mis-match a class instead of failing.

    **The output is always a valid ARE.** This function feeds an operator
    on a REQUEST path, where an invalid pattern is not a bad match but a
    500 — and the inputs that produce one (``[z-a]``, ``[[:alpha:]]``)
    are ordinary glob syntax a caller can reasonably send, not attacks.
    Any bracket group :func:`_translate_bracket_group` will not vouch for
    is emitted as LITERAL text instead: the glob then matches a path that
    contains those characters verbatim. That is a DIFFERENT match set,
    not a subset — ``[z-a]`` stops matching ``a`` and starts matching the
    four characters ``[z-a]`` — so a degraded group can both miss records
    it was meant to find and, in principle, find one it was not. It is
    still the right trade against a 500: recall is advisory here (this is
    the proactive arm, and the caller also gets ``hits``), the degradation
    is confined to the one malformed clause, and the alternative is that
    the whole query fails.

    Catastrophic backtracking is NOT addressed here — a pathological
    ``*a*a*a*`` is still expensive. That is a separate, non-blocking
    concern (a statement timeout is its proper remedy, not a translator).
    """
    out: list[str] = ["^"]
    i = 0
    n = len(glob)
    while i < n:
        c = glob[i]
        if c == "*":
            while i + 1 < n and glob[i + 1] == "*":
                i += 1
            out.append(".*")
        elif c == "?":
            out.append(".")
        elif c == "[":
            end = _scan_bracket_group(glob, i)
            group = None if end is None else _translate_bracket_group(glob[i + 1 : end])
            if end is not None and group is not None:
                out.append(group)
                i = end
            else:
                # Unterminated, or a shape we will not vouch for: the
                # whole group degrades to literal text rather than
                # risking an invalid pattern at the operator.
                literal_end = i if end is None else end
                out.append(re.escape(glob[i : literal_end + 1]))
                i = literal_end
        else:
            out.append(re.escape(c))
        i += 1
    out.append("$")
    return "".join(out)


async def anchored_search(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    anchored_to: list[tuple[str, str]],
    as_of: datetime | None,
    kinds: list[str] | None,
    scopes: list[str],
    scope_ref: str | None,
    min_importance: float | None,
    since: datetime | None,
    limit: int,
    title_prefix: str | None = None,
) -> list[UUID]:
    """Anchor-keyed proactive recall (plan §3.4 / Phase 5).

    Live records anchored to any of the ``(repo, path_glob)`` clauses,
    best-first by ``importance x freshness``. Tenant-bound and
    validity-filtered through the SAME :func:`_validity_filters` fragment
    the two retrieval arms use, so this arm can never surface a record
    the query arms would have hidden.

    Two-stage by construction, which is the whole reason the Phase 1 GIN
    index exists:

    1. ``anchors @> '[{"repo": ...}]'::jsonb`` per clause, OR-ed —
       a containment probe the default-``jsonb_ops`` GIN index answers,
       narrowing the corpus to rows anchored in those repos.
    2. The glob is applied AFTER, over the narrowed rows only, by
       expanding each row's array with ``jsonb_array_elements`` and
       matching ``path`` against the translated regex. The path-bearing
       types — ``blob``, ``region`` and ``content``, each of which names a
       file — match. Anchor types with no ``path`` (``pr`` / ``migration``
       / ``schema`` / ``flag`` / ``flag_state`` / ``run_outcome`` /
       ``publication``) yield SQL NULL there and therefore never match —
       a ``pr`` or ``run_outcome`` anchor on the right repo is correctly
       not a path hit.

    Both stages must pass on the SAME anchor object, which is why stage 2
    re-checks ``repo``: without it, a record anchored to ``repo A/path X``
    and ``repo B/path Y`` would match the clause ``(A, Y*)`` that
    describes neither anchor.
    """
    if not anchored_to:
        return []
    where, params = _validity_filters(
        kinds=kinds,
        scopes=scopes,
        scope_ref=scope_ref,
        min_importance=min_importance,
        since=since,
        title_prefix=title_prefix,
    )
    containment: list[str] = []
    element_match: list[str] = []
    for idx, (repo, path_glob) in enumerate(anchored_to):
        containment.append(f"r.anchors @> CAST(:anchor_repo_{idx} AS jsonb)")
        element_match.append(
            f"(a->>'repo' = :anchor_repo_name_{idx}"
            f" AND a->>'path' ~ :anchor_path_re_{idx})"
        )
        params[f"anchor_repo_{idx}"] = json.dumps([{"repo": repo}])
        params[f"anchor_repo_name_{idx}"] = repo
        params[f"anchor_path_re_{idx}"] = glob_to_posix_regex(path_glob)
    stmt = text(
        f"""
        SELECT r.memory_id
        FROM coord.memory_records r
        WHERE {where}
          AND r.anchors <> '[]'::jsonb
          AND ({" OR ".join(containment)})
          AND EXISTS (
              SELECT 1
              FROM jsonb_array_elements(r.anchors) AS a
              WHERE {" OR ".join(element_match)}
          )
        ORDER BY {_retention_score_sql("now()")} DESC,
                 r.created_at DESC, r.seq DESC
        LIMIT :limit
        """
    ).bindparams(bindparam("scopes", expanding=True))
    if "kinds" in params:
        stmt = stmt.bindparams(bindparam("kinds", expanding=True))
    rows = await session.execute(
        stmt,
        {
            **params,
            "tenant_id": tenant_id,
            "as_of": as_of,
            "limit": limit,
        },
    )
    return [UUID(str(r.memory_id)) for r in rows]


async def fetch_records(
    session: AsyncSession, tenant_id: UUID, memory_ids: list[UUID]
) -> dict[UUID, dict[str, Any]]:
    """Full rows for ``memory_ids``, keyed by id. Tenant-bound."""
    if not memory_ids:
        return {}
    stmt = text(
        """
        SELECT memory_id, title, content, kind, scope, scope_ref,
               importance, created_at, source, anchors, anchor_state
        FROM coord.memory_records
        WHERE tenant_id = :tenant_id AND memory_id IN :ids
        """
    ).bindparams(bindparam("ids", expanding=True))
    rows = await session.execute(stmt, {"tenant_id": tenant_id, "ids": memory_ids})
    out: dict[UUID, dict[str, Any]] = {}
    for r in rows.mappings():
        d = dict(r)
        out[UUID(str(d["memory_id"]))] = d
    return out


async def bump_access(
    session: AsyncSession, tenant_id: UUID, memory_ids: list[UUID]
) -> None:
    """Single UPDATE: increment access counters on the returned rows."""
    if not memory_ids:
        return
    stmt = text(
        """
        UPDATE coord.memory_records
        SET access_count = access_count + 1,
            last_accessed_at = now()
        WHERE tenant_id = :tenant_id AND memory_id IN :ids
        """
    ).bindparams(bindparam("ids", expanding=True))
    await session.execute(stmt, {"tenant_id": tenant_id, "ids": memory_ids})


async def get_record(
    session: AsyncSession, tenant_id: UUID, memory_id: UUID
) -> dict[str, Any] | None:
    """One row by id, tenant-bound (cross-tenant reads come back None).

    Carries ``anchors`` because this is the row the supersede path
    inherits from: a successor that omits ``anchors`` takes its
    predecessor's, and it can only do that if they are read here.
    ``anchor_state`` is deliberately NOT selected — it is the watcher's
    verdict about the OLD row and is never inherited.
    """
    row = (
        (
            await session.execute(
                text(
                    """
                SELECT memory_id, tenant_id, scope, scope_ref, kind, title,
                       content, content_hash, importance, source, anchors,
                       is_tombstone, superseded_by, valid_from, valid_until,
                       created_at
                FROM coord.memory_records
                WHERE tenant_id = :tenant_id AND memory_id = :memory_id
                """
                ),
                {"tenant_id": tenant_id, "memory_id": memory_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    return dict(row) if row is not None else None


async def get_record_by_id(
    session: AsyncSession, tenant_id: UUID, memory_id: UUID
) -> dict[str, Any] | None:
    """One row by id for the by-id READ, in any state (None cross-tenant).

    Distinct from :func:`get_record` (the supersede path's read) because it
    also answers "is this row's validity over?" — ``is_expired`` — using
    the SAME clock-skew-safe effective now as retrieval
    (:data:`_EFFECTIVE_NOW_ROW_SQL`), so a row the by-id read calls live is
    exactly a row ``/memory/query`` and ``GET /memory/records`` can return
    on the validity axis. Read-only: ``access_count`` is not touched.

    ``successor_scope`` / ``successor_scope_ref`` are the partition of the
    row ``superseded_by`` names (``None`` when there is none), so the
    endpoint can withhold a successor id its caller may not see
    (``ScopeVisibility.hides``).
    """
    row = (
        (
            await session.execute(
                text(
                    f"""
                SELECT r.memory_id, r.tenant_id, r.scope, r.scope_ref, r.kind,
                       r.title, r.content, r.importance, r.is_tombstone,
                       r.superseded_by, r.valid_until, r.created_at,
                       (r.valid_until IS NOT NULL
                        AND r.valid_until <= {_EFFECTIVE_NOW_ROW_SQL})
                           AS is_expired,
                       s.scope AS successor_scope,
                       s.scope_ref AS successor_scope_ref
                FROM coord.memory_records r
                LEFT JOIN coord.memory_records s
                  ON s.tenant_id = r.tenant_id AND s.memory_id = r.superseded_by
                WHERE r.tenant_id = :tenant_id AND r.memory_id = :memory_id
                """
                ),
                {"tenant_id": tenant_id, "memory_id": memory_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    return dict(row) if row is not None else None


async def mark_superseded(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    old_memory_id: UUID,
    new_memory_id: UUID,
) -> None:
    """Point the old row at its replacement and end its validity.

    Deliberately ignores ``source.lifecycle_hold``, unlike
    :func:`~app.services.memory_store.lifecycle.supersede_many`. This is NOT because every caller is explicit —
    it is not. Two callers reach here:

    * the memory API's supersede endpoint (explicit, human-initiated —
      how a held record is adjudicated), and
    * ``memory_bridge.bridge_sync_once``, which is fully AUTOMATIC (the
      scheduler's 15-minute ``memory_bridge_sync`` cadence).

    The hold is honoured for the automatic caller at its own SELECTOR
    instead: :func:`~app.services.memory_store.bridge.list_bridged_records` excludes held rows, so the
    bridge never obtains a held ``memory_id`` to pass here (or to
    :func:`tombstone_record`). Gating THIS function would break the
    explicit path, which must be able to override a hold — that override
    is what landing an adjudication means.

    So the rule is not "explicit callers only" but "automatic callers are
    gated at their selector". Any NEW automatic caller of this function
    must bring its own gate; adding one without it silently re-opens the
    hole this comment exists to name.

    Carries :func:`_supersede_target_is_safe`. This path is EXPLICIT, so a
    refused write RAISES rather than no-opping: a human asked for this edge
    and must be told it was rejected. The automatic set-based writers skip
    and log instead — a sweep must never abort (qontinui-web#904).
    """
    result = await session.execute(
        text(
            f"""
            UPDATE coord.memory_records
            SET superseded_by = :new_memory_id,
                valid_until = now(),
                updated_at = now()
            WHERE tenant_id = :tenant_id AND memory_id = :old_memory_id
              AND {_supersede_target_is_safe(target="new_memory_id")}
            """
        ),
        {
            "tenant_id": tenant_id,
            "old_memory_id": old_memory_id,
            "new_memory_id": new_memory_id,
        },
    )
    if int(cast("CursorResult[Any]", result).rowcount or 0) == 0:
        raise SupersedeRefused(
            f"refusing to supersede {old_memory_id} onto {new_memory_id}: "
            "either the subject row does not exist in this tenant, or the "
            "target is not live (tombstoned / superseded / validity ended), or "
            "the target already points back at this row, which would form a "
            "supersede cycle. Revive or re-point the target first."
        )


async def tombstone_record(
    session: AsyncSession,
    tenant_id: UUID,
    memory_id: UUID,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> bool:
    """Tombstone one row; False when it doesn't exist for this tenant.

    ``visibility`` (the endpoint's ``scope_visibility`` answer) makes a
    row it hides match nothing, in the same ``UPDATE``: it is not
    tombstoned, and the caller sees the same False as for an unknown id.
    """
    scope_clause, scope_params = _scope_exclusion(visibility, alias="memory_records")
    stmt = text(
        f"""
        UPDATE coord.memory_records
        SET is_tombstone = true,
            valid_until = now(),
            updated_at = now()
        WHERE tenant_id = :tenant_id AND memory_id = :memory_id{scope_clause}
        RETURNING memory_id
        """
    ).bindparams(*_expanding_scope_binds(scope_params))
    deleted = (
        await session.execute(
            stmt, {"tenant_id": tenant_id, "memory_id": memory_id, **scope_params}
        )
    ).scalar_one_or_none()
    return deleted is not None


async def list_records_page(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    kinds: list[str] | None,
    since: datetime | None,
    cursor: tuple[datetime, int] | None,
    limit: int,
    now: datetime | None,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> list[dict[str, Any]]:
    """One keyset page of LIVE records, newest-first in WRITE order.

    ``visibility`` (the endpoint's ``scope_visibility`` answer) drops the rows
    it hides IN SQL, so the page still holds up to ``limit`` visible
    rows and the keyset cursor stays exact. Empty → no scope predicate.

    Liveness = not tombstoned, not superseded, validity not ended
    (matching retrieval visibility, and evaluated the same
    transaction-consistent way — ``now=None`` means "not at a
    caller-named instant", see :data:`_EFFECTIVE_NOW_SQL`). Ordering
    (and the keyset) is
    ``(created_at DESC, seq DESC)``; ``since`` filters on the
    freshest of ``updated_at`` / ``created_at`` so a sync pull picks up
    both new rows and in-place updates.

    ``seq`` — not ``memory_id`` — is the tiebreak because a batch write
    (``insert_records_batch``, one statement, one transaction) gives every
    row the identical ``created_at``, and ``memory_id`` is a random UUID:
    paginating on it walks a batch in an order unrelated to how it was
    written. The keyset comparison MUST stay in lockstep with this
    ``ORDER BY`` — a cursor that disagrees with its sort skips and repeats
    rows. Each row therefore carries its ``seq`` out to the caller, which
    is what the endpoint encodes into the opaque cursor token.
    """
    clauses = [
        "r.tenant_id = :tenant_id",
        "r.is_tombstone = false",
        "r.superseded_by IS NULL",
        "(r.valid_until IS NULL OR r.valid_until > COALESCE("
        "CAST(:now AS timestamptz), GREATEST(now(), r.updated_at, r.created_at)))",
    ]
    params: dict[str, Any] = {"tenant_id": tenant_id, "now": now, "limit": limit}
    if kinds:
        clauses.append("r.kind IN :kinds")
        params["kinds"] = kinds
    if since is not None:
        clauses.append("GREATEST(r.updated_at, r.created_at) > :since")
        params["since"] = since
    scope_clause, scope_params = _scope_exclusion(visibility)
    if scope_clause:
        clauses.append(scope_clause.removeprefix(" AND "))
        params.update(scope_params)
    if cursor is not None:
        clauses.append(
            "(r.created_at, r.seq)"
            " < (CAST(:cursor_created_at AS timestamptz),"
            " CAST(:cursor_seq AS bigint))"
        )
        params["cursor_created_at"] = cursor[0]
        params["cursor_seq"] = cursor[1]
    stmt = text(
        f"""
        SELECT r.memory_id, r.title, r.content, r.kind, r.scope, r.scope_ref,
               r.importance, r.content_hash, r.created_at, r.updated_at,
               r.source, r.anchors, r.anchor_state, r.seq
        FROM coord.memory_records r
        WHERE {" AND ".join(clauses)}
        ORDER BY r.created_at DESC, r.seq DESC
        LIMIT :limit
        """
    )
    if kinds:
        stmt = stmt.bindparams(bindparam("kinds", expanding=True))
    stmt = stmt.bindparams(*_expanding_scope_binds(scope_params))
    rows = await session.execute(stmt, params)
    out: list[dict[str, Any]] = []
    for r in rows.mappings():
        d = dict(r)
        d["memory_id"] = UUID(str(d["memory_id"]))
        d["importance"] = float(d["importance"])
        d["seq"] = int(d["seq"])
        out.append(d)
    return out
