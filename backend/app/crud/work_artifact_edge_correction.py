"""Correct a recorded provenance edge in place (``PUT /plan-library/edges/{id}``).

The correct-forward half of Phase 5 of plan
``2026-09-20-a-recorded-delivery-scope-is-permanent-so-a-mis-declared-phase-is-uncorrectable``.
Retraction, its other half, is not here.

A correction replaces an edge's CLAIM (``relation``, ``to_id``, ``note``) and
keeps the replaced one in ``corrected_replaced``. For a ``spawned_followup`` the
note is the identity, so a correction can move a row from one identity to
another; it therefore takes the same per-``(source, note)`` advisory lock
``create_edge`` does, for the identity it leaves and the one it enters.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import exists, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.work_artifact import _EDGE_IDENTITY_INDEXES
from app.crud.work_artifact_followup_identity import (
    FollowupVanished,
    lock_followup_identities,
)
from app.db.driver_errors import violated_constraint
from app.models.work_artifact import (
    EDGE_SOURCE_CORRECTED,
    NOTE_TRIM_CHARS,
    SPAWNED_FOLLOWUP_RELATION,
    WorkArtifact,
    WorkArtifactEdge,
    WorkArtifactEdgeAnchor,
)


class EdgeCorrectionConflict(Exception):
    """Another edge already records the corrected claim.

    ``existing_edge_id`` names it, or is ``None`` when an identity index refused
    the write and no such edge could then be found.
    """

    def __init__(self, *, edge_id: UUID, existing_edge_id: UUID | None) -> None:
        self.edge_id = edge_id
        self.existing_edge_id = existing_edge_id
        super().__init__(
            f"edge {existing_edge_id} already records the claim edge {edge_id} "
            "would be corrected to"
            if existing_edge_id is not None
            else f"correcting edge {edge_id} would duplicate another edge's claim"
        )


class EdgeCorrectionRefused(Exception):
    """The new claim cannot hold the follow-up state the row carries."""

    def __init__(self, *, edge_id: UUID, reason: str) -> None:
        self.edge_id = edge_id
        super().__init__(f"edge {edge_id} cannot be corrected in place: {reason}")


class EdgeCorrectionTargetVanished(LookupError):
    """The corrected claim's target was deleted after the caller resolved it."""

    def __init__(self, to_id: UUID) -> None:
        self.to_id = to_id
        super().__init__(f"work artifact {to_id} vanished")


class EdgeChangedConcurrently(Exception):
    """The edge's claim changed between the caller's read and the row lock.

    Applying the correction anyway would silently undo the other writer - a
    claim that committed in between would be re-opened - and, for a changed
    relation or note, the identity locks taken are not the ones the row needs.
    """

    def __init__(self, *, edge_id: UUID) -> None:
        self.edge_id = edge_id
        super().__init__(
            f"edge {edge_id} was changed by another writer; re-read it and retry"
        )


def _claim(edge: WorkArtifactEdge) -> dict[str, object]:
    """The claim ``edge`` holds now, as an entry of ``corrected_replaced``, with
    the correction that made it (all ``None`` for the claim first recorded)."""
    return {
        "relation": edge.relation,
        "to_id": str(edge.to_id) if edge.to_id is not None else None,
        "note": edge.note,
        "corrected_at": (
            edge.corrected_at.isoformat() if edge.corrected_at is not None else None
        ),
        "corrected_by": edge.corrected_by,
        "corrected_reason": edge.corrected_reason,
    }


async def _state_refusal(
    db: AsyncSession, edge: WorkArtifactEdge, *, relation: str, to_id: UUID | None
) -> str | None:
    """Why the follow-up state ``edge`` carries forbids the new claim, if it does.

    The database refuses the column half of this too
    (``ck_work_artifact_edges_followup_only_columns``, ``…_resolution_unclaimed``);
    asked here so the answer names what is in the way. No CHECK covers anchors,
    which live in their own table.
    """
    if edge.relation != SPAWNED_FOLLOWUP_RELATION:
        return None
    if relation == SPAWNED_FOLLOWUP_RELATION:
        if to_id is not None and edge.resolution is not None:
            return (
                f"the follow-up is resolved ({edge.resolution}) and a resolved "
                "follow-up has no owning artifact; reopen it first"
            )
        return None
    carried = [
        name
        for name, present in (
            ("a resolution", edge.resolution is not None),
            ("a resolution history", bool(edge.resolution_history)),
            ("a size class", edge.size_class is not None),
            ("an unanchored reason", edge.unanchored_reason is not None),
        )
        if present
    ]
    if (
        await db.execute(
            select(exists().where(WorkArtifactEdgeAnchor.edge_id == edge.id))
        )
    ).scalar_one():
        carried.append("anchors")
    if not carried:
        return None
    # A claimed follow-up has no closure state, so it cannot be closed as it is.
    requeue = "return it to the queue (to_id null), " if edge.to_id else ""
    return (
        f"it is a '{SPAWNED_FOLLOWUP_RELATION}' carrying {', '.join(carried)}, "
        f"which relation '{relation}' cannot hold; record the right edge beside "
        f"it, {requeue}then close this follow-up"
    )


async def _same_note(db: AsyncSession, left: str | None, right: str | None) -> bool:
    """Whether two notes are one finding, trimmed by PostgreSQL as the lookups
    trim them."""
    return bool(
        (
            await db.execute(
                select(
                    func.btrim(left or "", NOTE_TRIM_CHARS)
                    == func.btrim(right or "", NOTE_TRIM_CHARS)
                )
            )
        ).scalar_one()
    )


