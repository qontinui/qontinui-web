"""Take and release a project's sync lock.

The sync lock tells open editors to pause saving while a backend operation
rewrites the project. The database allows one unreleased lock per project
(``ix_sync_locks_project_active``). It cannot see expiry, so an expired lock
blocks the next one until something marks it released: :func:`acquire_sync_lock`
does.
"""

from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import UUID

import structlog
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.middleware.error_handler import not_found_error
from app.models.project import Project
from app.models.sync_lock import SyncLock
from app.services.sync_broadcast import sync_broadcast

logger = structlog.get_logger(__name__)


class SyncLockHeldError(Exception):
    """Another operation holds the project's sync lock."""

    def __init__(self, holder: SyncLock | None) -> None:
        #: None when the lock that refused this one is already released again.
        self.holder = holder
        super().__init__("Project is already locked")

    @property
    def detail(self) -> dict[str, Any]:
        """The body of the 409 answer."""
        detail: dict[str, Any] = {"message": str(self)}
        if self.holder is not None:
            detail |= {
                "lock_id": str(self.holder.id),
                "operation": self.holder.operation,
                "user_id": str(self.holder.user_id),
                "expires_at": self.holder.expires_at.isoformat(),
            }
        return detail


async def get_active_sync_lock(db: AsyncSession, project_id: UUID) -> SyncLock | None:
    """The project's lock that is neither released nor expired."""
    result = await db.execute(
        select(SyncLock)
        .where(
            SyncLock.project_id == project_id,
            SyncLock.released_at.is_(None),
            SyncLock.expires_at > datetime.now(UTC),
        )
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def acquire_sync_lock(
    db: AsyncSession,
    *,
    project_id: UUID,
    user_id: UUID,
    operation: str,
    ttl_seconds: int,
) -> SyncLock:
    """Take the lock, commit, and tell the open editors.

    Raises:
        SyncLockHeldError: If the project already has an active lock.
        HTTPException: 404, if the project was deleted in the meantime.
    """
    # The project row first, as a delete of the project does: the other order
    # deadlocks with it. FOR KEY SHARE blocks a delete, but no save.
    project = await db.scalar(
        select(Project.id)
        .where(Project.id == project_id)
        .with_for_update(read=True, key_share=True)
    )
    if project is None:
        raise not_found_error("Project", "project")
    now = datetime.now(UTC)
    await db.execute(
        update(SyncLock)
        .where(
            SyncLock.project_id == project_id,
            SyncLock.released_at.is_(None),
            SyncLock.expires_at <= now,
        )
        .values(released_at=now)
        .execution_options(synchronize_session=False)
    )
    # Of two requests at once, the second waits here for the first to commit and
    # then inserts nothing.
    inserted = await db.execute(
        insert(SyncLock)
        .values(
            project_id=project_id,
            user_id=user_id,
            operation=operation,
            acquired_at=now,
            expires_at=now + timedelta(seconds=ttl_seconds),
        )
        .on_conflict_do_nothing(
            index_elements=[SyncLock.project_id],
            index_where=SyncLock.released_at.is_(None),
        )
        .returning(SyncLock)
    )
    lock = inserted.scalar_one_or_none()
    if lock is None:
        raise SyncLockHeldError(await get_active_sync_lock(db, project_id))
    await db.commit()

    logger.info(
        "sync_lock_acquired",
        project_id=str(project_id),
        lock_id=str(lock.id),
        operation=operation,
        user_id=str(user_id),
        ttl_seconds=ttl_seconds,
    )
    sync_broadcast.lock_acquired(
        project_id,
        lock_id=cast(UUID, lock.id),
        operation=operation,
        user_id=user_id,
        expires_at=cast(datetime, lock.expires_at),
    )
    return lock


async def release_sync_lock(
    db: AsyncSession,
    *,
    project_id: UUID,
    lock_id: UUID,
    error_message: str | None = None,
) -> int:
    """Release the lock, commit, and tell the open editors.

    Returns the project's version. A lock that was already released stays as it
    is, and nothing is broadcast: it may have expired and been replaced, and the
    editors must go on waiting for the lock that replaced it.
    """
    released = await db.execute(
        update(SyncLock)
        .where(SyncLock.id == lock_id, SyncLock.released_at.is_(None))
        .values(released_at=datetime.now(UTC), error_message=error_message)
        .returning(SyncLock.id)
        .execution_options(synchronize_session=False)
    )
    was_held = released.scalar_one_or_none() is not None
    # Before the commit: nothing may fail between it and the broadcast, or the
    # editors wait for a lock that is gone. The column, not the loaded project,
    # which can be older.
    version = await db.scalar(select(Project.version).where(Project.id == project_id))
    new_version = cast(int, version or 0)
    await db.commit()

    logger.info(
        "sync_lock_released",
        project_id=str(project_id),
        lock_id=str(lock_id),
        was_held=was_held,
        success=error_message is None,
        new_version=new_version,
    )
    if was_held:
        sync_broadcast.lock_released(
            project_id, lock_id=lock_id, new_version=new_version
        )
    return new_version
