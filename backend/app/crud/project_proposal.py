"""Database access for ``web.project_proposals``. The callers commit."""

from __future__ import annotations

import secrets
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Final

from sqlalchemy import delete, func, select, tuple_, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.pair_code_crud import PAIR_CODE_ALPHABET
from app.models.project_proposal import ProjectProposal
from app.schemas.project_proposal import ProjectProposalCreate

#: ``QP-`` and six characters of the app's unambiguous uppercase alphabet (no
#: I, O, 0 or 1), so a visitor can read the code out on the phone.
REFERENCE_PATTERN: Final = rf"^QP-[{PAIR_CODE_ALPHABET}]{{6}}$"

#: A new code is taken with odds of (stored rows) / 32^6, about one in a
#: billion per row, so a second failure in a row already means a broken
#: random source.
MAX_REFERENCE_ATTEMPTS: Final = 5


def new_reference() -> str:
    """A random reference. Not a secret: it opens nothing, it only names a row."""
    return "QP-" + "".join(secrets.choice(PAIR_CODE_ALPHABET) for _ in range(6))


async def create_proposal(
    db: AsyncSession, submitted: ProjectProposalCreate
) -> tuple[ProjectProposal, bool]:
    """Insert one proposal under a fresh reference.

    Returns it with True, or, when its ``submission_id`` is stored already,
    the proposal stored then with False.
    """
    for _ in range(MAX_REFERENCE_ATTEMPTS):
        # ON CONFLICT DO NOTHING rather than catching the unique violation:
        # no exception, so no failed transaction to repair.
        stored: ProjectProposal | None = await db.scalar(
            pg_insert(ProjectProposal)
            .values(
                reference=new_reference(),
                name=submitted.name,
                email=submitted.email,
                company=submitted.company,
                proposal=submitted.proposal,
                received_at=datetime.now(UTC),
                submission_id=submitted.submission_id,
            )
            .on_conflict_do_nothing()
            .returning(ProjectProposal)
        )
        if stored is not None:
            return stored, True
        if submitted.submission_id is not None:
            earlier = await db.scalar(
                select(ProjectProposal).where(
                    ProjectProposal.submission_id == submitted.submission_id
                )
            )
            if earlier is not None:
                return earlier, False
    raise RuntimeError(
        f"no free project proposal reference in {MAX_REFERENCE_ATTEMPTS} attempts"
    )


async def list_proposals(
    db: AsyncSession, *, limit: int, before: ProjectProposal | None = None
) -> Sequence[ProjectProposal]:
    """The newest ``limit`` proposals, or the newest ones older than ``before``."""
    # The reference breaks a tie, so two proposals written in the same
    # microsecond are neither skipped nor repeated at a page's edge.
    position = tuple_(ProjectProposal.received_at, ProjectProposal.reference)
    query = (
        select(ProjectProposal)
        .order_by(ProjectProposal.received_at.desc(), ProjectProposal.reference.desc())
        .limit(limit)
    )
    if before is not None:
        query = query.where(position < (before.received_at, before.reference))
    return (await db.scalars(query)).all()


async def unmailed_proposals(
    db: AsyncSession, *, received_before: datetime, limit: int
) -> tuple[Sequence[ProjectProposal], int]:
    """The oldest ``limit`` proposals the team was not mailed, and how many there are."""
    waiting = (
        ProjectProposal.notified_at.is_(None),
        ProjectProposal.received_at < received_before,
    )
    total = await db.scalar(
        select(func.count()).select_from(ProjectProposal).where(*waiting)
    )
    oldest = await db.scalars(
        select(ProjectProposal)
        .where(*waiting)
        .order_by(ProjectProposal.received_at, ProjectProposal.reference)
        .limit(limit)
    )
    return oldest.all(), total or 0


async def mark_mailed(
    db: AsyncSession, references: Sequence[str], mailed_at: datetime
) -> None:
    """Note that the team was mailed these proposals.

    One statement over the rows that still exist: a proposal can be deleted
    while its email is under way, and that must not fail the others.
    """
    await db.execute(
        update(ProjectProposal)
        .where(ProjectProposal.reference.in_(references))
        .values(notified_at=mailed_at)
        .execution_options(synchronize_session=False)
    )


async def delete_proposal(db: AsyncSession, reference: str) -> bool:
    """Delete one proposal. False when no stored proposal has this reference."""
    deleted = await db.scalar(
        delete(ProjectProposal)
        .where(ProjectProposal.reference == reference)
        .returning(ProjectProposal.reference)
        .execution_options(synchronize_session=False)
    )
    return deleted is not None