async def _holder(
    db: AsyncSession,
    *,
    edge_id: UUID,
    from_id: UUID,
    relation: str,
    to_id: UUID | None,
    note: str | None,
    any_owner: bool,
) -> UUID | None:
    """The edge other than ``edge_id`` that already records the new claim.

    A follow-up is matched by its note: against every row of the source when
    ``any_owner`` (the identity ``create_edge`` enforces), else only against a
    row with the same owner, or an open one when ``to_id`` is null (what the two
    guard indexes enforce). Any other relation is matched by its triple.
    """
    stmt = select(WorkArtifactEdge.id).where(
        WorkArtifactEdge.id != edge_id,
        WorkArtifactEdge.from_id == from_id,
        WorkArtifactEdge.relation == relation,
    )
    if relation == SPAWNED_FOLLOWUP_RELATION:
        stmt = stmt.where(
            func.btrim(WorkArtifactEdge.note, NOTE_TRIM_CHARS)
            == func.btrim(note or "", NOTE_TRIM_CHARS)
        )
    if relation != SPAWNED_FOLLOWUP_RELATION or not any_owner:
        # ``== None`` renders ``IS NULL``.
        stmt = stmt.where(WorkArtifactEdge.to_id == to_id)
    stmt = stmt.order_by(WorkArtifactEdge.created_at, WorkArtifactEdge.id)
    return (await db.execute(stmt)).scalars().first()


async def correct_edge(
    db: AsyncSession,
    read: WorkArtifactEdge,
    *,
    relation: str,
    to_id: UUID | None,
    note: str | None,
    reason: str,
    actor: str | None,
) -> tuple[WorkArtifactEdge, bool]:
    """Replace the claim of ``read``, the edge as the caller's ``get_edge`` saw it.

    Returns ``(edge, changed)``; ``changed`` is ``False`` when the request
    restates the stored claim, and nothing was written.

    **Locks: advisory, then row** - the order ``create_edge`` uses, so a
    correction cannot deadlock against a re-post. The advisory keys need the
    row's current note, which is only known from ``read``; a locked row that holds
    another claim raises :class:`EdgeChangedConcurrently` rather than taking a
    further advisory lock out of order. That covers ``to_id`` too:
    ``claim_followup`` takes only the row lock, so nothing else would stop this
    write from undoing a claim that committed after ``read``.

    **What counts as a duplicate.** A correction that ENTERS a follow-up identity
    (a new note, or another relation becoming a follow-up) is refused when any
    follow-up of the source records that note, as a re-post would find it. One
    that keeps the note and moves only the owner is held to what the guard
    indexes hold: copies of one note under different owners, which the claim door
    permits, do not make each other uncorrectable.

    Raises :class:`~app.crud.work_artifact_followup_identity.FollowupVanished`,
    :class:`EdgeCorrectionTargetVanished`, :class:`EdgeChangedConcurrently`,
    :class:`EdgeCorrectionRefused` or :class:`EdgeCorrectionConflict`. The caller must have resolved the edge
    through ``get_edge`` (the organization boundary) and validated the claim as
    ``POST /{id}/edges`` validates one.
    """
    edge_id, from_id = read.id, read.from_id
    seen_relation, seen_to_id, seen_note = read.relation, read.to_id, read.note

    identities = [
        n
        for r, n in ((seen_relation, seen_note), (relation, note))
        if r == SPAWNED_FOLLOWUP_RELATION
    ]
    await lock_followup_identities(db, from_id=from_id, notes=identities)

    edge = (
        (
            await db.execute(
                select(WorkArtifactEdge)
                .where(WorkArtifactEdge.id == edge_id)
                .with_for_update()
                # ``read`` is in this session; without this the locked read
                # returns its cached attributes.
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .first()
    )
    if edge is None:
        raise FollowupVanished(edge_id)
    if edge.relation == relation and edge.to_id == to_id and edge.note == note:
        return edge, False
    if (edge.relation, edge.to_id, edge.note) != (seen_relation, seen_to_id, seen_note):
        raise EdgeChangedConcurrently(edge_id=edge_id)

    refusal = await _state_refusal(db, edge, relation=relation, to_id=to_id)
    if refusal is not None:
        raise EdgeCorrectionRefused(edge_id=edge_id, reason=refusal)

    any_owner = edge.relation != relation or not await _same_note(db, edge.note, note)

    async def holder() -> UUID | None:
        return await _holder(
            db,
            edge_id=edge_id,
            from_id=from_id,
            relation=relation,
            to_id=to_id,
            note=note,
            any_owner=any_owner,
        )

    existing = await holder()
    if existing is not None:
        raise EdgeCorrectionConflict(edge_id=edge_id, existing_edge_id=existing)

    try:
        async with db.begin_nested():
            # A new list, never an append in place: SQLAlchemy does not see one.
            edge.corrected_replaced = [*(edge.corrected_replaced or []), _claim(edge)]
            edge.relation = relation
            edge.to_id = to_id
            edge.note = note
            edge.source = EDGE_SOURCE_CORRECTED
            edge.corrected_at = datetime.now(UTC)
            edge.corrected_by = actor
            edge.corrected_reason = reason
            await db.flush()
    except IntegrityError as exc:
        # A claim (row lock only) or a non-follow-up insert (no advisory lock)
        # can take the key between the lookup and this write.
        constraint = violated_constraint(exc)
        if constraint is not None and constraint not in _EDGE_IDENTITY_INDEXES:
            if (
                to_id is not None
                and not (
                    await db.execute(select(exists().where(WorkArtifact.id == to_id)))
                ).scalar_one()
            ):
                raise EdgeCorrectionTargetVanished(to_id) from exc
            raise
        existing = await holder()
        if existing is None and constraint is None:
            raise
        raise EdgeCorrectionConflict(
            edge_id=edge_id, existing_edge_id=existing
        ) from exc
    await db.commit()
    await db.refresh(edge)
    return edge, True
