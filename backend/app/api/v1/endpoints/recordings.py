"""
API endpoints for recording management and automated state discovery.

Handles recording uploads, processing status, and state structure discovery.
"""

import asyncio
import json
from typing import cast
from uuid import UUID

import structlog
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.crud.project import get_project
from app.models.organization import PermissionLevel
from app.models.recording import Recording, RecordingStatus
from app.models.user import User
from app.repositories.recording import recording_repository
from app.schemas.recording import (
    DiscoveredStateStructure,
    FrameResponse,
    ProcessingJobStatus,
    RecordingListResponse,
    RecordingResponse,
    UploadResponse,
)
from app.services.permission_service import permission_service
from app.services.recording.storage_manager import RecordingStorageManager
from app.services.recording_service import recording_service

logger = structlog.get_logger(__name__)
router = APIRouter()


def _parse_id(value: str) -> UUID | None:
    try:
        return UUID(value)
    except ValueError:
        return None


async def _require_project_access(
    db: AsyncSession, user: User, project_id: str, level: PermissionLevel
) -> UUID:
    """The parsed id, or 404 unless ``user`` has ``level`` on the project."""
    parsed_id = _parse_id(project_id)
    # A superuser passes the access check for any id, so the project is looked up too.
    if (
        parsed_id is None
        or not await permission_service.can_user_access_project(
            db,
            user.id,  # type: ignore[arg-type]
            parsed_id,
            level,
        )
        or await get_project(db, parsed_id) is None
    ):
        raise HTTPException(status_code=404, detail="Project not found")
    return parsed_id


async def _get_accessible_recording(
    db: AsyncSession, user: User, recording_id: str, level: PermissionLevel
) -> Recording:
    """The recording, or 404 unless ``user`` has ``level`` on its project."""
    parsed_id = _parse_id(recording_id)
    recording = parsed_id and await recording_repository.get_by_id(db, str(parsed_id))
    if not recording or not await permission_service.can_user_access_project(
        db,
        user.id,  # type: ignore[arg-type]
        recording.project_id,  # type: ignore[arg-type]
        level,
    ):
        raise HTTPException(status_code=404, detail="Recording not found")
    return recording


# ============================================================================
# Upload Endpoints
# ============================================================================


