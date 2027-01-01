"""The generic, kind-dispatched job queue (``coord.memory_jobs``)."""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.services import memory_store as store
from app.services.memory_lifecycle import (
    SYNTHESIS_IMPORTANCE_BONUS,
    job_input_hash,
    synthesized_title,
)
from app.services.memory_redaction import log_redactions, redact_texts_off_loop
from app.services.memory_store._sql import _LIVE_JOB_INPUT_DEDUP_PREDICATE
from app.services.memory_store.corruption import update_embeddings
from app.services.memory_store.lifecycle import supersede_many
from app.services.memory_store.records import (
    UNRESTRICTED,
    ScopeVisibility,
    _content_hash,
    _expanding_scope_binds,
    _target_scope_exclusion,
)

logger = structlog.get_logger(__name__)

# ===========================================================================
# Phase 2 — the generic, kind-dispatched job queue (coord.memory_jobs)
# ===========================================================================
#
# Backend-initiated work that the RUNNER executes and pays for. Two kinds
# ride the one queue:
#
# * ``synthesis`` — this backend clusters episode memories but ships no
#   LLM client, so it cannot distill them into a ``mental_model``.
# * ``embedding`` — this backend no longer loads an embedding model on any
#   path (``2026-07-13-runner-paid-embedding``), so rows land unvectorized
#   and something else must compute their vectors.
#
# Both are the same shape of thing — "here is text; do local compute; post
# the result back" — so they share one table, one claim endpoint, one
# reaper and one runner loop, dispatched on ``kind``. The alternative
# (a second queue) would have duplicated all four for no gain.
#
# Every ``coord.*`` SQL literal for this flow lives here alongside the
# memory_records SQL.

# A claimed job that has sat this long without a result is presumed dead
# and requeued by the reaper (its runner crashed / lost its lease).
JOB_CLAIM_STALE_MINUTES = 30

# After this many failed attempts a job is abandoned (status='failed')
# rather than requeued again.
JOB_MAX_ATTEMPTS = 3

# The queue's dispatch discriminator — mirrors the migration's CHECK.
JOB_KINDS: tuple[str, ...] = ("synthesis", "embedding")


class JobNotClaimedError(Exception):
    """A result/failure was posted for a job not in ``'claimed'`` status.

    The contract is claim -> result: a runner posts back only for a job it
    holds a live claim on. A job that is ``pending`` (never claimed, or
    requeued to the queue by the reaper), ``done`` (already applied), or
    ``failed`` (abandoned) must not be re-terminated — applying a
    requeued/done job again would double-insert a mental_model and
    re-supersede members. The result endpoint maps this to HTTP 409.
    """

    def __init__(self, status: str) -> None:
        super().__init__(f"memory job is '{status}', not 'claimed'")
        self.status = status


class JobKindMismatchError(Exception):
    """A result was posted in the wrong shape for the job's ``kind``.

    The result payload is kind-specific (a synthesized text vs. a list of
    vectors), so posting one against the other kind is a caller bug, not a
    job failure. The endpoint maps this to HTTP 422 and the job is left
    ``claimed`` — the runner can still post the right shape (or a failure)
    before its lease expires.
    """


class JobResultShapeError(Exception):
    """A result payload was structurally wrong for its job (-> HTTP 422).

    Distinct from the pydantic-level checks (vector dim, model tag), which
    need no DB: this is the arity check that can only be made against the
    stored job — one vector per input text, in order.
    """


@dataclass(frozen=True)
class MemoryJobInput:
    """One job to enqueue: what it is about, and what to compute over."""

    kind: str
    target_ids: list[UUID]
    input_texts: list[str]
    input_hash: str


@dataclass(frozen=True)
class ClaimedMemoryJob:
    """A job handed to a runner: only what the runner needs to execute it."""

    job_id: UUID
    kind: str
    target_ids: list[UUID]
    input_texts: list[str]


def _parse_input_texts(raw: Any) -> list[str]:
    """input_texts JSONB -> list[str] (asyncpg may hand back str or list)."""
    if isinstance(raw, str):
        raw = json.loads(raw)
    return [str(t) for t in raw]


