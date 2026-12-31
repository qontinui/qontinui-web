"""Follow-up identity and the claim door, split out of ``work_artifact``.

Phase 7 of ``2026-11-08-a-plan-can-own-many-followups-from-one-source-plan``: a
behaviour-preserving split. This is a LEAF module - it imports nothing from
``app.crud.work_artifact`` or ``app.crud.work_artifact_followups`` - so both
can import it without a cycle (``work_artifact_followups`` already imports
from ``work_artifact``, and :func:`work_artifact.create_edge` needs the
machinery here).

It holds what makes a follow-up's NOTE its identity: the advisory lock that
serializes the writers of one finding, the typed refusals, the owner check a
two-ended post runs against the stored row, and :func:`claim_followup`.
"""

from __future__ import annotations

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.driver_errors import violated_constraint
from app.models.work_artifact import (
    NOTE_TRIM_CHARS,
    SPAWNED_FOLLOWUP_RELATION,
    WorkArtifactEdge,
)

#: The one index whose violation on a CLAIM means "the requested owner already
#: holds this finding".
_OWNED_FOLLOWUP_INDEX = "uq_work_artifact_edges_owned_followup"


#: Serializes the writers of ONE follow-up finding: ``(source, trimmed note)``,
#: the grain :func:`_find_existing_edge` looks up by. The note is trimmed IN SQL
#: with ``btrim(note, NOTE_TRIM_CHARS)``, the set bound exactly as the lookup
#: binds it, so every spelling the lookup reads as one finding takes the same
#: lock. That is the LOOKUP's grain, not necessarily the guard indexes': on
#: PostgreSQL 16 their SQL literal differs from it on a vertical tab and a letter
#: ``v``, and on 18.6 it does not (see
#: :data:`app.models.work_artifact.NOTE_TRIM_CHARS`). So on 16 two notes that
#: differ only by a leading or trailing ``v`` take different locks although the
#: guard indexes read them as one finding.
#:
#: ``_FOLLOWUP_IDENTITY_KEY_SQL`` is the bigint key alone, bound with the same
#: ``from_id`` / ``note`` / ``chars`` parameters, so a caller that must recognise
#: this lock in ``pg_locks`` (the concurrency tests) computes the key the lock
#: takes rather than a copy of it.
_FOLLOWUP_IDENTITY_KEY_SQL = (
    "hashtextextended("
    "'plan_library.spawned_followup:' || CAST(:from_id AS text) || ':' "
    "|| btrim(CAST(:note AS text), CAST(:chars AS text)), 0)"
)
_FOLLOWUP_IDENTITY_LOCK = text(
    "SELECT pg_advisory_xact_lock(" + _FOLLOWUP_IDENTITY_KEY_SQL + ")"
)


async def _lock_followup_identity(
    db: AsyncSession, *, from_id: UUID, note: str | None
) -> None:
    """Take the transaction-scoped advisory lock for one follow-up finding.

    The database cannot make a follow-up's note its identity on its own. It keys
    OPEN follow-ups by ``(source, note)`` and OWNED ones by ``(source, owner,
    note)`` - a unique ``(source, note)`` over every state could fail on rows an
    earlier build left behind - and relates nothing across them. So two writers
    posting one finding for DIFFERENT owners, or once open and once owned, both
    miss in :func:`_find_existing_edge` and both insert, and no constraint
    refuses either. Taking this lock before the lookup makes the second writer
    wait for the first to commit or roll back; its lookup then finds the row.

    Released by the commit or rollback that ends the writer's transaction, never
    by hand. The 64-bit hash can collide, which only serializes two unrelated
    notes. It covers writers that come through :func:`create_edge` and, for a
    corrected note, ``correct_edge``; raw SQL, and the open copies an earlier
    build left beside owned rows, are outside it - and so are notes the guard indexes fold together but the lookup does not (see the
    comment above :data:`_FOLLOWUP_IDENTITY_LOCK`): for those the index, not this
    lock, decides the race, and the loser gets its ``IntegrityError``.
    """
    await db.execute(
        _FOLLOWUP_IDENTITY_LOCK,
        {"from_id": str(from_id), "note": note or "", "chars": NOTE_TRIM_CHARS},
    )


async def lock_followup_identities(
    db: AsyncSession, *, from_id: UUID, notes: Iterable[str | None]
) -> None:
    """Take :func:`_lock_followup_identity`'s lock for SEVERAL notes of one source.

    A correction that changes a follow-up's note leaves one identity and enters
    another, so it must exclude the writers of both. The keys are computed first
    and locked in ascending order: two corrections swapping notes would otherwise
    each hold the lock the other wants.
    """
    keys: set[int] = set()
    for note in notes:
        keys.add(
            (
                await db.execute(
                    text("SELECT " + _FOLLOWUP_IDENTITY_KEY_SQL),
                    {
                        "from_id": str(from_id),
                        "note": note or "",
                        "chars": NOTE_TRIM_CHARS,
                    },
                )
            ).scalar_one()
        )
    for key in sorted(keys):
        await db.execute(
            text("SELECT pg_advisory_xact_lock(CAST(:key AS bigint))"), {"key": key}
        )


