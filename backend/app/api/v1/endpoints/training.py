"""API endpoints for ML training job management."""

import uuid
from datetime import UTC, datetime
from typing import Any

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.models.training_job import TrainingJob, TrainingJobStatus
from app.models.user import User
from app.schemas.training_job import (
    TrainingConfig,
    TrainingEstimate,
    TrainingJobListResponse,
    TrainingJobResponse,
    TrainingJobUpdate,
)

logger = structlog.get_logger(__name__)

router = APIRouter()


async def _abort_arq_job(arq_job_id: str) -> None:
    """Best-effort abort of an ARQ job by ID.

    ARQ exposes ``Job.abort()`` which sets an abort flag the worker
    checks at task-pickup time and returns ``True`` once the job is
    actually aborted. We pass a small timeout so this doesn't block the
    HTTP request — actual cancellation of an in-flight training run is
    driven by the status flag the caller set in the DB.

    Errors are swallowed (logged only) so a Redis hiccup can't prevent
    the user from cancelling/deleting a job they have a status-row for.
    """
    try:
        from arq.jobs import Job

        from app.worker.arq_pool import get_arq_pool

        pool = await get_arq_pool()
        job = Job(job_id=arq_job_id, redis=pool)
        await job.abort(timeout=5)
    except Exception as exc:
        logger.warning(
            "training_job_arq_abort_failed",
            arq_job_id=arq_job_id,
            error=str(exc),
            error_type=type(exc).__name__,
        )


@router.get("/jobs", response_model=TrainingJobListResponse)
async def list_training_jobs(
    project_id: str | None = Query(None, description="Filter by project ID"),
    status_filter: str | None = Query(
        None, alias="status", description="Filter by status"
    ),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=100),
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.current_active_user),
) -> Any:
    """
    List training jobs for the current user.

    Optionally filter by project_id and/or status.
    """
    # Build base query - only show jobs for the current user (or all for superuser)
    query = select(TrainingJob)

    if not current_user.is_superuser:
        query = query.where(TrainingJob.user_id == current_user.id)

    # Apply filters
    if project_id:
        try:
            project_uuid = uuid.UUID(project_id)
            query = query.where(TrainingJob.project_id == project_uuid)
        except ValueError:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid project ID format",
            )

    if status_filter:
        query = query.where(TrainingJob.status == status_filter)

    # Count total before pagination
    count_query = select(func.count()).select_from(query.subquery())
    count_result = await db.execute(count_query)
    total = count_result.scalar() or 0

    # Apply ordering and pagination
    query = query.order_by(desc(TrainingJob.created_at))
    query = query.offset(skip).limit(limit)

    result = await db.execute(query)
    jobs = list(result.scalars().all())

    return TrainingJobListResponse(
        jobs=[TrainingJobResponse.model_validate(job) for job in jobs],
        total=total,
        skip=skip,
        limit=limit,
    )


@router.get("/jobs/{job_id}", response_model=TrainingJobResponse)
async def get_training_job(
    job_id: str,
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.current_active_user),
) -> Any:
    """Get details of a specific training job including status, progress, and logs."""
    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID format",
        )

    result = await db.execute(select(TrainingJob).where(TrainingJob.id == job_uuid))
    job = result.scalar_one_or_none()

    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Training job not found",
        )

    # Check access
    if job.user_id != current_user.id and not current_user.is_superuser:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not enough permissions",
        )

    return job


@router.patch("/jobs/{job_id}", response_model=TrainingJobResponse)
async def update_training_job(
    job_id: str,
    data: TrainingJobUpdate,
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.current_active_user),
) -> Any:
    """
    Update a training job (e.g., progress, logs, status).

    This endpoint is typically called by the training pipeline to report progress.
    """
    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID format",
        )

    result = await db.execute(select(TrainingJob).where(TrainingJob.id == job_uuid))
    job = result.scalar_one_or_none()

    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Training job not found",
        )

    # Check access
    if job.user_id != current_user.id and not current_user.is_superuser:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not enough permissions",
        )

    # Apply updates
    update_data = data.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        if field == "status" and value:
            value = value.value if hasattr(value, "value") else value
            # Update completed_at timestamp if completing
            if value in [
                TrainingJobStatus.COMPLETED.value,
                TrainingJobStatus.FAILED.value,
            ]:
                job.completed_at = datetime.now(UTC)  # type: ignore[assignment]
        setattr(job, field, value)

    await db.commit()
    await db.refresh(job)

    return job