@router.post("/upload", response_model=UploadResponse)
async def upload_recording(
    project_id: str = Form(...),
    file: UploadFile = File(...),
    description: str | None = Form(None),
    tags: str | None = Form(None),  # JSON string
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.get_current_user_async),
) -> UploadResponse:
    """
    Upload a recording (ZIP format or JSON).

    Supports two formats:
    1. ZIP archive with frames/, metadata.json, interactions.json, context.json
    2. JSON file with embedded recording data

    Returns:
        UploadResponse with recording details and status
    """
    logger.info(
        "recording_upload_request",
        user_id=str(current_user.id),
        project_id=project_id,
        filename=file.filename,
    )

    try:
        # The files are stored under the id as Postgres writes it, where deleting
        # the project looks for them.
        project_id = str(
            await _require_project_access(
                db, current_user, project_id, PermissionLevel.EDIT
            )
        )

        # Parse tags if provided
        tag_list: list[str] = []
        if tags:
            try:
                tag_list = json.loads(tags)
            except json.JSONDecodeError:
                logger.warning(f"Failed to parse tags: {tags}")

        # Process based on file type
        if not file.filename:
            raise HTTPException(status_code=400, detail="No filename provided")

        if file.filename.endswith(".zip"):
            recording, metadata = await recording_service.extract_zip_recording(
                file, project_id, str(current_user.id), db
            )
        elif file.filename.endswith(".json"):
            recording, metadata = await recording_service.extract_json_recording(
                file, project_id, str(current_user.id), db
            )
        else:
            raise HTTPException(
                status_code=400,
                detail="Unsupported file format. Please upload a ZIP or JSON file.",
            )

        # Update description and tags if provided
        if description:
            recording.description = description  # type: ignore[assignment]
        if tag_list:
            recording.tags = tag_list  # type: ignore[assignment]

        await db.commit()

        logger.info(
            "recording_upload_complete",
            user_id=str(current_user.id),
            project_id=project_id,
            recording_id=str(recording.id),
        )

        return UploadResponse(
            success=True,
            recording_id=str(recording.id),
            uploaded_at=recording.created_at,  # type: ignore[arg-type]
            size_bytes=recording.upload_size_bytes,  # type: ignore[arg-type]
            frame_count=recording.total_frames,  # type: ignore[arg-type]
            interaction_count=recording.total_interactions,  # type: ignore[arg-type]
            status=recording.status,  # type: ignore[arg-type]
            validation_errors=recording.validation_errors or [],  # type: ignore[arg-type]
            validation_warnings=recording.validation_warnings or [],  # type: ignore[arg-type]
            message="Recording uploaded successfully",
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error uploading recording: {str(e)}", exc_info=True)
        raise HTTPException(
            status_code=500, detail=f"Failed to upload recording: {str(e)}"
        )


# ============================================================================
# List/Get Endpoints
# ============================================================================


@router.get("", response_model=RecordingListResponse)
async def list_recordings(
    project_id: str | None = None,
    status: RecordingStatus | None = None,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.get_current_user_async),
) -> RecordingListResponse:
    """
    List recordings with optional filtering.

    Supports filtering by project_id and status, with pagination. Without a
    project_id, lists those of the projects the user owns or was given access to.

    Returns:
        RecordingListResponse with paginated recording list
    """
    logger.info(
        "list_recordings_request",
        user_id=str(current_user.id),
        project_id=project_id,
        status=status.value if status else None,
    )

    if project_id:
        project_ids = [
            await _require_project_access(
                db, current_user, project_id, PermissionLevel.VIEW
            )
        ]
    else:
        projects = await permission_service.get_user_accessible_projects(
            db,
            current_user.id,  # type: ignore[arg-type]
        )
        project_ids = [project.id for project in projects]  # type: ignore[misc]

    recordings, total = await recording_repository.list_recordings(
        db, project_ids, status=status, skip=skip, limit=limit
    )

    # Build response
    recording_responses = [
        recording_service.build_recording_response(rec) for rec in recordings
    ]

    logger.info(
        "list_recordings_complete",
        user_id=str(current_user.id),
        total=total,
        returned=len(recording_responses),
    )

    return RecordingListResponse(
        recordings=recording_responses,
        total=total,
        page=skip // limit,
        page_size=limit,
    )


@router.get("/{recording_id}", response_model=RecordingResponse)
async def get_recording(
    recording_id: str,
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.get_current_user_async),
) -> RecordingResponse:
    """
    Get recording details.

    Returns:
        RecordingResponse with full recording details
    """
    logger.info(
        "get_recording_request",
        user_id=str(current_user.id),
        recording_id=recording_id,
    )

    recording = await _get_accessible_recording(
        db, current_user, recording_id, PermissionLevel.VIEW
    )

    return recording_service.build_recording_response(recording)


# ============================================================================
# Processing Endpoints
# ============================================================================


@router.post("/{recording_id}/process")
async def start_processing(
    recording_id: str,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.get_current_user_async),
):
    """
    Start processing a recording to discover states.

    NOTE: This endpoint is deprecated. Recording processing has been moved to the
    qontinui library. Use the qontinui API for state discovery operations.
    """
    raise HTTPException(
        status_code=501,
        detail="Recording processing has been moved to qontinui library. "
        "This endpoint is deprecated and will be removed in a future version.",
    )


@router.get("/{recording_id}/status", response_model=ProcessingJobStatus)
async def get_processing_status(
    recording_id: str,
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.get_current_user_async),
) -> ProcessingJobStatus:
    """
    Get processing status for a recording.

    Returns:
        ProcessingJobStatus with current processing state
    """
    logger.info(
        "get_processing_status_request",
        user_id=str(current_user.id),
        recording_id=recording_id,
    )

    recording = await _get_accessible_recording(
        db, current_user, recording_id, PermissionLevel.VIEW
    )

    return recording_service.build_processing_status(recording)


# ============================================================================
# Frame Endpoints
# ============================================================================