def _refuse_other_owner(found: WorkArtifactEdge, to_id: UUID) -> None:
    """A two-ended follow-up post met the stored row for the same finding.

    Returns when ``to_id`` already owns it (an idempotent re-post) and raises
    the typed conflict for every other state, derived from the ROW rather than
    assumed.
    """
    if found.to_id == to_id:
        return
    if found.to_id is not None:
        raise FollowupAlreadyClaimed(edge_id=found.id, to_id=found.to_id)
    if found.resolution is not None:
        raise FollowupResolved(edge_id=found.id, resolution=found.resolution)
    raise FollowupExistsUnowned(existing_edge_id=found.id, requested_to_id=to_id)


class FollowupAlreadyClaimed(Exception):
    """The edge row already has an owner, and it is not the one asked for.

    Raised ONLY on a path that READ ``edge.to_id`` from the stored row, so
    ``to_id`` is always the CURRENT owner - never the artifact that was asked
    for. Claiming is a one-way transition (open -> owned) and it is NOT
    idempotent across different targets: silently re-pointing a claimed
    follow-up at a second artifact would erase the first claim with no trace,
    and the two callers would each believe they own the work. Surfaced as a 409
    naming the current owner so the loser can look at it and decide. (Claiming
    for the owner it ALREADY has is an idempotent replay, not this error.)
    """

    def __init__(self, *, edge_id: UUID, to_id: UUID) -> None:
        self.edge_id = edge_id
        self.to_id = to_id
        super().__init__(
            f"follow-up edge {edge_id} is already claimed by artifact {to_id}"
        )


class FollowupDuplicateOwned(Exception):
    """The requested owner already owns this finding, under another edge.

    A source may have many follow-ups with one owner, but never the same note
    twice (``uq_work_artifact_edges_owned_followup``, which is keyed by owner:
    ANOTHER artifact owning the same note is not this error). Claiming ``edge_id`` for
    ``to_id`` would make it a second copy of ``existing_edge_id``, which ``to_id``
    already owns off the same source - so the claim is refused and the row stays
    open. The remedy is to dismiss this edge as a duplicate
    (``POST /plan-library/edges/{edge_id}/resolution`` with ``dismissed`` and a
    ``resolution_note`` naming the edge it repeats), not to claim it. Surfaced as
    a 409 naming both edges.
    """

    def __init__(self, *, edge_id: UUID, existing_edge_id: UUID, to_id: UUID) -> None:
        self.edge_id = edge_id
        self.existing_edge_id = existing_edge_id
        self.to_id = to_id
        super().__init__(
            f"follow-up edge {edge_id} repeats edge {existing_edge_id}, which "
            f"artifact {to_id} already owns from the same source with the same "
            "note; dismiss this edge as a duplicate "
            f"(POST /plan-library/edges/{edge_id}/resolution with "
            "resolution 'dismissed' and a resolution_note naming "
            f"{existing_edge_id}) instead of claiming it"
        )


class FollowupExistsUnowned(Exception):
    """A follow-up posted WITH an owner already exists as an OPEN follow-up.

    The finding is recorded and nobody owns it yet. Writing it again with an
    owner would be a second owner-moving door beside the one-way claim, so the
    post is refused and names the row to claim instead:
    ``PATCH /plan-library/edges/{existing_edge_id}`` with ``{"to_id": ...}``.
    Surfaced as a 409. ``requested_to_id`` is the owner the POST asked for - not
    an owner of anything, and so not called ``to_id`` as it is in
    :class:`FollowupAlreadyClaimed`, where it is the CURRENT owner.
    """

    def __init__(self, *, existing_edge_id: UUID, requested_to_id: UUID) -> None:
        self.existing_edge_id = existing_edge_id
        self.requested_to_id = requested_to_id
        super().__init__(
            f"follow-up edge {existing_edge_id} already records this finding and "
            "has no owner yet; claim it with "
            f"PATCH /plan-library/edges/{existing_edge_id} "
            f'{{"to_id": "{requested_to_id}"}} instead of posting it again'
        )