@router.delete("/jobs/{job_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_training_job(
    job_id: str,
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.current_active_user),
) -> None:
    """
    Cancel and delete a training job.

    Running jobs will be cancelled before deletion.
    """
    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID format",
        )

    result = await db.execute(select(TrainingJob).where(TrainingJob.id == job_uuid))
    job = result.scalar_one_or_none()

    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Training job not found",
        )

    # Check access
    if job.user_id != current_user.id and not current_user.is_superuser:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not enough permissions",
        )

    # If the job is queued/running, signal cancellation before deleting.
    # We set the status flag (so a running worker exits its trainer) and
    # best-effort abort the ARQ job (so a queued one is dropped).
    if job.status in (
        TrainingJobStatus.QUEUED.value,
        TrainingJobStatus.RUNNING.value,
    ):
        arq_job_id = job.arq_job_id
        job.status = TrainingJobStatus.CANCELLED.value  # type: ignore[assignment]
        job.completed_at = datetime.now(UTC)  # type: ignore[assignment]
        await db.commit()
        if arq_job_id:
            await _abort_arq_job(str(arq_job_id))

    await db.delete(job)
    await db.commit()

    logger.info(
        "training_job_deleted",
        job_id=job_id,
        user_id=str(current_user.id),
    )


@router.post("/jobs/{job_id}/cancel", response_model=TrainingJobResponse)
async def cancel_training_job(
    job_id: str,
    db: AsyncSession = Depends(deps.get_async_db),
    current_user: User = Depends(deps.current_active_user),
) -> Any:
    """Cancel a running or queued training job."""
    try:
        job_uuid = uuid.UUID(job_id)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid job ID format",
        )

    result = await db.execute(select(TrainingJob).where(TrainingJob.id == job_uuid))
    job = result.scalar_one_or_none()

    if not job:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Training job not found",
        )

    # Check access
    if job.user_id != current_user.id and not current_user.is_superuser:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Not enough permissions",
        )

    # Can only cancel pending, queued, or running jobs
    cancellable_statuses = [
        TrainingJobStatus.PENDING.value,
        TrainingJobStatus.QUEUED.value,
        TrainingJobStatus.RUNNING.value,
    ]
    if job.status not in cancellable_statuses:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot cancel job with status '{job.status}'",
        )

    # Order matters: set status FIRST so the running ARQ task observes
    # cancellation on its next poll (every CANCEL_POLL_SECONDS) and
    # terminates its trainer subprocess cleanly.
    job.status = TrainingJobStatus.CANCELLED.value  # type: ignore[assignment]
    job.completed_at = datetime.now(UTC)  # type: ignore[assignment]
    arq_job_id = job.arq_job_id

    await db.commit()
    await db.refresh(job)

    logger.info(
        "training_job_cancelled",
        job_id=str(job.id),
        user_id=str(current_user.id),
    )

    # Best-effort: also abort the ARQ job if it's still queued or in
    # flight. If the job is already running, the status flag set above
    # is the authoritative cancellation signal — abort just stops a
    # not-yet-started job from being picked up.
    if arq_job_id:
        await _abort_arq_job(str(arq_job_id))

    return job


@router.post("/estimate", response_model=TrainingEstimate)
async def estimate_training(
    config: TrainingConfig,
    annotation_count: int = Query(100, ge=1, description="Number of annotations"),
    current_user: User = Depends(deps.current_active_user),
) -> Any:
    """
    Get an estimate for training time and cost based on configuration.

    This is a rough estimate based on typical training benchmarks.
    """
    # Base time estimates (minutes per 100 annotations per epoch)
    base_time_per_epoch = {
        "detection": 2.0,
        "classification": 0.5,
        "segmentation": 3.0,
    }

    model_type = config.model_type.value
    base_time = base_time_per_epoch.get(model_type, 2.0)

    # Calculate estimated time
    # Scale by number of annotations
    annotation_factor = annotation_count / 100.0

    # Scale by batch size (smaller batches = more iterations = more time)
    batch_factor = 16.0 / config.batch_size

    # Augmentation adds ~30% time
    augmentation_factor = 1.3 if config.augmentation else 1.0

    estimated_minutes = int(
        base_time
        * config.epochs
        * annotation_factor
        * batch_factor
        * augmentation_factor
    )

    # Minimum 5 minutes
    estimated_minutes = max(5, estimated_minutes)

    # Cost estimate (assuming T4 GPU at ~$0.35/hour)
    gpu_cost_per_hour = 0.35
    estimated_cost = (estimated_minutes / 60.0) * gpu_cost_per_hour

    notes = None
    if estimated_minutes > 60:
        notes = (
            "Long training job. Consider using a more powerful GPU for faster results."
        )
    elif annotation_count < 50:
        notes = "Low annotation count. Consider adding more training data for better results."

    return TrainingEstimate(
        estimated_time_minutes=estimated_minutes,
        estimated_cost_usd=round(estimated_cost, 2),
        gpu_type="T4",
        notes=notes,
    )
