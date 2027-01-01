"""API endpoints for Template Capture (click-to-template system)."""

from typing import Annotated, cast
from uuid import UUID, uuid4

import structlog
from fastapi import APIRouter, Depends, HTTPException, status
from qontinui_schemas.commands.click_analysis import (
    TuneProfileRequest,
    TuneProfileResponse,
)
from qontinui_schemas.template_capture import (
    ApplicationProfileCreate,
    ApplicationProfileListResponse,
    ApplicationProfileResponse,
    ApplicationProfileUpdate,
    ApprovedTemplateData,
    CandidateBoundingBox,
    CandidateStatus,
    DetectionStrategyType,
    InferenceConfigSchema,
    TemplateCandidateListResponse,
    TemplateCandidateResponse,
    TemplateCandidateSummary,
    TemplateCandidateUpdate,
    TuningMetrics,
    TuningRequest,
    TuningResult,
)
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_active_user, get_async_db
from app.config.redis_config import get_redis
from app.core.refusal import NextActionKind, RefusalCode, refusal_error
from app.models import ApplicationProfile, TemplateCandidate, User
from app.models.organization import PermissionLevel
from app.models.project import Project
from app.services.permissions.project_access import (
    can_user_access_project,
    get_user_accessible_projects,
)
from app.services.runner import (
    dispatch_or_http_error,
    resolve_runner_for_request,
)
from app.services.runner_websocket_manager import get_runner_websocket_manager

router = APIRouter()
logger = structlog.get_logger(__name__)


_TUNE_PROFILE_ENDPOINT = "/api/v1/template-capture/profiles/{name}/tune"


def _convert_strategies(strategies: list[str] | None) -> list[DetectionStrategyType]:
    """Convert list of strategy strings to DetectionStrategyType enums."""
    if not strategies:
        return []
    return [DetectionStrategyType(s) for s in strategies]


# =============================================================================
# Who may see and change a candidate
# =============================================================================


async def _editable_candidate_id(
    candidate_id: UUID,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
) -> UUID:
    """The candidate named in the path, if the caller may edit its project.

    One 404 answers for a candidate that does not exist, one the caller may not
    see, and one without a project: that one belongs to nobody, superusers
    included. A caller who can view the project but not edit it gets a 403.
    """
    project_id = await db.scalar(
        select(TemplateCandidate.project_id).where(TemplateCandidate.id == candidate_id)
    )
    if project_id is None or not await can_user_access_project(
        db, current_user.id, project_id, PermissionLevel.VIEW
    ):
        raise refusal_error(
            status.HTTP_404_NOT_FOUND,
            RefusalCode.not_found,
            NextActionKind.request_access,
            f"Template candidate {candidate_id} not found, or you do not have "
            "access to its project",
            discriminator="template_candidate_not_accessible",
            target="a project admin",
        )
    if not await can_user_access_project(
        db, current_user.id, project_id, PermissionLevel.EDIT
    ):
        raise refusal_error(
            status.HTTP_403_FORBIDDEN,
            RefusalCode.permission_denied,
            NextActionKind.request_access,
            "You can view this project's template candidates but not change them",
            discriminator="project_level_too_low",
            target="a project admin",
        )
    return candidate_id


EditableCandidateId = Annotated[UUID, Depends(_editable_candidate_id)]


async def _viewable_project_ids(
    db: AsyncSession, user: User, project_id: UUID | None
) -> list[UUID]:
    """The projects a list may show: the one named, or all of the caller's."""
    if project_id is None:
        projects = await get_user_accessible_projects(db, user.id)
        return [cast(UUID, project.id) for project in projects]
    # Looked up first: the access check says yes to a superuser for any id.
    if await db.get(Project, project_id) is None or not await can_user_access_project(
        db, user.id, project_id, PermissionLevel.VIEW
    ):
        raise refusal_error(
            status.HTTP_404_NOT_FOUND,
            RefusalCode.not_found,
            NextActionKind.request_access,
            f"Project {project_id} not found, or you do not have access to it",
            discriminator="project_not_accessible",
            target="a project admin",
        )
    return [project_id]


