"""The memory write pipeline.

Calls the store as ``store.X``, so a test that patches the store intercepts it.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.driver_errors import violated_constraint
from app.schemas.memory import (
    MAX_ANCHORS_PER_RECORD,
    MemoryRecordIn,
    WriteRecordResult,
    WriteRecordsRequest,
    WriteRecordsResponse,
)
from app.services import memory_store as store
from app.services.memory_principal import MemoryPrincipal
from app.services.memory_redaction import log_redactions, redact_text

logger = structlog.get_logger(__name__)

#: The two FK constraints ``provfacets_01`` creates on
#: ``coord.memory_records``. Postgres derives these names from
#: ``<table>_<column>_fkey``, so they are stable for as long as that
#: migration spells the columns ``user_id`` / ``device_id``. Matched by
#: NAME rather than by SQLSTATE alone because a 23503 from some OTHER
#: foreign key on this table (``superseded_by``, say) is a real bug and
#: must keep surfacing as a 500 — degrading it to "write it unattributed"
#: would silently swallow it.
_USER_FK_CONSTRAINT = "memory_records_user_id_fkey"

_DEVICE_FK_CONSTRAINT = "memory_records_device_id_fkey"

#: The two a write degrades on. Postgres reports one violated constraint per
#: error, so :func:`_violated_provenance_fk` names at most one of them.
_PROVENANCE_FK_CONSTRAINTS = (_USER_FK_CONSTRAINT, _DEVICE_FK_CONSTRAINT)


def _is_provenance_fk_violation(exc: IntegrityError) -> bool:
    """Is this the FK on one of the two provenance columns, and only that?

    Read from the constraint name the driver's error carries
    (:func:`app.db.driver_errors.violated_constraint`), never from its text,
    which the app's engines withhold. The names are checked explicitly, so
    any other integrity error — including a foreign-key violation on a
    different column — falls through and still raises.
    """
    return _violated_provenance_fk(exc) is not None


def _violated_provenance_fk(exc: IntegrityError) -> str | None:
    """Which provenance FK constraint this error names, or ``None``.

    The name-returning half of :func:`_is_provenance_fk_violation`, split
    out so the degrade path can say WHICH column dangled. That is the
    device arm's diagnosis: :func:`_existing_provenance` deliberately does
    not resolve ``device_id`` (web's read boundary is closed against
    coord's schema), so the insert side is where a dangling device id
    becomes visible — and it is visible for every arm, not just the
    coord-service one.
    """
    constraint = violated_constraint(exc)
    return constraint if constraint in _PROVENANCE_FK_CONSTRAINTS else None


async def _write_degrading_dangling_provenance[T](
    db: AsyncSession,
    principal: MemoryPrincipal,
    write: Callable[[UUID | None, UUID | None], Awaitable[T]],
) -> T:
    """Run ``write(user_id, device_id)``; on a dangling FK, drop only that facet.

    This is the INSERT-side half of the same guarantee ``provfacets_01``'s
    ``ON DELETE SET NULL`` gives on the DELETE side: **a write is never
    rejected for its provenance** — "a memory that fails to save is worse
    than one that is coarsely scoped" (plan
    ``2026-08-06-user-and-device-facets-on-memories-and-findings`` §4.1
    item 3). ``SET NULL`` governs what happens to rows that are ALREADY
    stored when a parent disappears; it does nothing for a write arriving
    with an id whose parent has already gone.

    Why a fallback rather than one more existence lookup. Every
    provenance id on every arm is ultimately a claim about a row some
    other service owns, so no pre-check can be more than a prediction:
    :func:`_existing_provenance` resolves the coord-service arm's
    ``user_id`` and is still a TOCTOU window, and extending it to the
    DEVICE column would either breach web's closed read boundary against
    ``coord.*`` or put a coord HTTP round trip on the fleet's hottest
    write path. This closes the window exactly, for **every** arm and
    both columns at once, and costs nothing when the ids resolve — which
    is the steady state.

    **The degradation is NARROW: only the facet that actually dangled is
    dropped.** Postgres names the violated constraint in the error, and
    :func:`_violated_provenance_fk` reads it straight off that error
    — so identifying the bad column costs no extra round trip,
    and there is no reason to discard a good id alongside a bad one. A
    coord-service token carrying a live ``user_id`` and a device that was
    reaped keeps its user attribution; only the device goes to NULL.

    If BOTH ids dangle, the narrowed retry violates the other constraint
    in turn — Postgres reports one per error — and the third and last
    attempt writes the record fully unattributed. So the sequence is at
    most: claimed, narrowed, bare; and it stops at the first one that
    lands.

    What is degraded is the REQUEST's provenance, not one row's.
    Provenance is request-level — one verified principal per call — so
    each retry re-runs the whole ``write``: on the batch path that is
    every record in the request, not only the record whose id dangled
    (the savepoint rolled the statement back). Coarser attribution for
    the whole call is the intended fail-soft state; a rejected write is
    not.

    The cost when the ids resolve is one ``SAVEPOINT`` / ``RELEASE`` pair
    on the connection the request already holds. That is deliberate and
    it is the whole price: without the savepoint the first failed
    statement poisons the request's transaction and there is nothing left
    to retry into.

    Anything that is not a provenance FK violation is re-raised untouched,
    so this narrows the blast radius of exactly one failure mode and hides
    no other.
    """
    if principal.user_id is None and principal.device_id is None:
        # Nothing to dangle — skip the savepoint entirely so the
        # unattributed callers (the bridge job, a coord-service token
        # before coord mints the claim) pay nothing at all.
        return await write(None, None)

    try:
        async with db.begin_nested():
            return await write(principal.user_id, principal.device_id)
    except IntegrityError as exc:
        constraint = _violated_provenance_fk(exc)
        if constraint is None:
            raise
        _log_provenance_degraded(exc, constraint, principal)

    # Drop ONLY the column the constraint named. `constraint` is one of
    # the two by construction, so exactly one of these is cleared and the
    # other survives.
    user_id = None if constraint == _USER_FK_CONSTRAINT else principal.user_id
    device_id = None if constraint == _DEVICE_FK_CONSTRAINT else principal.device_id

    if user_id is None and device_id is None:
        # The dangling column was the only one claimed; the narrowed
        # write and the bare write are the same statement, so do not pay
        # for a savepoint to run it twice.
        return await write(None, None)

    try:
        async with db.begin_nested():
            return await write(user_id, device_id)
    except IntegrityError as exc:
        second = _violated_provenance_fk(exc)
        if second is None:
            raise
        _log_provenance_degraded(exc, second, principal, both=True)

    return await write(None, None)


def _log_provenance_degraded(
    exc: IntegrityError,
    constraint: str,
    principal: MemoryPrincipal,
    *,
    both: bool = False,
) -> None:
    """One warning per degraded facet, naming the constraint that fired."""
    logger.warning(
        "memory_provenance_fk_violation_degraded",
        error=str(exc.orig) if exc.orig is not None else str(exc),
        constraint=constraint,
        degraded_column=(
            "user_id" if constraint == _USER_FK_CONSTRAINT else "device_id"
        ),
        both_facets_dangled=both,
        claimed_user_id=str(principal.user_id) if principal.user_id else None,
        claimed_device_id=(str(principal.device_id) if principal.device_id else None),
        actor=principal.actor,
        note=(
            "a provenance id named no referenced row at INSERT time (the row "
            "was removed between resolution and the write, or this arm "
            "asserts ids it does not resolve); re-writing the record with "
            "that facet NULL rather than failing it. `degraded_column` is "
            "the one dropped; the other is kept unless it dangles too."
        ),
    )


@dataclass(frozen=True)
class QuotaExceeded:
    """The batch would exceed the tenant's quota; nothing was written."""

    used_bytes: int
    quota_bytes: int
    used_rows: int
    quota_rows: int