class FollowupResolved(Exception):
    """The follow-up was already closed by a resolution, so it cannot be claimed.

    A resolved follow-up (``fixing`` - a PR holds it - or one of the resting
    states) left the open queue through its resolution; pointing an artifact
    at it as well would give it two ways out. Surfaced as a 409 naming the
    resolution: reopen it first (``POST /plan-library/edges/{id}/resolution``
    ``{"resolution": "open", ...}``) if an artifact should own it instead.
    """

    def __init__(self, *, edge_id: UUID, resolution: str) -> None:
        self.edge_id = edge_id
        self.resolution = resolution
        super().__init__(
            f"follow-up edge {edge_id} is resolved ({resolution}); "
            "it cannot also be claimed"
        )


class EdgeNotAFollowup(Exception):
    """The locked edge is not a ``spawned_followup`` (any more).

    The claim route refuses a two-ended edge before it writes; this is the same
    refusal raised UNDER THE ROW LOCK, because ``PUT /plan-library/edges/{id}``
    can change the relation in between. Surfaced as the route's own 422.
    """

    def __init__(self, *, edge_id: UUID, relation: str) -> None:
        self.edge_id = edge_id
        self.relation = relation
        super().__init__(
            f"Edge {edge_id} has relation '{relation}', which is already "
            f"two-ended. Only '{SPAWNED_FOLLOWUP_RELATION}' edges can be claimed."
        )


class FollowupVanished(LookupError):
    """The edge was deleted between the caller's read and the row lock.

    Its own type, caught by name (``app.crud.taste.ImageAssetGone`` is the
    precedent), so that :class:`FollowupAlreadyClaimed` stays exclusive to the
    path that read an owner - a vanished edge was once reported as "already
    claimed by <the requested owner>". Surfaced as a 404, the same answer an
    unknown edge id gets.
    """

    def __init__(self, edge_id: UUID) -> None:
        self.edge_id = edge_id
        super().__init__(f"follow-up edge {edge_id} vanished")


async def _owned_twin(
    db: AsyncSession,
    *,
    from_id: UUID,
    to_id: UUID,
    note: str | None,
    exclude_id: UUID,
) -> WorkArtifactEdge | None:
    """The follow-up ``to_id`` already OWNS off ``from_id`` with ``note``, if any.

    The grain of ``uq_work_artifact_edges_owned_followup`` - same source, same
    owner, same relation, equal ``btrim(note)`` - with one possible difference:
    both sides are trimmed in SQL with :data:`NOTE_TRIM_CHARS` (as in
    :func:`_find_existing_edge`), while the index trims with its own SQL literal,
    which on PostgreSQL 16 differs on a vertical tab and a letter ``v`` (and on
    18.6 does not). On 16 a note that differs only by a leading or trailing ``v``
    is a twin to the index and not to this lookup, and :func:`claim_followup` then
    meets the index's ``IntegrityError`` with no twin to name and re-raises it
    (see :data:`app.models.work_artifact.NOTE_TRIM_CHARS` for the server-version
    dependence and the evidence). ``exclude_id`` is the edge being claimed, which
    can never be its own twin.
    """
    return (
        (
            await db.execute(
                select(WorkArtifactEdge)
                .where(
                    WorkArtifactEdge.from_id == from_id,
                    WorkArtifactEdge.to_id == to_id,
                    WorkArtifactEdge.relation == SPAWNED_FOLLOWUP_RELATION,
                    func.btrim(WorkArtifactEdge.note, NOTE_TRIM_CHARS)
                    == func.btrim(note or "", NOTE_TRIM_CHARS),
                    WorkArtifactEdge.id != exclude_id,
                )
                .order_by(WorkArtifactEdge.created_at, WorkArtifactEdge.id)
            )
        )
        .scalars()
        .first()
    )


