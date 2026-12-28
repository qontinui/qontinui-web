"""Redact the memories that were stored before a redaction rule existed.

:func:`sweep_page` reads one page of a tenant and, when told how many matching
rows to expect, rewrites them. A rewrite cannot be undone, and it has to keep
the data made from the text in step:

* ``content_hash`` is recomputed. The old one would let someone test guesses of
  a short password.
* ``embedding`` is cleared when the content changed. The reindex job queues such
  rows, except ``session`` ones, for a runner to embed again.
* ``memory_jobs`` holds copies of the text and is redacted too. A **claimed** job
  is left, with every row it targets: its runner has the old text, and the
  vector it sends back would land on the rewritten row.
* Two live rows can become equal, which ``uq_memory_records_tenant_content_hash_live``
  forbids. One then supersedes the other (:func:`_survivor`) and takes over
  its anchors.

Otherwise ``superseded_by``, ``consolidated_from``, ``source`` and ``anchors`` stay
as they are. The bridge finds its rows by ``source.memory_name``, so a changed name would
make it import them again. Matches in ``source``, ``anchors`` and
``coord.memories_latest``, which coord owns, are only counted.

No text or matched value leaves this module: callers get counts, ids and lines.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any, cast
from uuid import UUID

from sqlalchemy import CursorResult, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.driver_errors import violated_constraint
from app.schemas.memory_redaction_sweep import (
    CopyCounts,
    JobCounts,
    MatchCounts,
    MatchedRow,
    MemoryRowState,
    RedactionSweepResponse,
    RowStateCounts,
    SweepApplied,
    UnresolvedPair,
)
from app.services import memory_store as store
from app.services.memory_redaction import SecretHit, locate_secrets, redact_text
from app.services.secret_shape import secret_shape

_MAX_LINES = 20
_NIL = UUID(int=0)
_LIVE_CONTENT_INDEX = "uq_memory_records_tenant_content_hash_live"

#: Redacting redacted text can hide a little more where two markers touch. The
#: rewrite repeats until nothing changes, so that a second sweep finds nothing.
_MAX_PASSES = 5


class RowCountChanged(Exception):
    """The page does not hold the number of matching rows the caller expects."""

    def __init__(self, *, found: int, expected: int) -> None:
        super().__init__(f"found {found} matching rows, expected {expected}")
        self.found = found
        self.expected = expected


@dataclass(frozen=True)
class _Page:
    """The ids after ``after``, up to and including ``last`` if there is one."""

    tenant_id: UUID
    after: UUID
    last: UUID | None

    @property
    def params(self) -> dict[str, Any]:
        return {"tenant_id": self.tenant_id, "after": self.after, "last": self.last}


def _in_page(column: str) -> str:
    return (
        f"tenant_id = :tenant_id AND {column} > :after "
        f"AND (CAST(:last AS uuid) IS NULL OR {column} <= CAST(:last AS uuid))"
    )


async def sweep_page(
    session: AsyncSession,
    tenant_id: UUID,
    *,
    limit: int,
    after: UUID | None,
    expect_rows: int | None,
    visibility: store.ScopeVisibility,
) -> tuple[RedactionSweepResponse, UUID | None]:
    """Count the matches on one page, and rewrite them if ``expect_rows`` is given.

    Also returns the id the next page starts after. That can be the id of a row
    the caller may not read, so it is not in the response.

    Raises :class:`RowCountChanged`, before any write, when the page holds
    another number of matching rows. The caller commits.
    """
    page = await _page(session, tenant_id, limit=limit, after=after or _NIL)
    memories = await _read(
        session,
        page,
        f"""
        SELECT memory_id, scope, scope_ref, title, content,
               CAST(source AS text) AS source, CAST(anchors AS text) AS anchors,
               NOT ({store._not_lifecycle_held()}) AS held,
               CASE WHEN is_tombstone THEN 'deleted'
                    WHEN superseded_by IS NOT NULL THEN 'superseded'
                    WHEN valid_until <= now() THEN 'expired'
                    ELSE 'live'
               END AS state
          FROM coord.memory_records WHERE {_in_page("memory_id")}
         ORDER BY memory_id
        """,
    )
    jobs = await _read(
        session,
        page,
        f"""
        SELECT job_id, status, CAST(input_texts AS text) AS input_texts,
               CAST(result AS text) AS result
          FROM coord.memory_jobs WHERE {_in_page("job_id")}
        """,
    )
    links = await _read(
        session,
        page,
        f"""
        SELECT link_id, description
          FROM coord.memory_links
         WHERE {_in_page("link_id")} AND description IS NOT NULL
        """,
    )
    latest = await _read(
        session,
        page,
        f"""
        SELECT name, description, content
          FROM coord.memories_latest WHERE {_in_page("memory_id")}
        """,
    )
    found = await asyncio.to_thread(_count, memories, jobs, links, latest, visibility)
    response = found.response
    if expect_rows is None:
        return response, page.last
    if response.rows_matched != expect_rows:
        raise RowCountChanged(found=response.rows_matched, expected=expect_rows)
    response.apply = True
    response.applied = await _apply(session, tenant_id, found, visibility)
    return response, page.last


async def _page(
    session: AsyncSession, tenant_id: UUID, *, limit: int, after: UUID
) -> _Page:
    """The page that starts after ``after``.

    One id range covers all four tables. It ends where the first of them has
    given ``limit`` rows, and it is open-ended when none has that many.
    """
    ends = " UNION ALL ".join(
        f"""
        (SELECT {column} AS id FROM {table}
          WHERE tenant_id = :tenant_id AND {column} > :after
          ORDER BY {column} OFFSET :skip LIMIT 1)
        """
        for table, column in (
            ("coord.memory_records", "memory_id"),
            ("coord.memory_jobs", "job_id"),
            ("coord.memory_links", "link_id"),
            ("coord.memories_latest", "memory_id"),
        )
    )
    last = await session.scalar(
        text(f"SELECT id FROM ({ends}) AS ends ORDER BY id LIMIT 1"),
        {"tenant_id": tenant_id, "after": after, "skip": limit - 1},
    )
    return _Page(tenant_id, after, None if last is None else UUID(str(last)))


async def _read(session: AsyncSession, page: _Page, sql: str) -> Sequence[Any]:
    return (await session.execute(text(sql), page.params)).all()


# --- Counting ---------------------------------------------------------------


@dataclass(frozen=True)
class _Found:
    response: RedactionSweepResponse
    memory_ids: list[UUID]
    job_ids: list[UUID]
    links: dict[UUID, str]


def _count(
    memories: Sequence[Any],
    jobs: Sequence[Any],
    links: Sequence[Any],
    latest: Sequence[Any],
    visibility: store.ScopeVisibility,
) -> _Found:
    states: tuple[MemoryRowState, ...] = ("live", "superseded", "expired", "deleted")
    by_state = {state: RowStateCounts() for state in states}
    source, anchors, link_counts, latest_counts = (CopyCounts() for _ in range(4))
    job_counts = JobCounts()
    rows: list[MatchedRow] = []
    json_rows: list[UUID] = []
    memory_ids: list[UUID] = []
    for r in memories:
        hidden = visibility.hides(r.scope, r.scope_ref)
        in_source = _add(source, locate_secrets(r.source))
        in_anchors = _add(anchors, locate_secrets(r.anchors))
        if (in_source or in_anchors) and not hidden:
            json_rows.append(r.memory_id)
        counts = by_state[r.state]
        counts.rows_read += 1
        in_title, in_content = locate_secrets(r.title), locate_secrets(r.content)
        if not in_title and not in_content:
            continue
        memory_ids.append(r.memory_id)
        counts.rows_matched += 1
        counts.held_rows_matched += r.held
        _tally(counts.matches, (*in_title, *in_content))
        if not hidden:
            lines = {0} if in_title else set()
            lines.update(hit.line for hit in in_content)
            rows.append(
                MatchedRow(
                    memory_id=r.memory_id,
                    state=r.state,
                    held=r.held,
                    lines=sorted(lines)[:_MAX_LINES],
                )
            )
    job_ids: list[UUID] = []
    for r in jobs:
        copies = (*_strings(_json(r.input_texts)), *_strings(_json(r.result)))
        if _add(job_counts, [hit for copy in copies for hit in locate_secrets(copy)]):
            job_ids.append(r.job_id)
            job_counts.claimed_matched += r.status == "claimed"
    matched_links = {
        r.link_id: r.description
        for r in links
        if _add(link_counts, locate_secrets(r.description))
    }
    for r in latest:
        fields = (r.name, r.description or "", r.content)
        _add(latest_counts, [hit for f in fields for hit in locate_secrets(f)])
    return _Found(
        response=RedactionSweepResponse(
            apply=False,
            next_after=None,
            rows_matched=len(memory_ids),
            rows_hidden=len(memory_ids) - len(rows),
            by_state=by_state,
            rows=rows,
            source=source,
            anchors=anchors,
            source_or_anchor_rows=json_rows,
            jobs=job_counts,
            links=link_counts,
            memories_latest=latest_counts,
            applied=None,
        ),
        memory_ids=memory_ids,
        job_ids=job_ids,
        links=matched_links,
    )


def _add(counts: CopyCounts, hits: Sequence[SecretHit]) -> bool:
    """Count one item with ``hits``; whether it had any."""
    counts.read += 1
    counts.matched += bool(hits)
    _tally(counts.matches, hits)
    return bool(hits)


def _tally(matches: MatchCounts, hits: Iterable[SecretHit]) -> None:
    for hit in hits:
        shapes = matches.setdefault(hit.cls, {})
        shape = secret_shape(hit.value)
        shapes[shape] = shapes.get(shape, 0) + 1


def _json(raw: str | None) -> Any:
    return None if raw is None else json.loads(raw)


def _strings(value: Any) -> Iterable[str]:
    """Every string in a JSON value, keys left out."""
    if isinstance(value, str):
        yield value
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)
    elif isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)


# --- Rewriting --------------------------------------------------------------


def _redact(value: str) -> str:
    for _ in range(_MAX_PASSES):
        result = redact_text(value)
        if not result.redacted:
            break
        value = result.text
    return value


def _redact_json(value: Any) -> Any:
    if isinstance(value, str):
        return _redact(value)
    if isinstance(value, list):
        return [_redact_json(item) for item in value]
    if isinstance(value, dict):
        return {key: _redact_json(item) for key, item in value.items()}
    return value


async def _apply(
    session: AsyncSession,
    tenant_id: UUID,
    found: _Found,
    visibility: store.ScopeVisibility,
) -> SweepApplied:
    applied = SweepApplied()
    # Jobs before memories: the order a runner's result locks them in.
    claimed = await _rewrite_jobs(session, tenant_id, found, applied)
    rows = (
        await session.execute(
            text(
                f"""
                SELECT memory_id, CAST(anchors AS text) AS anchors,
                       scope, scope_ref, title, content, content_hash,
                       created_at, NOT ({store._not_lifecycle_held()}) AS held,
                       ({store._live_dedup_predicate()}) AS live
                  FROM coord.memory_records
                 WHERE tenant_id = :tenant_id
                   AND memory_id = ANY(CAST(:ids AS uuid[]))
                 ORDER BY memory_id
                   FOR UPDATE
                """
            ),
            {"tenant_id": tenant_id, "ids": [str(i) for i in found.memory_ids]},
        )
    ).all()
    # Of two rows that cannot merge, the second keeps its secret. Locked in id
    # order, but rewritten with those everyone can read first.
    rows = sorted(rows, key=lambda r: r.scope != "tenant")
    # Redacted from the text just locked, not from the text counted above, so
    # an edit made in between is kept.
    texts = await asyncio.to_thread(
        lambda: [(_redact(r.title), _redact(r.content)) for r in rows]
    )
    for row, (title, content) in zip(rows, texts, strict=True):
        if (title, content) == (row.title, row.content):
            continue
        if row.memory_id in claimed:
            applied.rows_skipped_claimed += 1
            continue
        try:
            async with session.begin_nested():
                await _rewrite_memory(
                    session, tenant_id, row, title, content, applied, visibility
                )
        except IntegrityError as exc:
            if violated_constraint(exc) != _LIVE_CONTENT_INDEX:
                raise
            # A write that was not committed when the twin was looked for has
            # taken the new content. The next run finds that twin.
            applied.rows_contended += 1
    for link_id, description in found.links.items():
        new = await asyncio.to_thread(_redact, description)
        applied.links_rewritten += await _execute(
            session,
            """
            UPDATE coord.memory_links SET description = :new
             WHERE tenant_id = :tenant_id AND link_id = :link_id
               AND description = :old
            """,
            {
                "tenant_id": tenant_id,
                "link_id": link_id,
                "old": description,
                "new": new,
            },
        )
    return applied


async def _rewrite_jobs(
    session: AsyncSession, tenant_id: UUID, found: _Found, applied: SweepApplied
) -> set[UUID]:
    """Redact the jobs of the page; the rows that claimed jobs target.

    Also the pending jobs from outside the page that target its rows: one
    claimed after this commit would send back a vector of the old text. The row
    locks keep a runner from claiming any of them until then.
    """
    jobs = (
        await session.execute(
            text(
                """
                SELECT job_id, kind, status, target_ids,
                       CAST(input_texts AS text) AS input_texts,
                       CAST(result AS text) AS result
                  FROM coord.memory_jobs
                 WHERE tenant_id = :tenant_id
                   AND (job_id = ANY(CAST(:job_ids AS uuid[]))
                        OR (status IN ('pending', 'claimed')
                            AND target_ids && CAST(:memory_ids AS uuid[])))
                 ORDER BY job_id
                   FOR UPDATE
                """
            ),
            {
                "tenant_id": tenant_id,
                "job_ids": [str(i) for i in found.job_ids],
                "memory_ids": [str(i) for i in found.memory_ids],
            },
        )
    ).all()
    claimed: set[UUID] = set()
    for job in jobs:
        targets = [UUID(str(t)) for t in job.target_ids]
        if job.status == "claimed":
            claimed.update(targets)
            continue
        old_inputs, old_result = _json(job.input_texts), _json(job.result)
        inputs, result = await asyncio.to_thread(_redact_json, [old_inputs, old_result])
        if [inputs, result] == [old_inputs, old_result]:
            continue
        applied.jobs_rewritten += await _execute(
            session,
            """
            UPDATE coord.memory_jobs
               SET input_texts = CAST(:inputs AS jsonb),
                   result = CAST(:result AS jsonb)
             WHERE tenant_id = :tenant_id AND job_id = :job_id
            """,
            {
                "tenant_id": tenant_id,
                "job_id": job.job_id,
                "inputs": json.dumps(inputs),
                "result": None if result is None else json.dumps(result),
            },
        )
        if job.kind == "embedding" and job.status == "done":
            # A job queued from the old text while an earlier sweep ran can put
            # its vector on a row that sweep rewrote. Nothing else would show
            # it: the row itself has no match any more.
            changed = [
                str(target)
                for target, old, new in zip(targets, old_inputs, inputs, strict=False)
                if old != new
            ]
            applied.vectors_cleared += await _execute(
                session,
                """
                UPDATE coord.memory_records
                   SET embedding = NULL, embedding_model = NULL, updated_at = now()
                 WHERE tenant_id = :tenant_id AND embedding IS NOT NULL
                   AND memory_id = ANY(CAST(:ids AS uuid[]))
                """,
                {"tenant_id": tenant_id, "ids": changed},
            )
    return claimed


async def _rewrite_memory(
    session: AsyncSession,
    tenant_id: UUID,
    row: Any,
    title: str,
    content: str,
    applied: SweepApplied,
    visibility: store.ScopeVisibility,
) -> None:
    """Write ``title`` and ``content`` to ``row``, which the caller has locked."""
    new_hash = store._content_hash(content)
    twin = None
    if row.live and new_hash != row.content_hash:
        twin = (
            await session.execute(
                text(
                    f"""
                    SELECT memory_id, scope, scope_ref, created_at,
                           CAST(anchors AS text) AS anchors,
                           NOT ({store._not_lifecycle_held()}) AS held
                      FROM coord.memory_records
                     WHERE tenant_id = :tenant_id AND content_hash = :hash
                       AND memory_id <> :memory_id
                       AND {store._live_dedup_predicate()}
                       FOR UPDATE
                    """
                ),
                {
                    "tenant_id": tenant_id,
                    "hash": new_hash,
                    "memory_id": row.memory_id,
                },
            )
        ).one_or_none()
    superseded_by = None
    if twin is not None:
        survivor = _survivor(row, twin)
        if survivor is None:
            applied.rows_unresolved += 1
            if not any(visibility.hides(r.scope, r.scope_ref) for r in (row, twin)):
                applied.unresolved.append(
                    UnresolvedPair(memory_id=row.memory_id, twin_id=twin.memory_id)
                )
            return
        if survivor is twin:
            superseded_by = twin.memory_id
            await _take_over_anchors(
                session, tenant_id, survivor=twin.memory_id, loser=row.memory_id
            )
        else:
            await _take_over_anchors(
                session, tenant_id, survivor=row.memory_id, loser=twin.memory_id
            )
            # First, because the index allows one live row with this content.
            await store.mark_superseded(
                session,
                tenant_id=tenant_id,
                old_memory_id=twin.memory_id,
                new_memory_id=row.memory_id,
            )
    params = {
        "tenant_id": tenant_id,
        "memory_id": row.memory_id,
        "old_hash": row.content_hash,
        "title": title,
        "content": content,
        "new_hash": new_hash,
    }
    supersede, guard = "", ""
    if superseded_by is not None:
        supersede = ", superseded_by = :survivor_id, valid_until = now()"
        guard = f"AND {store._supersede_target_is_safe(target='survivor_id')}"
        params["survivor_id"] = superseded_by
    # Without an alias, as `_supersede_target_is_safe` requires.
    written = await _execute(
        session,
        f"""
        UPDATE coord.memory_records
           SET title = :title, content = :content, content_hash = :new_hash,
               embedding = CASE WHEN content = :content THEN embedding END,
               embedding_model =
                   CASE WHEN content = :content THEN embedding_model END,
               updated_at = now(){supersede}
         WHERE tenant_id = :tenant_id AND memory_id = :memory_id
           AND content_hash = :old_hash {guard}
        """,
        params,
    )
    if written != 1:
        # The row and its twin are locked, so this is a defect. Raising undoes
        # the page, and with it a twin already superseded.
        raise RuntimeError(f"memory {row.memory_id} changed under its lock")
    applied.rows_rewritten += 1
    applied.rows_merged += twin is not None


async def _take_over_anchors(
    session: AsyncSession, tenant_id: UUID, *, survivor: UUID, loser: UUID
) -> None:
    """Add the anchors of ``loser`` to ``survivor``, as a deduplicated write does:
    anchored search leaves out superseded rows."""
    await _execute(
        session,
        """
        UPDATE coord.memory_records AS kept
           SET anchors = (SELECT jsonb_agg(DISTINCT elem ORDER BY elem)
                            FROM jsonb_array_elements(kept.anchors || gone.anchors)
                              AS elem),
               updated_at = now()
          FROM coord.memory_records AS gone
         WHERE kept.tenant_id = :tenant_id AND kept.memory_id = :survivor
           AND gone.tenant_id = :tenant_id AND gone.memory_id = :loser
           AND gone.anchors <> '[]'::jsonb
        """,
        {"tenant_id": tenant_id, "survivor": survivor, "loser": loser},
    )


def _survivor(row: Any, twin: Any) -> Any | None:
    """Which of two live rows with equal content stays live, or None.

    None when a merge would hide a memory from its owner (two private rows of
    different owners), end one of two holds, or drop a private row's anchors:
    the tenant's row may not take them over, because everyone can read it.
    """
    private = row.scope != "tenant" and twin.scope != "tenant"
    if private and _owner(row) != _owner(twin):
        return None
    if row.held and twin.held:
        return None
    kept, gone = sorted(
        (row, twin), key=lambda r: (r.scope != "tenant", not r.held, r.created_at)
    )
    if gone.scope != kept.scope:
        shared = json.loads(kept.anchors)
        if any(anchor not in shared for anchor in json.loads(gone.anchors)):
            return None
    return kept


def _owner(row: Any) -> tuple[str, str]:
    return row.scope, (row.scope_ref or "").lower()


async def _execute(session: AsyncSession, sql: str, params: dict[str, Any]) -> int:
    result = await session.execute(text(sql), params)
    return cast("CursorResult[Any]", result).rowcount