def synthesis_job_input(
    member_ids: list[UUID], member_texts: list[str]
) -> MemoryJobInput:
    """One episode cluster, as a ``synthesis`` job.

    ``target_ids`` are the cluster members (what the eventual
    ``mental_model`` consolidates and supersedes); ``input_texts`` are
    their redacted contents, so a runner needs zero read-back into the
    memory store to synthesize.
    """
    return MemoryJobInput(
        kind="synthesis",
        target_ids=list(member_ids),
        input_texts=list(member_texts),
        input_hash=job_input_hash(list(member_ids)),
    )


def embedding_job_input(
    targets: list[tuple[UUID, str]], *, model_tag: str
) -> MemoryJobInput:
    """A batch of unvectorized rows, as an ``embedding`` job.

    ``input_texts[i]`` is the content of ``target_ids[i]`` — the ORDER IS
    THE CONTRACT: the runner posts back one vector per input text in the
    same order, and that is what maps a vector onto its row.
    ``model_tag`` is the tag the result is expected to carry, and is
    folded into the dedupe hash (see :func:`job_input_hash`).
    """
    return MemoryJobInput(
        kind="embedding",
        target_ids=[memory_id for memory_id, _ in targets],
        input_texts=[content for _, content in targets],
        input_hash=job_input_hash(
            [memory_id for memory_id, _ in targets], model_tag=model_tag
        ),
    )


async def enqueue_jobs(
    session: AsyncSession,
    tenant_id: UUID,
    jobs: list[MemoryJobInput],
) -> int:
    """Insert one pending job per input, deduped by ``input_hash``.

    The dedupe is KIND-AWARE, via the ``uq_memory_jobs_live_input``
    partial unique index (predicate ``status IN ('pending','claimed') OR
    (status = 'done' AND kind = 'synthesis')``). The ``ON CONFLICT ...
    WHERE`` clause below MUST match that index predicate verbatim — a
    partial-index conflict target restates the index predicate exactly.

    Why kind-aware:

    * An in-flight (``pending`` / ``claimed``) job of EITHER kind blocks a
      duplicate enqueue — that is what makes the enqueuers idempotent, and
      they lean on it hard: ``memory_bridge_sync`` runs every 15 minutes
      and ``memory_reindex`` every 10, each enqueuing whatever it finds
      outstanding. Without the guard every tick would pile up another copy
      of the same work between runner drains.
    * A ``done`` **synthesis** job STILL blocks re-enqueue: a completed
      synthesis already inserted its ``mental_model`` and superseded its
      members, so redoing it would double-insert and re-supersede.
    * A ``done`` **embedding** job does NOT block re-enqueue. A
      done-but-unapplied embedding job (its vectors were never written, so
      the row's ``embedding`` is still NULL) would otherwise deadlock the
      row forever: ``fetch_reindex_batch`` re-fetches it every run (it
      only excludes rows with an IN-FLIGHT embedding job), but the
      re-enqueue was deduped against the stale ``done`` job → the row was
      fetched yet never re-queued and never embedded. Letting the
      embedding kind re-queue after ``done`` is safe precisely because
      ``fetch_reindex_batch`` gates re-embedding on the row still being
      un-embedded, so no duplicate embedding work can accumulate.

    ``kind`` is IN the key, so the same rows under a different kind are a
    distinct job. A ``failed`` job sits outside the partial index and so
    does NOT block re-enqueue — a permanent failure can be retried.
    Returns the number of jobs actually inserted.
    """
    inserted = 0
    for job in jobs:
        result = await session.execute(
            text(
                f"""
                INSERT INTO coord.memory_jobs
                    (tenant_id, kind, target_ids, input_texts, input_hash)
                VALUES
                    (:tenant_id, :kind, CAST(:target_ids AS uuid[]),
                     CAST(:input_texts AS jsonb), :input_hash)
                ON CONFLICT (tenant_id, kind, input_hash)
                    WHERE {_LIVE_JOB_INPUT_DEDUP_PREDICATE}
                    DO NOTHING
                RETURNING job_id
                """
            ),
            {
                "tenant_id": tenant_id,
                "kind": job.kind,
                "target_ids": [str(t) for t in job.target_ids],
                "input_texts": json.dumps(job.input_texts),
                "input_hash": job.input_hash,
            },
        )
        if result.scalar_one_or_none() is not None:
            inserted += 1
    return inserted