async def claim_followup(
    db: AsyncSession, edge_id: UUID, to_id: UUID
) -> tuple[WorkArtifactEdge, bool]:
    """Name the artifact that owns an open follow-up.

    Returns ``(edge, changed)``: ``changed`` is ``False`` for an idempotent
    replay (the edge already belongs to ``to_id``; nothing was written) and
    ``True`` when this call moved it from open to owned.

    The edge stops being open and becomes an ordinary two-ended provenance
    link. Nothing is created and nothing is deleted - the ORIGINAL row is
    updated, which is what keeps the claim traceable back to the plan that
    surfaced the work. One owner may claim any number of a source's follow-ups;
    what it may not hold twice is the same note.

    Decided under a row lock, in this order, each refusal naming the condition
    that actually held:

    * the row is gone - :class:`FollowupVanished`;
    * a correction made it another relation - :class:`EdgeNotAFollowup`;
    * it already has an owner: the SAME ``to_id`` is an idempotent replay and
      returns the stored edge unchanged; any other owner is
      :class:`FollowupAlreadyClaimed`, naming that CURRENT owner;
    * a resolution already closed it - :class:`FollowupResolved`;
    * ``to_id`` already owns another edge from the same source with the same
      note - :class:`FollowupDuplicateOwned`, naming that edge.

    **This door's duplicate check is per OWNER; ``POST /{artifact_id}/edges`` is
    per NOTE.** Here the refusal is for the SAME owner holding the finding (the
    database guards exactly that) or for an edge that already has an owner. An
    open copy of a note that ANOTHER artifact owns under a different edge is NOT
    refused: it can be claimed by a third artifact. The POST door, which writes
    the owner itself, names that other owner instead. Open copies that nobody
    means to claim should be dismissed as duplicates.

    **No advisory lock here, deliberately.** :func:`create_edge` serializes a
    follow-up's writers per ``(source, note)`` with one; this function is not one
    of them. It creates nothing - it can only move an open row to owned - and the
    one duplicate it refuses is guarded by the owned-note index, so the twin
    lookup is a faster route to the database's own answer for every character the
    two trim sets share, not the only one.
    Taking the lock here would also be unsound where it matters: the key needs
    the row's ``(from_id, note)``, which only the row lock below hands over, and
    :func:`create_edge` takes the advisory lock BEFORE the row lock it needs to
    fill anchors on a re-post. The opposite order here would deadlock a claim
    against a re-post of the same finding.

    The checks run against the row AS LOCKED (``populate_existing``), not the
    caller's earlier read: two agents claiming the same follow-up concurrently
    would otherwise both see ``to_id IS NULL``, both write, and the second would
    overwrite the first with no record.

    The UPDATE runs under a SAVEPOINT. The database backstops the SAME-OWNER
    twin only (the index is keyed by owner), and the race between the twin
    lookup and the write: when ``uq_work_artifact_edges_owned_followup``
    refuses the claim, only the savepoint rolls back (a plain ``rollback()`` would
    also discard everything the caller's transaction held), the twin lookup runs
    again, and :class:`FollowupDuplicateOwned` is raised if it finds one. Any
    other ``IntegrityError`` - or one with no twin behind it - is re-raised as it
    is: it is not a claim conflict, and calling it one is how this function used
    to report an edge nobody owned as "already claimed".

    Callers MUST have resolved ``edge_id`` through :func:`get_edge` first - this
    function is not an authorization boundary, and it does not validate that
    ``to_id`` exists (the FK does, and the endpoint 422s on it beforehand so the
    message is actionable).
    """
    edge = (
        (
            await db.execute(
                select(WorkArtifactEdge)
                .where(WorkArtifactEdge.id == edge_id)
                .with_for_update()
                # The session may already hold this edge (the route's
                # ``get_edge``; ``expire_on_commit=False``): without this the
                # locked read hands back the CACHED attributes, and the owner
                # and resolution checks below would judge what the caller
                # read, not what the row holds.
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .first()
    )
    if edge is None:
        raise FollowupVanished(edge_id)

    if edge.relation != SPAWNED_FOLLOWUP_RELATION:
        raise EdgeNotAFollowup(edge_id=edge_id, relation=edge.relation)

    if edge.to_id is not None:
        if edge.to_id == to_id:
            return edge, False
        raise FollowupAlreadyClaimed(edge_id=edge_id, to_id=edge.to_id)

    if edge.resolution is not None:
        # Claimed and resolved are two different ways out of the queue, and a
        # row holds at most one (``ck_work_artifact_edges_resolution_unclaimed``).
        # Checked here, under the lock, so the 409 names the resolution rather
        # than surfacing the CHECK as an IntegrityError.
        raise FollowupResolved(edge_id=edge_id, resolution=edge.resolution)

    # Read now: a rolled-back savepoint expires every attribute of the object it
    # modified, and an async session cannot lazy-load them afterwards.
    from_id, note = edge.from_id, edge.note

    twin = await _owned_twin(
        db, from_id=from_id, to_id=to_id, note=note, exclude_id=edge_id
    )
    if twin is not None:
        raise FollowupDuplicateOwned(
            edge_id=edge_id, existing_edge_id=twin.id, to_id=to_id
        )

    try:
        async with db.begin_nested():
            edge.to_id = to_id
            await db.flush()
    except IntegrityError as exc:
        constraint = violated_constraint(exc)
        if constraint is None or constraint == _OWNED_FOLLOWUP_INDEX:
            twin = await _owned_twin(
                db, from_id=from_id, to_id=to_id, note=note, exclude_id=edge_id
            )
            if twin is not None:
                raise FollowupDuplicateOwned(
                    edge_id=edge_id, existing_edge_id=twin.id, to_id=to_id
                ) from exc
        raise
    await db.commit()
    await db.refresh(edge)
    return edge, True
