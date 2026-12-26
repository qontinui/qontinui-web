"""Sessions that really commit, for tests of commit and rollback behaviour.

``async_db_session`` runs inside an outer transaction, so a rollback in the code
under test also undoes what that code had committed. Here each session has its
own connection, as a request does in the app. The rows outlive the test's
transaction, so the context manager deletes them.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.models.organization import Organization
from app.models.user import User

SessionMaker = async_sessionmaker[AsyncSession]


@asynccontextmanager
async def committing_sessions(
    engine: AsyncEngine, *emails: str
) -> AsyncIterator[SessionMaker]:
    """A session factory; deletes the users of ``emails`` afterwards."""
    # The settings of the app's own ``AsyncSessionLocal``.
    maker = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    try:
        yield maker
    finally:
        async with maker() as cleanup:
            ids = select(User.id).where(User.email.in_(emails))
            # Organization.owner_id has no cascade: organizations go first.
            await cleanup.execute(
                delete(Organization).where(Organization.owner_id.in_(ids))
            )
            await cleanup.execute(delete(User).where(User.email.in_(emails)))
            await cleanup.commit()
