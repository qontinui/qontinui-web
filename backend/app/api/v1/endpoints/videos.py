"""
Video retrieval and deletion endpoints for automation sessions.

Hands out presigned URLs for the videos stored earlier. No route stores a new one.
"""

from typing import Any

import structlog
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.models.automation_video import AutomationVideo
from app.models.user import User
from app.services.object_storage import object_storage
from app.services.storage_service import StorageService

logger = structlog.get_logger(__name__)

router = APIRouter()

# Presigned URL expiration: 1 hour
VIDEO_PRESIGNED_URL_EXPIRATION = 60 * 60  # 3600 seconds


@router.get("/sessions/{session_id}/video")
async def get_session_video(
    *,
    db: AsyncSession = Depends(get_async_db),
    session_id: str,
    current_user: User = Depends(get_current_active_user_async),
) -> Any:
    """
    Retrieve video information for an automation session.

    Generates a fresh presigned URL for video access.

    Args:
        db: Database session
        session_id: Session identifier
        current_user: Current authenticated user

    Returns:
        Dictionary with:
        - video_id: Database record ID
        - session_id: Session identifier
        - s3_key: S3 storage key
        - presigned_url: Temporary URL for accessing the video (1 hour)
        - duration_seconds: Video duration
        - fps: Frames per second
        - quality: Video quality
        - size: File size in bytes
        - created_at: Upload timestamp
        - expires_in_seconds: Presigned URL expiration time

    Raises:
        HTTPException: If video not found or access denied
    """
    logger.info(
        "video_retrieval_request",
        user_id=str(current_user.id),
        session_id=session_id,
    )

    # Retrieve video record
    result = await db.execute(
        select(AutomationVideo).filter(
            AutomationVideo.session_id == session_id,
            AutomationVideo.user_id == current_user.id,
        )
    )
    video = result.scalar_one_or_none()

    if not video:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Video not found for session {session_id}",
        )

    # Verify file exists in S3
    try:
        s3_key = str(video.s3_key)
        exists = object_storage.file_exists(s3_key)
        if not exists:
            logger.error(
                "video_file_missing_in_s3",
                video_id=video.id,
                s3_key=s3_key,
            )
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Video file not found in storage",
            )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(
            "s3_video_exists_check_failed",
            video_id=video.id,
            s3_key=str(video.s3_key),
            error=str(e),
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to verify video existence",
        )

    # Generate presigned URL
    try:
        presigned_url = object_storage.generate_presigned_url(
            str(video.s3_key), expiration=VIDEO_PRESIGNED_URL_EXPIRATION
        )
    except Exception as e:
        logger.error(
            "video_presigned_url_generation_failed",
            video_id=video.id,
            s3_key=video.s3_key,
            error=str(e),
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to generate video URL",
        )

    logger.info(
        "video_retrieval_complete",
        user_id=str(current_user.id),
        session_id=session_id,
        video_id=video.id,
    )

    return {
        "video_id": video.id,
        "session_id": video.session_id,
        "s3_key": video.s3_key,
        "presigned_url": presigned_url,
        "duration_seconds": video.duration_seconds,
        "fps": video.fps,
        "quality": video.quality,
        "size": video.file_size_bytes,
        "created_at": video.created_at.isoformat(),
        "expires_in_seconds": VIDEO_PRESIGNED_URL_EXPIRATION,
    }


@router.delete("/sessions/{session_id}/video")
async def delete_session_video(
    *,
    db: AsyncSession = Depends(get_async_db),
    session_id: str,
    current_user: User = Depends(get_current_active_user_async),
) -> Any:
    """
    Delete a video recording for an automation session.

    Args:
        db: Database session
        session_id: Session identifier
        current_user: Current authenticated user

    Returns:
        Success message

    Raises:
        HTTPException: If video not found or access denied
    """
    logger.info(
        "video_deletion_request",
        user_id=str(current_user.id),
        session_id=session_id,
    )

    # Retrieve video record
    result = await db.execute(
        select(AutomationVideo).filter(
            AutomationVideo.session_id == session_id,
            AutomationVideo.user_id == current_user.id,
        )
    )
    video = result.scalar_one_or_none()

    if not video:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Video not found for session {session_id}",
        )

    s3_key = str(video.s3_key)

    # Delete from S3
    try:
        success = object_storage.delete_file(s3_key)
        if not success:
            logger.warning(
                "s3_video_delete_failed",
                video_id=video.id,
                s3_key=s3_key,
            )
    except Exception as e:
        logger.error(
            "s3_video_delete_error",
            video_id=video.id,
            s3_key=s3_key,
            error=str(e),
        )

    # Delete database record
    try:
        await db.delete(video)
        await db.commit()

        logger.info(
            "video_record_deleted",
            video_id=video.id,
            session_id=session_id,
        )
    except Exception as e:
        logger.error(
            "video_record_deletion_failed",
            video_id=video.id,
            error=str(e),
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to delete video record",
        )

    # Delete storage tracking record
    try:
        await StorageService.delete_file_record(
            db=db, file_path=s3_key, user_id=current_user.id
        )
    except Exception as e:
        logger.error(
            "video_storage_tracking_deletion_failed",
            s3_key=s3_key,
            error=str(e),
        )

    logger.info(
        "video_deletion_complete",
        user_id=str(current_user.id),
        session_id=session_id,
    )

    return {
        "message": "Video deleted successfully",
        "session_id": session_id,
        "s3_key": s3_key,
    }