async def write_batch(
    db: AsyncSession,
    principal: MemoryPrincipal,
    payload: WriteRecordsRequest,
    visibility: store.ScopeVisibility,
) -> WriteRecordsResponse | QuotaExceeded:
    """Write one batch: redact, hash, check the quota, insert, link.

    ``payload`` carries the RESOLVED agent ``scope_ref`` of every record.
    Every dedupe lookup and insert below passes ``visibility``; each raises
    ``store.DedupAgainstWithheldScope`` on a collision with a row it hides,
    which the caller maps to a 409.
    """

    # 1. Redact (server-side pass; log counts only, never the secrets).
    redaction_counts: dict[str, int] = {}
    titles: list[str] = []
    contents: list[str] = []
    for rec in payload.records:
        rt = redact_text(rec.title)
        rc = redact_text(rec.content)
        titles.append(rt.text)
        contents.append(rc.text)
        for counts in (rt.counts, rc.counts):
            for cls, n in counts.items():
                redaction_counts[cls] = redaction_counts.get(cls, 0) + n
    log_redactions("memory_write", redaction_counts)

    # 2. Hash the stored (post-redaction) contents.
    hashes = [store._content_hash(c) for c in contents]

    # 3. Quota — enforced BEFORE insert, counting only the genuinely new
    # unique contents in this batch.
    already_stored = await store.existing_hashes(db, principal.tenant_id, hashes)
    new_by_hash: dict[str, str] = {}
    for content, h in zip(contents, hashes, strict=True):
        if h not in already_stored and h not in new_by_hash:
            new_by_hash[h] = content
    incoming_rows = len(new_by_hash)
    incoming_bytes = sum(len(c.encode("utf-8")) for c in new_by_hash.values())

    usage = await store.get_usage(db, principal.tenant_id)
    if (
        usage.bytes + incoming_bytes > usage.quota_bytes
        or usage.row_count + incoming_rows > usage.quota_rows
    ):
        logger.warning(
            "memory_quota_exceeded",
            tenant_id=str(principal.tenant_id),
            used_bytes=usage.bytes,
            quota_bytes=usage.quota_bytes,
            used_rows=usage.row_count,
            quota_rows=usage.quota_rows,
            incoming_bytes=incoming_bytes,
            incoming_rows=incoming_rows,
        )
        return QuotaExceeded(
            used_bytes=usage.bytes,
            quota_bytes=usage.quota_bytes,
            used_rows=usage.row_count,
            quota_rows=usage.quota_rows,
        )

    # 4. Insert every genuinely-new unique content in ONE set-based
    # statement (dedup via the live-row partial-index ON CONFLICT).
    # Intra-batch duplicates were collapsed in step 3 to their FIRST
    # occurrence — that record's scope/kind/title/importance/source AND
    # its embedding win; later occurrences report ``deduped=True`` onto
    # the same row.
    first_index: dict[str, int] = {}
    for i, h in enumerate(hashes):
        first_index.setdefault(h, i)

    # ANCHORS ARE UNIONED ACROSS EVERY OCCURRENCE of a hash, not taken
    # from the first one. Every OTHER column still comes from the first
    # occurrence — that is the long-standing rule and it is unchanged —
    # but anchors are the one field where "first wins" is data loss:
    # two records with identical content are two writers making the same
    # claim, and the second naming its ground truth does not make the
    # first's naming wrong. Taking only ``records[first_index[h]].anchors``
    # dropped the anchor outright whenever the anchored occurrence was not
    # the first, which is the same silent-loss direction the store's own
    # ON CONFLICT union and its intra-batch collapse both exist to
    # prevent — and it defeated them from one layer above, before either
    # could see the anchor. The union here is what makes the store's
    # docstring parity ("later occurrences contribute only their
    # ANCHORS") actually true of the caller.
    #
    # ...but the union MUST be re-capped, because it crosses records and
    # ``MAX_ANCHORS_PER_RECORD`` does not. That cap is enforced on the
    # pydantic request model, i.e. per INCOMING RECORD; nothing below
    # here re-checks it (``MemoryRecordInsert.anchors`` is a bare
    # ``list[dict]``, ``insert_records_batch`` binds it verbatim, and the
    # column carries no length CHECK). So a single request of
    # ``MAX_RECORDS_PER_REQUEST`` identical-content records, each with a
    # full and DISTINCT set of 16 legal anchors, unions to 1600 on one
    # row with every record passing its own 422 — and at zero quota cost,
    # since none of them creates a row.
    #
    # The cap's reason is not tidiness: the array is read whole with its
    # record and RE-RESOLVED BY THE WATCHER EVERY TICK, so its length is
    # a per-tick fan-out of GitHub/twin reads for that one row. 1600
    # anchors is 1600 resolver reads per tick, forever.
    #
    # Truncation rather than rejection, at this layer: every record in
    # such a request is individually legal, so there is nothing honest to
    # 422 about — and silently keeping the first N matches the
    # "first occurrence wins every other column" rule this function
    # already applies right above. The drop is logged (counts only) the
    # same way dropped graph links are, so it is lossy but never silent
    # to an operator.
    anchors_by_hash: dict[str, list[dict[str, Any]]] = {}
    truncated_anchors = 0
    for i, h in enumerate(hashes):
        bucket = anchors_by_hash.setdefault(h, [])
        for anchor in payload.records[i].anchors:
            dumped = anchor.model_dump(mode="json")
            if dumped in bucket:
                continue
            if len(bucket) >= MAX_ANCHORS_PER_RECORD:
                truncated_anchors += 1
                continue
            bucket.append(dumped)
    if truncated_anchors:
        logger.info(
            "memory_anchors_truncated",
            tenant_id=str(principal.tenant_id),
            dropped=truncated_anchors,
            cap=MAX_ANCHORS_PER_RECORD,
        )

    # ANCHOR-BEARING known duplicates go through the batch statement TOO,
    # even though step 3 established their content already exists live.
    # This is the entire mechanism of the plan's Phase 6 backfill:
    # "anchors are added when a record is next written". Skipping them
    # here — which is what this endpoint did before anchors existed,
    # because a known duplicate had literally nothing to contribute —
    # would send them down the ``find_by_hash`` short-circuit in step 5,
    # the write would never reach Postgres, and the ON CONFLICT merge
    # that Phase 6 depends on would never fire. They cost no quota: they
    # create no row, so ``incoming_rows``/``incoming_bytes`` above stay
    # correct.
    #
    # The predicate keys on the UNION, not on the first occurrence: an
    # anchor arriving on a later duplicate of an already-stored hash has
    # to be able to pull that hash into the batch, or the backfill it was
    # written to perform never reaches Postgres at all.
    write_hashes = list(new_by_hash)
    write_hashes.extend(
        h for h in dict.fromkeys(hashes) if h in already_stored and anchors_by_hash[h]
    )
    batch_items = [
        store.MemoryRecordInsert(
            scope=payload.records[first_index[h]].scope,
            scope_ref=payload.records[first_index[h]].scope_ref,
            kind=payload.records[first_index[h]].kind,
            title=titles[first_index[h]],
            content=contents[first_index[h]],
            content_hash=h,
            embedding=payload.records[first_index[h]].embedding,
            embedding_model=payload.records[first_index[h]].embedding_model,
            importance=payload.records[first_index[h]].importance,
            source=payload.records[first_index[h]].source,
            anchors=anchors_by_hash[h],
        )
        for h in write_hashes
    ]
    # Provenance from the VERIFIED principal, exactly like tenant_id. Never
    # from ``payload`` — ``MemoryRecordIn`` declares no such field, and that
    # omission is the enforcement (§6 requirement 5b). Wrapped so a
    # provenance id whose row has gone degrades the request's PROVENANCE
    # rather than failing the request. Provenance is request-level — one
    # principal per call — so on this path a single dangling id writes
    # EVERY record in the batch unattributed, not just the one that
    # dangled. See ``_write_degrading_dangling_provenance``.
    batch_results = await _write_degrading_dangling_provenance(
        db,
        principal,
        lambda user_id, device_id: store.insert_records_batch(
            db,
            tenant_id=principal.tenant_id,
            items=batch_items,
            user_id=user_id,
            device_id=device_id,
            visibility=visibility,
        ),
    )
    outcome_by_hash: dict[str, tuple[UUID, bool]] = dict(
        zip(write_hashes, batch_results, strict=True)
    )

    # 5. Per-record responses, in request order.
    results: list[WriteRecordResult] = []
    for i, rec in enumerate(payload.records):
        h = hashes[i]
        outcome = outcome_by_hash.get(h)
        if outcome is None:
            # Known-duplicate content (pre-existing live row): report it.
            existing_id = await store.find_by_hash(
                db, principal.tenant_id, h, visibility=visibility
            )
            if existing_id is not None:
                results.append(WriteRecordResult(memory_id=existing_id, deduped=True))
                continue

            # Vanishingly rare race (row invalidated between the hash
            # pre-check and now): insert this one record on its own,
            # reusing ITS OWN caller-supplied vector (or none) — the race
            # path must never grow a server-side embed back.
            # A nested ``def`` rather than a lambda, and the loop variables
            # bound as defaults rather than closed over: the defaults are
            # what stop the late-binding bug ruff's B023 exists for, and the
            # ``def`` is what lets mypy infer the callable's type at all
            # (it cannot infer a lambda that carries defaults).
            def _insert_the_raced_row(
                user_id: UUID | None,
                device_id: UUID | None,
                i: int = i,
                rec: MemoryRecordIn = rec,
                h: str = h,
            ) -> Awaitable[tuple[UUID, bool]]:
                return store.insert_record(
                    db,
                    tenant_id=principal.tenant_id,
                    scope=rec.scope,
                    scope_ref=rec.scope_ref,
                    kind=rec.kind,
                    title=titles[i],
                    content=contents[i],
                    content_hash=h,
                    embedding=rec.embedding,
                    embedding_model=rec.embedding_model,
                    importance=rec.importance,
                    source=rec.source,
                    anchors=[a.model_dump(mode="json") for a in rec.anchors],
                    user_id=user_id,
                    device_id=device_id,
                    visibility=visibility,
                )

            memory_id, deduped = await _write_degrading_dangling_provenance(
                db, principal, _insert_the_raced_row
            )
            # Later intra-batch occurrences dedup onto this row.
            outcome_by_hash[h] = (memory_id, True)
            results.append(WriteRecordResult(memory_id=memory_id, deduped=deduped))
            continue
        memory_id, db_deduped = outcome
        deduped = db_deduped or i != first_index[h]
        results.append(WriteRecordResult(memory_id=memory_id, deduped=deduped))

    # 7. Graph edges (Librarian Phase 4). Resolve each declared link's
    # target_ref (memory_id first, then content_hash — LIVE rows of THIS
    # tenant only; sibling records written above are visible) and upsert
    # the edges set-based. Unresolved targets and degenerate self-edges
    # are DROPPED and counted — flag-don't-reject.
    dropped_links = 0
    all_refs = [
        link.target_ref for rec in payload.records for link in (rec.links or [])
    ]
    if all_refs:
        resolved = await store.resolve_link_targets(
            db, principal.tenant_id, all_refs, visibility=visibility
        )
        seen_edges: set[tuple[UUID, UUID, str]] = set()
        link_items: list[store.MemoryLinkInsert] = []
        for i, rec in enumerate(payload.records):
            if not rec.links:
                continue
            source_id = results[i].memory_id
            for link in rec.links:
                target_id = resolved.get(link.target_ref)
                if target_id is None or target_id == source_id:
                    dropped_links += 1
                    continue
                edge_key = (source_id, target_id, link.relation)
                if edge_key in seen_edges:
                    # Intra-batch repeat of the same edge — collapses
                    # onto the first declaration (not a drop).
                    continue
                seen_edges.add(edge_key)
                link_items.append(
                    store.MemoryLinkInsert(
                        source_id=source_id,
                        target_id=target_id,
                        relation=link.relation,
                        description=link.description,
                    )
                )
        if link_items:
            await store.insert_links_batch(
                db, tenant_id=principal.tenant_id, items=link_items
            )
        if dropped_links:
            logger.info(
                "memory_links_dropped",
                tenant_id=str(principal.tenant_id),
                dropped=dropped_links,
                declared=len(all_refs),
            )

    return WriteRecordsResponse(
        records=results,
        deduped_count=sum(1 for r in results if r.deduped),
        dropped_links_count=dropped_links,
    )