@router.get("/{recording_id}/frames", response_model=list[FrameResponse])
async def get_recording_frames(
    recording_id: str,
    skip: int = Query(0, ge=0),
    limit: int = Query(100, ge=1, le=1000),
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.get_current_user_async),
) -> list[FrameResponse]:
    """
    Get frames for a recording.

    Supports pagination. Presigned URLs are regenerated if expired.

    Returns:
        List of FrameResponse with frame details and presigned URLs
    """
    logger.info(
        "get_recording_frames_request",
        user_id=str(current_user.id),
        recording_id=recording_id,
    )

    recording = await _get_accessible_recording(
        db, current_user, recording_id, PermissionLevel.VIEW
    )

    # Get frames
    frames = await recording_repository.get_frames(db, str(recording.id), skip, limit)

    # Regenerate presigned URLs if expired
    await recording_repository.refresh_frame_urls(db, frames)

    # Build response
    frame_responses = [
        recording_service.build_frame_response(frame) for frame in frames
    ]

    logger.info(
        "get_recording_frames_complete",
        user_id=str(current_user.id),
        recording_id=recording_id,
        frame_count=len(frame_responses),
    )

    return frame_responses


# ============================================================================
# State Structure Endpoints
# ============================================================================


@router.get("/{recording_id}/state-structure", response_model=DiscoveredStateStructure)
async def get_discovered_state_structure(
    recording_id: str,
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.get_current_user_async),
) -> DiscoveredStateStructure:
    """
    Get discovered state structure for a recording.

    Only available for completed recordings. Returns discovered states,
    transitions, and statistics.

    Returns:
        DiscoveredStateStructure with states, transitions, and stats
    """
    logger.info(
        "get_state_structure_request",
        user_id=str(current_user.id),
        recording_id=recording_id,
    )

    recording = await _get_accessible_recording(
        db, current_user, recording_id, PermissionLevel.VIEW
    )

    if not recording.is_completed:
        raise HTTPException(
            status_code=400, detail="Recording processing not completed"
        )

    # Get discovered states and transitions
    states = await recording_repository.get_discovered_states(db, str(recording.id))
    transitions = await recording_repository.get_discovered_transitions(
        db, str(recording.id)
    )

    # Build response
    state_responses = [recording_service.build_state_response(s) for s in states]
    transition_responses = [
        recording_service.build_transition_response(t) for t in transitions
    ]

    # Build stats
    stats = {
        "total_states": len(states),
        "total_transitions": len(transitions),
        "high_confidence_states": sum(
            1 for s in states if s.confidence and s.confidence > 0.8
        ),
        "medium_confidence_states": sum(
            1 for s in states if s.confidence and 0.5 <= s.confidence <= 0.8
        ),
        "low_confidence_states": sum(
            1 for s in states if s.confidence and s.confidence < 0.5
        ),
        "approved_states": sum(1 for s in states if s.user_approved),
        "approved_transitions": sum(1 for t in transitions if t.user_approved),
    }

    logger.info(
        "get_state_structure_complete",
        user_id=str(current_user.id),
        recording_id=recording_id,
        state_count=len(states),
        transition_count=len(transitions),
    )

    return DiscoveredStateStructure(
        recording_id=str(recording.id),
        states=state_responses,
        transitions=transition_responses,
        stats=stats,
        confidence=recording.discovery_confidence,  # type: ignore[arg-type]
    )


# ============================================================================
# Delete Endpoints
# ============================================================================


@router.delete("/{recording_id}")
async def delete_recording(
    recording_id: str,
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.get_current_user_async),
):
    """
    Delete a recording and all associated data.

    Deletes S3 files and database records (cascades to frames, interactions, etc.).

    Returns:
        Success message
    """
    logger.info(
        "delete_recording_request",
        user_id=str(current_user.id),
        recording_id=recording_id,
    )

    recording = await _get_accessible_recording(
        db, current_user, recording_id, PermissionLevel.EDIT
    )

    # The row goes first (its related records with it): a refused delete must not
    # leave a recording whose files are already gone.
    s3_prefix = cast(str | None, recording.s3_prefix)
    await recording_repository.delete_recording(db, recording)

    deleted_count = await asyncio.to_thread(
        RecordingStorageManager.delete_recording_files, s3_prefix
    )
    logger.info(
        "recording_files_deleted",
        recording_id=recording_id,
        deleted_count=deleted_count,
    )

    logger.info(
        "delete_recording_complete",
        user_id=str(current_user.id),
        recording_id=recording_id,
    )

    return {"success": True, "message": "Recording deleted successfully"}