# =============================================================================
# Template Candidate Endpoints
# =============================================================================


@router.get(
    "/candidates",
    response_model=TemplateCandidateListResponse,
)
async def list_candidates(
    session_id: str | None = None,
    status_filter: CandidateStatus | None = None,
    project_id: UUID | None = None,
    limit: int = 50,
    offset: int = 0,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """List the candidates of the caller's projects, optionally of one project."""
    projects = await _viewable_project_ids(db, current_user, project_id)
    query = select(TemplateCandidate).where(TemplateCandidate.project_id.in_(projects))

    if session_id:
        query = query.where(TemplateCandidate.session_id == session_id)

    if status_filter:
        query = query.where(TemplateCandidate.status == status_filter.value)

    total_result = await db.execute(query)
    total = len(total_result.scalars().all())

    # Get paginated results
    query = query.order_by(TemplateCandidate.created_at.desc())
    query = query.offset(offset).limit(limit)

    result = await db.execute(query)
    candidates = result.scalars().all()

    items = [
        TemplateCandidateSummary(
            id=str(c.id),
            sessionId=c.session_id,
            clickX=c.click_x,
            clickY=c.click_y,
            status=CandidateStatus(c.status),
            confidenceScore=c.confidence_score,
            elementType=c.element_type,
            thumbnailUrl=c.thumbnail_url,
            createdAt=c.created_at.isoformat(),
        )
        for c in candidates
    ]

    return TemplateCandidateListResponse(items=items, total=total)


@router.patch(
    "/candidates/{candidate_id}/approve",
    response_model=TemplateCandidateResponse,
)
async def approve_candidate(
    candidate_id: EditableCandidateId,
    body: TemplateCandidateUpdate | None = None,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """Approve a template candidate with optional boundary adjustment."""
    from datetime import UTC, datetime

    candidate = await db.get_one(TemplateCandidate, candidate_id)

    candidate.status = "approved"
    candidate.reviewed_by_id = current_user.id
    candidate.reviewed_at = datetime.now(UTC)

    if body and body.adjusted_boundary:
        candidate.adjusted_boundary = body.adjusted_boundary.model_dump(by_alias=True)
        candidate.status = "modified"

    await db.commit()
    await db.refresh(candidate)

    return TemplateCandidateResponse(
        id=str(candidate.id),
        sessionId=candidate.session_id,
        projectId=str(candidate.project_id) if candidate.project_id else None,
        clickX=candidate.click_x,
        clickY=candidate.click_y,
        clickButton=candidate.click_button,
        timestamp=candidate.timestamp,
        frameNumber=candidate.frame_number,
        primaryBoundary=CandidateBoundingBox(**candidate.primary_boundary),
        status=CandidateStatus(candidate.status),
        confidenceScore=candidate.confidence_score,
        elementType=candidate.element_type,
        applicationHint=candidate.application_name,
        pixelDataUrl=candidate.pixel_data_url,
        thumbnailUrl=candidate.thumbnail_url,
        createdAt=candidate.created_at.isoformat(),
    )


@router.patch(
    "/candidates/{candidate_id}/reject",
    response_model=TemplateCandidateResponse,
)
async def reject_candidate(
    candidate_id: EditableCandidateId,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """Reject a template candidate as false positive."""
    from datetime import UTC, datetime

    candidate = await db.get_one(TemplateCandidate, candidate_id)

    candidate.status = "rejected"
    candidate.reviewed_by_id = current_user.id
    candidate.reviewed_at = datetime.now(UTC)

    await db.commit()
    await db.refresh(candidate)

    return TemplateCandidateResponse(
        id=str(candidate.id),
        sessionId=candidate.session_id,
        projectId=str(candidate.project_id) if candidate.project_id else None,
        clickX=candidate.click_x,
        clickY=candidate.click_y,
        clickButton=candidate.click_button,
        timestamp=candidate.timestamp,
        frameNumber=candidate.frame_number,
        primaryBoundary=CandidateBoundingBox(**candidate.primary_boundary),
        status=CandidateStatus(candidate.status),
        confidenceScore=candidate.confidence_score,
        elementType=candidate.element_type,
        applicationHint=candidate.application_name,
        pixelDataUrl=candidate.pixel_data_url,
        thumbnailUrl=candidate.thumbnail_url,
        createdAt=candidate.created_at.isoformat(),
    )


# =============================================================================
# Application Profile Endpoints
# =============================================================================


@router.get(
    "/profiles",
    response_model=ApplicationProfileListResponse,
)
async def list_profiles(
    limit: int = 50,
    offset: int = 0,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """List all application profiles."""
    # Get total count
    count_result = await db.execute(select(ApplicationProfile))
    total = len(count_result.scalars().all())

    # Get paginated results
    query = select(ApplicationProfile).order_by(ApplicationProfile.name)
    query = query.offset(offset).limit(limit)

    result = await db.execute(query)
    profiles = result.scalars().all()

    items = [
        ApplicationProfileResponse(
            id=str(p.id),
            name=p.name,
            inferenceConfig=InferenceConfigSchema(**(p.inference_config or {})),
            preferredStrategies=_convert_strategies(p.preferred_strategies),
            avgElementSize=p.avg_element_size or [60, 30],
            tuningMetrics=(
                TuningMetrics(**(p.tuning_metrics or {})) if p.tuning_metrics else None
            ),
            successRate=p.success_rate,
            sampleCount=p.sample_count,
            createdAt=p.created_at.isoformat(),
            updatedAt=p.updated_at.isoformat(),
        )
        for p in profiles
    ]

    return ApplicationProfileListResponse(items=items, total=total)


@router.post(
    "/profiles",
    response_model=ApplicationProfileResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_profile(
    profile_data: ApplicationProfileCreate,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """Create a new application profile."""
    # Check if name already exists
    result = await db.execute(
        select(ApplicationProfile).where(ApplicationProfile.name == profile_data.name)
    )
    existing = result.scalar_one_or_none()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Profile with name '{profile_data.name}' already exists",
        )

    profile = ApplicationProfile(
        name=profile_data.name,
        inference_config=(
            profile_data.inference_config.model_dump(by_alias=True)
            if profile_data.inference_config
            else {}
        ),
    )
    db.add(profile)
    await db.commit()
    await db.refresh(profile)

    return ApplicationProfileResponse(
        id=str(profile.id),
        name=profile.name,
        inferenceConfig=InferenceConfigSchema(**(profile.inference_config or {})),
        preferredStrategies=_convert_strategies(profile.preferred_strategies),
        avgElementSize=profile.avg_element_size or [60, 30],
        tuningMetrics=None,
        successRate=profile.success_rate,
        sampleCount=profile.sample_count,
        createdAt=profile.created_at.isoformat(),
        updatedAt=profile.updated_at.isoformat(),
    )


@router.get(
    "/profiles/{name}",
    response_model=ApplicationProfileResponse,
)
async def get_profile(
    name: str,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """Get an application profile by name."""
    result = await db.execute(
        select(ApplicationProfile).where(ApplicationProfile.name == name)
    )
    profile = result.scalar_one_or_none()

    if not profile:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Profile '{name}' not found",
        )

    return ApplicationProfileResponse(
        id=str(profile.id),
        name=profile.name,
        inferenceConfig=InferenceConfigSchema(**(profile.inference_config or {})),
        preferredStrategies=_convert_strategies(profile.preferred_strategies),
        avgElementSize=profile.avg_element_size or [60, 30],
        tuningMetrics=(
            TuningMetrics(**(profile.tuning_metrics or {}))
            if profile.tuning_metrics
            else None
        ),
        successRate=profile.success_rate,
        sampleCount=profile.sample_count,
        createdAt=profile.created_at.isoformat(),
        updatedAt=profile.updated_at.isoformat(),
    )


@router.patch(
    "/profiles/{name}",
    response_model=ApplicationProfileResponse,
)
async def update_profile(
    name: str,
    update_data: ApplicationProfileUpdate,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """Update an application profile."""
    result = await db.execute(
        select(ApplicationProfile).where(ApplicationProfile.name == name)
    )
    profile = result.scalar_one_or_none()

    if not profile:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Profile '{name}' not found",
        )

    if update_data.name:
        profile.name = update_data.name

    if update_data.inference_config:
        profile.inference_config = update_data.inference_config.model_dump(
            by_alias=True
        )

    if update_data.preferred_strategies:
        profile.preferred_strategies = [
            s.value for s in update_data.preferred_strategies
        ]

    await db.commit()
    await db.refresh(profile)

    return ApplicationProfileResponse(
        id=str(profile.id),
        name=profile.name,
        inferenceConfig=InferenceConfigSchema(**(profile.inference_config or {})),
        preferredStrategies=_convert_strategies(profile.preferred_strategies),
        avgElementSize=profile.avg_element_size or [60, 30],
        tuningMetrics=(
            TuningMetrics(**(profile.tuning_metrics or {}))
            if profile.tuning_metrics
            else None
        ),
        successRate=profile.success_rate,
        sampleCount=profile.sample_count,
        createdAt=profile.created_at.isoformat(),
        updatedAt=profile.updated_at.isoformat(),
    )


@router.post(
    "/profiles/{name}/tune",
    response_model=TuningResult,
)
async def tune_profile(
    name: str,
    tuning_request: TuningRequest,
    runner_id: UUID | None = None,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """Trigger tuning for an application profile.

    This endpoint accepts screenshot URLs and dispatches tuning to the
    user's currently-connected qontinui-runner over the
    ``runner_command_ws`` WebSocket relay (command
    ``click_analysis.tune_profile``). The runner downloads the
    screenshots directly from the supplied URLs (typically presigned S3
    URLs), runs ``qontinui.discovery.click_analysis.ApplicationTuner``,
    and returns the resulting ``TuningResult`` payload. Web does not
    pre-fetch screenshot bytes.

    The tuning process:

    1. Runner downloads screenshots from the provided URLs.
    2. Runner runs ``ApplicationTuner.tune_from_samples`` to find
       optimal detection parameters.
    3. Web returns the ``TuningResult`` payload (metrics, strategy
       rankings, optimised config).

    **Runner selection:**

    - If ``?runner_id=<uuid>`` is provided, that runner is used (must
      belong to the current user).
    - Otherwise the user's most-recently-heartbeat-active connected
      runner is selected.
    - If no runner is connected, the endpoint returns 503 with the
      ``no_runner_connected`` envelope.
    - On runner-side timeout (60s ceiling), returns 504.

    The profile name is forwarded to the runner for logging context
    only; the runner is stateless w.r.t. the profile row.
    """
    redis = await get_redis()
    manager = await get_runner_websocket_manager(redis)

    runner = await resolve_runner_for_request(
        runner_id, current_user.id, db, manager, _TUNE_PROFILE_ENDPOINT
    )

    known_elements_payload = [
        e.model_dump(mode="json") for e in (tuning_request.known_elements or [])
    ]

    request_id = uuid4()
    cmd = TuneProfileRequest(
        request_id=request_id,
        project_id=None,
        profile_name=name,
        screenshot_urls=tuning_request.screenshot_urls,
        known_elements=known_elements_payload,
    ).model_dump(mode="json")

    logger.info(
        "tune_profile_dispatch",
        runner_id=str(runner.id),
        request_id=str(request_id),
        profile_name=name,
        screenshot_count=len(tuning_request.screenshot_urls),
        known_element_count=len(known_elements_payload),
    )

    raw_response = await dispatch_or_http_error(
        manager,
        runner,
        cmd,
        request_id,
        _TUNE_PROFILE_ENDPOINT,
        60.0,
        "tune_profile",
        log=logger,
    )

    if raw_response.get("error"):
        logger.error(
            "tune_profile_runner_error",
            runner_id=str(runner.id),
            request_id=str(request_id),
            error=raw_response.get("error"),
            message=raw_response.get("message"),
        )
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail={
                "error": "runner_error",
                "runner_error": raw_response.get("error"),
                "message": raw_response.get("message") or "Runner returned an error.",
            },
        )

    response = TuneProfileResponse.model_validate(raw_response)

    logger.info(
        "tune_profile_completed",
        runner_id=str(runner.id),
        request_id=str(request_id),
        profile_name=name,
        success=response.tuning_result.get("success"),
    )

    return TuningResult.model_validate(response.tuning_result)


# =============================================================================
# State Machine Generation Endpoints
# =============================================================================


@router.get(
    "/candidates/approved/export",
    response_model=list[ApprovedTemplateData],
)
async def export_approved_candidates(
    session_id: str | None = None,
    project_id: UUID | None = None,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """Export approved candidates as ApprovedTemplateData for state machine generation.

    This endpoint fetches approved (and modified) candidates from the database
    and returns them in a format ready for the runner's generate_state_machine command.

    Args:
        session_id: Filter by capture session
        project_id: Filter by project; without it, all of the caller's projects

    Returns:
        List of ApprovedTemplateData ready for state machine generation
    """
    projects = await _viewable_project_ids(db, current_user, project_id)
    query = select(TemplateCandidate).where(
        TemplateCandidate.project_id.in_(projects),
        TemplateCandidate.status.in_(["approved", "modified"]),
    )

    if session_id:
        query = query.where(TemplateCandidate.session_id == session_id)

    query = query.order_by(TemplateCandidate.timestamp)

    result = await db.execute(query)
    candidates = result.scalars().all()

    approved_templates = []
    for c in candidates:
        # Use adjusted boundary if available, otherwise primary
        boundary_data = (
            c.adjusted_boundary if c.adjusted_boundary else c.primary_boundary
        )
        boundary = CandidateBoundingBox(**boundary_data)

        # Get state hint from metadata if set
        state_hint = None
        if c.user_metadata:
            state_hint = c.user_metadata.get("state_hint")

        # Get name from metadata if set
        name = None
        if c.user_metadata:
            name = c.user_metadata.get("name")

        approved_templates.append(
            ApprovedTemplateData(
                id=str(c.id),
                sessionId=c.session_id,
                clickX=c.click_x,
                clickY=c.click_y,
                clickTimestamp=c.timestamp,
                frameNumber=c.frame_number,
                boundary=boundary,
                name=name,
                stateHint=state_hint,
                elementType=c.element_type or "unknown",
                confidence=c.confidence_score,
                approvedAt=c.reviewed_at.isoformat() if c.reviewed_at else None,
                metadata=c.user_metadata,
            )
        )

    return approved_templates


@router.patch(
    "/candidates/{candidate_id}/state-hint",
    response_model=TemplateCandidateResponse,
)
async def set_candidate_state_hint(
    candidate_id: EditableCandidateId,
    state_hint: str,
    current_user: User = Depends(current_active_user),
    db: AsyncSession = Depends(get_async_db),
):
    """Set the state hint for a candidate.

    The state hint is used during state machine generation to group
    templates that belong to the same state.
    """
    candidate = await db.get_one(TemplateCandidate, candidate_id)

    # Update metadata with state hint
    if candidate.user_metadata is None:
        candidate.user_metadata = {}
    candidate.user_metadata["state_hint"] = state_hint

    await db.commit()
    await db.refresh(candidate)

    return TemplateCandidateResponse(
        id=str(candidate.id),
        sessionId=candidate.session_id,
        projectId=str(candidate.project_id) if candidate.project_id else None,
        clickX=candidate.click_x,
        clickY=candidate.click_y,
        clickButton=candidate.click_button,
        timestamp=candidate.timestamp,
        frameNumber=candidate.frame_number,
        primaryBoundary=CandidateBoundingBox(**candidate.primary_boundary),
        status=CandidateStatus(candidate.status),
        confidenceScore=candidate.confidence_score,
        elementType=candidate.element_type,
        applicationHint=candidate.application_name,
        pixelDataUrl=candidate.pixel_data_url,
        thumbnailUrl=candidate.thumbnail_url,
        createdAt=candidate.created_at.isoformat(),
    )