async def claim_jobs(
    session: AsyncSession,
    tenant_id: UUID,
    *,
    limit: int,
    kinds: list[str],
    worker: str,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> list[ClaimedMemoryJob]:
    """Atomically claim up to ``limit`` pending jobs of ``kinds``.

    ``visibility`` (the endpoint's ``scope_visibility`` answer) skips any
    job with a target it hides — its ``target_ids`` and
    ``input_texts`` would hand the claimer a withheld row's id and content.
    Defense in depth: the enqueuers (:func:`~app.services.memory_store.lifecycle.fetch_cluster_candidates`,
    :func:`~app.services.memory_store.corruption.fetch_reindex_batch`) already never target a ``session`` row,
    and never put two devices' ``agent`` rows in one job.

    ``FOR UPDATE SKIP LOCKED`` is mandatory: two runners polling the same
    tenant concurrently must split the queue, never double-claim a row.
    ``kinds`` filters the dispatch, so a runner that can only embed never
    claims a synthesis job it would have to fail. The claimed rows flip to
    ``status='claimed'`` stamped with ``claimed_by`` / ``claimed_at`` and
    are returned oldest-first.
    """
    if not kinds:
        return []
    target_clause, scope_params = _target_scope_exclusion(
        "ANY(j.target_ids)", visibility
    )
    rows = await session.execute(
        text(
            f"""
            UPDATE coord.memory_jobs
            SET status = 'claimed',
                claimed_by = :worker,
                claimed_at = now()
            WHERE job_id IN (
                SELECT j.job_id
                FROM coord.memory_jobs j
                WHERE j.tenant_id = :tenant_id
                  AND j.status = 'pending'
                  AND j.kind = ANY(CAST(:kinds AS text[])){target_clause}
                ORDER BY j.created_at
                FOR UPDATE OF j SKIP LOCKED
                LIMIT :limit
            )
            RETURNING job_id, kind, target_ids, input_texts
            """
        ).bindparams(*_expanding_scope_binds(scope_params)),
        {
            "tenant_id": tenant_id,
            "worker": worker,
            "limit": limit,
            "kinds": list(kinds),
            **scope_params,
        },
    )
    claimed: list[ClaimedMemoryJob] = []
    for r in rows.mappings():
        claimed.append(
            ClaimedMemoryJob(
                job_id=UUID(str(r["job_id"])),
                kind=str(r["kind"]),
                target_ids=[UUID(str(m)) for m in r["target_ids"]],
                input_texts=_parse_input_texts(r["input_texts"]),
            )
        )
    return claimed


async def get_job_kind(
    session: AsyncSession,
    tenant_id: UUID,
    job_id: UUID,
    visibility: ScopeVisibility = UNRESTRICTED,
) -> str | None:
    """This job's ``kind``, or ``None`` when it is not in this tenant.

    Also ``None`` when ``visibility`` (the endpoint's ``scope_visibility``
    answer) hides any of the job's targets, so a principal that cannot see a row
    can neither post a result onto it nor tell its job from an unknown one.

    An unlocked peek, used only to pick the parser for a posted result:
    ``kind`` is set at enqueue and never updated, so it cannot change
    under the caller. The authoritative check is the locked one inside
    :func:`_lock_claimed_job`, which is what actually refuses a result
    posted in the wrong shape.
    """
    target_clause, scope_params = _target_scope_exclusion(
        "ANY(j.target_ids)", visibility
    )
    kind = (
        await session.execute(
            text(
                f"""
                SELECT j.kind FROM coord.memory_jobs j
                WHERE j.tenant_id = :tenant_id
                  AND j.job_id = :job_id{target_clause}
                """
            ).bindparams(*_expanding_scope_binds(scope_params)),
            {"tenant_id": tenant_id, "job_id": job_id, **scope_params},
        )
    ).scalar_one_or_none()
    return None if kind is None else str(kind)


async def _lock_claimed_job(
    session: AsyncSession,
    tenant_id: UUID,
    job_id: UUID,
    *,
    expect_kind: str,
) -> Any:
    """Load + lock a job that a runner is posting back for.

    Returns ``None`` when the job is not in this tenant (-> 404, never
    disclosed). Raises :class:`JobNotClaimedError` when it exists but is
    not ``'claimed'`` (-> 409) and :class:`JobKindMismatchError` on a
    kind/payload mismatch (-> 422). The ``FOR UPDATE`` row lock serializes
    concurrent posts: the first sees ``'claimed'`` and applies; the second
    then sees ``'done'`` and 409s.
    """
    job = (
        (
            await session.execute(
                text(
                    """
                    SELECT kind, status, target_ids, input_texts
                    FROM coord.memory_jobs
                    WHERE tenant_id = :tenant_id AND job_id = :job_id
                    FOR UPDATE
                    """
                ),
                {"tenant_id": tenant_id, "job_id": job_id},
            )
        )
        .mappings()
        .one_or_none()
    )
    if job is None:
        return None
    if str(job["status"]) != "claimed":
        raise JobNotClaimedError(str(job["status"]))
    if str(job["kind"]) != expect_kind:
        raise JobKindMismatchError(
            f"job is kind '{job['kind']}', but the posted result is shaped "
            f"for '{expect_kind}'"
        )
    return job


async def record_synthesis_result(
    session: AsyncSession,
    tenant_id: UUID,
    job_id: UUID,
    result_text: str,
    *,
    embedding: list[float] | None,
    embedding_model: str | None,
    now: datetime | None = None,
) -> UUID | None:
    """Apply a runner's synthesis result: insert the mental_model, mark done.

    One atomic transaction (the caller commits): load + lock the job,
    redact the runner-supplied text, read the members' max importance,
    insert the ``mental_model`` row (``consolidated_from`` = targets,
    ``importance`` = min(max_member + 0.1, 1.0),
    ``source.synthesis_job`` = job id), supersede the member rows, and
    flip the job to ``done``. Returns the new ``mental_model`` memory id,
    or ``None`` when the job does not exist for this tenant (-> 404).

    ``embedding`` is the RUNNER's vector for ``result_text`` (validated by
    the endpoint); it is never computed here — the runner already ran an
    LLM over this cluster and owns the embedding cost too. ``None`` stores
    the ``mental_model`` unvectorized for the reindex sweep.

    Redaction runs BEFORE hashing/insert so a runner can never smuggle a
    secret into the store through the synthesized text. NOTE: the vector
    is the runner's, computed over its PRE-redaction text — a property
    every client-supplied embedding on this API shares.
    """
    now = now or datetime.now(UTC)

    # Before the job row is locked: this can wait for a free worker thread.
    (redaction,) = await redact_texts_off_loop([result_text])

    job = await _lock_claimed_job(session, tenant_id, job_id, expect_kind="synthesis")
    if job is None:
        return None
    member_ids = [UUID(str(m)) for m in job["target_ids"]]

    log_redactions("memory_synthesis_result", redaction.counts)
    redacted = redaction.text

    max_importance = float(
        (
            await session.execute(
                text(
                    """
                    SELECT COALESCE(MAX(importance), 0.5) AS max_importance
                    FROM coord.memory_records
                    WHERE tenant_id = :tenant_id
                      AND memory_id = ANY(CAST(:member_ids AS uuid[]))
                    """
                ),
                {
                    "tenant_id": tenant_id,
                    "member_ids": [str(m) for m in member_ids],
                },
            )
        ).scalar_one()
    )
    importance = min(max_importance + SYNTHESIS_IMPORTANCE_BONUS, 1.0)

    # NO ``user_id`` / ``device_id``: deliberate, not an oversight. This row
    # is synthesized by the backend from a cluster of other rows — no human
    # authored it and no device sent it — so the honest provenance is NULL on
    # both facets. Attributing it to whoever happened to run the synthesis job
    # would make ``user_id`` mean two different things in one column. The
    # lineage that DOES belong to it is already recorded, in
    # ``consolidated_from`` just below.
    new_id, _deduped = await store.insert_record(
        session,
        tenant_id=tenant_id,
        scope="tenant",
        scope_ref=None,
        kind="mental_model",
        title=synthesized_title(redacted),
        content=redacted,
        content_hash=_content_hash(redacted),
        embedding=embedding,
        embedding_model=embedding_model,
        importance=importance,
        source={"synthesis_job": str(job_id)},
        consolidated_from=member_ids,
    )

    await supersede_many(
        session,
        tenant_id,
        [m for m in member_ids if m != new_id],
        new_id,
        now=now,
    )

    await _finish_job(
        session,
        tenant_id,
        job_id,
        status="done",
        result={"result_text": redacted},
        now=now,
    )
    return new_id


async def record_embedding_result(
    session: AsyncSession,
    tenant_id: UUID,
    job_id: UUID,
    *,
    embeddings: list[list[float]],
    embedding_model: str,
    now: datetime | None = None,
) -> bool | None:
    """Apply a runner's embedding result: write the vectors, mark done.

    One atomic transaction (the caller commits): load + lock the job,
    write ``embeddings[i]`` onto ``target_ids[i]`` (the order IS the
    mapping — the runner was handed ``input_texts`` in that order), stamp
    ``embedding_model``, and flip the job to ``done``. Returns ``True`` on
    success, or ``None`` when the job does not exist for this tenant
    (-> 404).

    Raises :class:`JobResultShapeError` (-> 422) when the vector count does
    not match the job's input count: a short/long list would silently
    mis-map vectors onto rows (or, with ``strict=True`` zip, blow up
    mid-write), and a wrong-space vector on the cosine arm is exactly the
    failure this whole phase is built to make impossible. Per-vector
    dimension and the model tag are validated a layer up, by the schema.
    The job is left ``claimed`` on this error, not ``done``.
    """
    now = now or datetime.now(UTC)

    job = await _lock_claimed_job(session, tenant_id, job_id, expect_kind="embedding")
    if job is None:
        return None

    target_ids = [UUID(str(t)) for t in job["target_ids"]]
    input_texts = _parse_input_texts(job["input_texts"])
    if len(embeddings) != len(input_texts):
        raise JobResultShapeError(
            f"job has {len(input_texts)} input_texts but the result carries "
            f"{len(embeddings)} embeddings; send exactly one vector per "
            "input text, in the same order"
        )

    await update_embeddings(
        session,
        list(zip(target_ids, embeddings, strict=True)),
        tag=embedding_model,
        now=now,
    )
    await _finish_job(
        session,
        tenant_id,
        job_id,
        status="done",
        result={"embedded": len(embeddings), "embedding_model": embedding_model},
        now=now,
    )
    return True


async def record_job_failure(
    session: AsyncSession,
    tenant_id: UUID,
    job_id: UUID,
    reason: str,
) -> bool:
    """Mark a CLAIMED job ``failed`` with the runner-supplied reason.

    Kind-agnostic: any job a runner cannot execute fails the same way.
    Returns False when the job does not exist for this tenant (-> 404), and
    raises :class:`JobNotClaimedError` when it exists but is not in
    ``'claimed'`` status (-> 409): a runner may only fail a job it holds a
    live claim on, so a requeued/abandoned/already-terminal job is never
    re-terminated. The ``reason`` is stored in ``result`` (the job is
    terminal; no memory row is produced). The ``FOR UPDATE`` lock keeps the
    status check and the flip atomic against a concurrent post.
    """
    status_row = (
        await session.execute(
            text(
                """
                SELECT status FROM coord.memory_jobs
                WHERE tenant_id = :tenant_id AND job_id = :job_id
                FOR UPDATE
                """
            ),
            {"tenant_id": tenant_id, "job_id": job_id},
        )
    ).scalar_one_or_none()
    if status_row is None:
        return False
    if str(status_row) != "claimed":
        raise JobNotClaimedError(str(status_row))
    await _finish_job(
        session,
        tenant_id,
        job_id,
        status="failed",
        result={"failure": reason},
        now=datetime.now(UTC),
    )
    return True


async def _finish_job(
    session: AsyncSession,
    tenant_id: UUID,
    job_id: UUID,
    *,
    status: str,
    result: dict[str, Any],
    now: datetime,
) -> None:
    """Flip a job terminal (``done`` / ``failed``) with its result payload."""
    await session.execute(
        text(
            """
            UPDATE coord.memory_jobs
            SET status = :status,
                finished_at = CAST(:now AS timestamptz),
                result = CAST(:result AS jsonb)
            WHERE tenant_id = :tenant_id AND job_id = :job_id
            """
        ),
        {
            "tenant_id": tenant_id,
            "job_id": job_id,
            "status": status,
            "now": now,
            "result": json.dumps(result),
        },
    )


async def reap_stale_claims(session: AsyncSession, *, now: datetime) -> dict[str, int]:
    """Requeue (or fail) claims a dead runner never finished.

    Kind-agnostic — one reaper for the whole queue. Any ``claimed`` job
    whose ``claimed_at`` is older than :data:`JOB_CLAIM_STALE_MINUTES` has
    its ``attempt`` bumped and is returned to ``pending`` — unless that
    pushes ``attempt`` past :data:`JOB_MAX_ATTEMPTS`, in which case it is
    abandoned (``failed``). ``SKIP LOCKED`` so a live claim being finished
    right now is never disturbed. Returns ``{"requeued": n, "failed": m}``.
    """
    rows = await session.execute(
        text(
            """
            WITH stale AS (
                SELECT job_id
                FROM coord.memory_jobs
                WHERE status = 'claimed'
                  AND claimed_at
                      < CAST(:now AS timestamptz)
                        - make_interval(mins => :stale_minutes)
                FOR UPDATE SKIP LOCKED
            )
            UPDATE coord.memory_jobs j
            SET attempt = j.attempt + 1,
                status = CASE
                    WHEN j.attempt + 1 > :max_attempts THEN 'failed'
                    ELSE 'pending'
                END,
                claimed_by = NULL,
                claimed_at = NULL,
                finished_at = CASE
                    WHEN j.attempt + 1 > :max_attempts
                    THEN CAST(:now AS timestamptz)
                    ELSE j.finished_at
                END,
                result = CASE
                    WHEN j.attempt + 1 > :max_attempts
                    THEN jsonb_build_object(
                        'failure',
                        'abandoned after ' || (j.attempt + 1) || ' attempts'
                    )
                    ELSE j.result
                END
            FROM stale
            WHERE j.job_id = stale.job_id
            RETURNING j.status
            """
        ),
        {
            "now": now,
            "stale_minutes": JOB_CLAIM_STALE_MINUTES,
            "max_attempts": JOB_MAX_ATTEMPTS,
        },
    )
    requeued = 0
    failed = 0
    for r in rows:
        if r.status == "failed":
            failed += 1
        else:
            requeued += 1
    if requeued or failed:
        logger.info("memory_job_reap_completed", requeued=requeued, failed=failed)
    return {"requeued": requeued, "failed": failed}


async def job_counts(
    session: AsyncSession, tenant_id: UUID, *, kind: str
) -> dict[str, int]:
    """Per-status job counts for one tenant + kind (backlog visibility)."""
    rows = await session.execute(
        text(
            """
            SELECT status, count(*) AS n
            FROM coord.memory_jobs
            WHERE tenant_id = :tenant_id AND kind = :kind
            GROUP BY status
            """
        ),
        {"tenant_id": tenant_id, "kind": kind},
    )
    counts = {"pending": 0, "claimed": 0, "done": 0, "failed": 0}
    for r in rows:
        counts[str(r.status)] = int(r.n)
    return counts
