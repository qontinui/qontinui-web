"""
Lock utilities for checking and managing resource locks.

Provides helper functions for REST endpoints to check if resources
are locked before allowing modifications.
"""

from uuid import UUID

import structlog
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.collaboration import ProjectLock

logger = structlog.get_logger(__name__)


async def check_resource_lock(
    db: AsyncSession,
    user_id: UUID,
    project_id: UUID,
    resource_type: str,
    resource_id: str,
) -> tuple[bool, ProjectLock | None]:
    """
    Check if user can modify a resource (owns lock or resource is unlocked).

    Args:
        db: Database session
        user_id: User attempting to modify resource
        project_id: Project ID
        resource_type: Type of resource (workflow, state, project, etc.)
        resource_id: ID of specific resource

    Returns:
        Tuple of (can_modify, lock_object):
        - can_modify: True if user can modify the resource
        - lock_object: the unexpired ProjectLock, None if unlocked

    Only locks stored in Postgres are seen. With Redis enabled,
    ``DistributedLockService.acquire_lock`` stores a lock in Redis alone.

    A failed check raises: a caller must not change the resource when it cannot
    tell whether another user has locked it.
    """
    # Pass resource_type as lowercase string to match PostgreSQL enum values
    result = await db.execute(
        select(ProjectLock).filter(
            and_(
                ProjectLock.project_id == project_id,
                ProjectLock.resource_type == resource_type.lower(),
                ProjectLock.resource_id == resource_id,
            )
        )
    )
    # No unique constraint keeps a resource to one row, and an expired row stays
    # until something removes it.
    live = [lock for lock in result.scalars() if not lock.is_expired()]

    for lock in live:
        if lock.user_id != user_id:
            logger.warning(
                "resource_locked_by_another_user",
                lock_id=lock.id,
                lock_holder=lock.user_id,
                requester=user_id,
                project_id=project_id,
                resource_type=resource_type,
                resource_id=resource_id,
            )
            return False, lock

    return True, live[0] if live else None


async def get_lock_info(lock: ProjectLock, db: AsyncSession) -> dict:
    """
    Get human-readable lock information for error messages.

    Args:
        lock: ProjectLock object
        db: Database session

    Returns:
        Dictionary with lock information
    """
    from app.models.user import User

    try:
        # Get lock holder's information
        result = await db.execute(select(User).where(User.id == lock.user_id))  # type: ignore[arg-type]
        user = result.scalar_one_or_none()

        return {
            "lock_id": str(lock.id),
            "locked_by": user.email if user else "Unknown user",
            "locked_by_id": str(lock.user_id),
            "expires_at": lock.expires_at.isoformat(),
            "resource_type": lock.resource_type,
            "resource_id": lock.resource_id,
        }
    except Exception as e:
        logger.error("failed_to_get_lock_info", error=str(e), lock_id=lock.id)
        return {
            "lock_id": str(lock.id),
            "locked_by": "Unknown user",
            "locked_by_id": str(lock.user_id),
            "expires_at": lock.expires_at.isoformat(),
            "resource_type": lock.resource_type,
            "resource_id": lock.resource_id,
        }
