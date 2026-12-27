"""
Repository for capture session database operations.

Handles CRUD operations for capture sessions following the repository pattern.
"""

from datetime import UTC, datetime
from uuid import UUID

import structlog
from fastapi import HTTPException, status
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.capture import CaptureScreenshot, CaptureSession
from app.models.storage_usage import StorageUsage
from app.schemas.capture import CaptureSessionCreate, CaptureSessionUpdate
from app.services.object_storage import object_storage

logger = structlog.get_logger(__name__)


class SessionRepository:
    """Repository for capture session database operations."""

    @staticmethod
    async def create(
        db: AsyncSession,
        project_id: UUID,
        user_id: UUID,
        session_data: CaptureSessionCreate,
    ) -> CaptureSession:
        """
        Create a new capture session.

        Args:
            db: Database session
            project_id: ID of the project
            user_id: ID of the user creating the session
            session_data: Session creation data

        Returns:
            The created CaptureSession
        """
        session = CaptureSession(
            project_id=project_id,
            user_id=user_id,
            name=session_data.name,
            description=session_data.description,
            status="capturing",
            extra_metadata=session_data.extra_metadata,
            created_at=datetime.now(UTC),
        )

        db.add(session)
        await db.commit()
        await db.refresh(session)

        logger.info(
            "capture_session_created",
            session_id=str(session.id),
            project_id=project_id,
            user_id=str(user_id),
            name=session_data.name,
        )

        return session

    @staticmethod
    async def get_by_id(
        db: AsyncSession, session_id: UUID, user_id: UUID
    ) -> CaptureSession:
        """
        Get a capture session by ID.

        Args:
            db: Database session
            session_id: ID of the session
            user_id: ID of the user (for authorization check)

        Returns:
            The CaptureSession

        Raises:
            HTTPException: If session not found or user doesn't have access
        """
        result = await db.execute(
            select(CaptureSession)
            .options(selectinload(CaptureSession.screenshots))
            .filter(CaptureSession.id == session_id, CaptureSession.user_id == user_id)
        )
        session = result.scalar_one_or_none()

        if not session:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Capture session {session_id} not found",
            )

        return session

    @staticmethod
    async def list(
        db: AsyncSession,
        user_id: UUID,
        project_id: UUID | None = None,
        status_filter: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[CaptureSession], int]:
        """
        List capture sessions for a user.

        Args:
            db: Database session
            user_id: ID of the user
            project_id: Optional filter by project
            status_filter: Optional filter by status
            limit: Maximum number of results
            offset: Pagination offset

        Returns:
            Tuple of (sessions list, total count)
        """
        query = select(CaptureSession).filter(CaptureSession.user_id == user_id)

        if project_id:
            query = query.filter(CaptureSession.project_id == project_id)

        if status_filter:
            query = query.filter(CaptureSession.status == status_filter)

        # Get total count
        count_query = select(func.count()).select_from(query.subquery())
        total_result = await db.execute(count_query)
        total = total_result.scalar() or 0

        # Get paginated results
        query = query.order_by(CaptureSession.created_at.desc())
        query = query.limit(limit).offset(offset)

        result = await db.execute(query)
        sessions = result.scalars().all()

        return list(sessions), total

    @staticmethod
    async def update(
        db: AsyncSession,
        session_id: UUID,
        user_id: UUID,
        update_data: CaptureSessionUpdate,
    ) -> CaptureSession:
        """
        Update a capture session.

        Args:
            db: Database session
            session_id: ID of the session
            user_id: ID of the user (for authorization)
            update_data: Update data

        Returns:
            The updated CaptureSession
        """
        session = await SessionRepository.get_by_id(db, session_id, user_id)

        if update_data.name is not None:
            session.name = update_data.name
        if update_data.description is not None:
            session.description = update_data.description
        if update_data.status is not None:
            session.status = update_data.status
            if update_data.status == "completed":
                session.completed_at = datetime.now(UTC)
        if update_data.extra_metadata is not None:
            session.extra_metadata = update_data.extra_metadata

        await db.commit()
        await db.refresh(session)

        logger.info(
            "capture_session_updated",
            session_id=str(session_id),
            status=session.status,
        )

        return session

    @staticmethod
    async def delete(db: AsyncSession, session_id: UUID, user_id: UUID) -> bool:
        """
        Delete a capture session and all related data.

        Args:
            db: Database session
            session_id: ID of the session
            user_id: ID of the user (for authorization)

        Returns:
            True if deleted
        """
        session = await SessionRepository.get_by_id(db, session_id, user_id)

        # Get all screenshots to delete from storage
        result = await db.execute(
            select(CaptureScreenshot).filter(CaptureScreenshot.session_id == session_id)
        )
        screenshots = result.scalars().all()

        # The storage keys of its images. Only this session's own objects: a URL
        # that names any other key is left alone.
        keys: list[str] = []
        for screenshot in screenshots:
            for url in (screenshot.image_url, screenshot.thumbnail_url):
                if not url:
                    continue
                key = object_storage.backend.key_from_object_url(url)
                if key is None or not key.startswith(f"capture/{session_id}/"):
                    logger.warning(
                        "screenshot_file_not_this_sessions",
                        session_id=str(session_id),
                        screenshot_id=str(screenshot.id),
                    )
                elif key not in keys:
                    keys.append(key)

        # Delete session (cascade will handle related records), and stop
        # counting its files towards the user's storage
        await db.delete(session)
        await db.execute(
            delete(StorageUsage).where(
                StorageUsage.user_id == user_id, StorageUsage.file_path.in_(keys)
            )
        )
        await db.commit()

        # The files go last: a failure above must not leave rows whose images
        # are gone. One that cannot be deleted does not stop the others.
        for key in keys:
            try:
                deleted = object_storage.delete_file(key)
            except Exception:
                logger.warning(
                    "failed_to_delete_screenshot_file", key=key, exc_info=True
                )
            else:
                if not deleted:
                    logger.warning("failed_to_delete_screenshot_file", key=key)

        logger.info(
            "capture_session_deleted",
            session_id=str(session_id),
            screenshot_count=len(screenshots),
        )

        return True
