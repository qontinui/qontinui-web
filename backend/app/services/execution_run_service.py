"""
Service for execution run business logic.

Handles run creation, completion, action reporting, analytics,
and response mapping. Separates business logic from HTTP handling.
"""

import json
from datetime import date, datetime
from typing import Any
from uuid import UUID, uuid4

import structlog

# Import schemas from qontinui-schemas
from qontinui_schemas.api.execution import (
    ActionExecutionBatch,
    ActionExecutionBatchResponse,
    ActionExecutionListResponse,
    ActionExecutionResponse,
    ActionReliabilityStats,
    ActionStatus,
    ActionType,
    CostTrendDataPoint,
    CostTrendResponse,
    CoverageData,
    ExecutionRunCompleteResponse,
    ExecutionRunDetail,
    ExecutionRunListResponse,
    ExecutionRunResponse,
    ExecutionStats,
    ExecutionTrendDataPoint,
    ExecutionTrendResponse,
    ExecutionWorkflowMetadata,
    LLMCostSummary,
    ModelCostBreakdown,
    Pagination,
    RunnerMetadata,
    RunStatus,
    RunType,
)
from qontinui_schemas.common import utc_now
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.redis_config import get_redis
from app.middleware.error_handler import ConflictError
from app.models.action_execution import (
    ActionExecution,
    ActionExecutionStatus,
    ActionExecutionType,
)
from app.models.execution_run import ExecutionRun, ExecutionRunStatus, ExecutionRunType
from app.repositories.action_execution import ActionExecutionRepository
from app.repositories.execution_run import ExecutionRunRepository
from app.schemas.execution import ExecutionRunEnd, ExecutionRunStart

logger = structlog.get_logger(__name__)

# In a run's ``configuration`` while its end is the web's own and not its runner's.
ENDED_BY_WEB = {"ended_by": "web"}

# What the ``duration_seconds`` column can hold.
MAX_DURATION_SECONDS = 2**31 - 1

_ENDED = frozenset(
    {
        ExecutionRunStatus.COMPLETED,
        ExecutionRunStatus.FAILED,
        ExecutionRunStatus.TIMEOUT,
        ExecutionRunStatus.CANCELLED,
    }
)


def _is_ended_by_runner(run: ExecutionRun) -> bool:
    return run.status in _ENDED and not (
        ENDED_BY_WEB.items() <= (run.configuration or {}).items()
    )


def _seconds_between(started_at: datetime, ended_at: datetime) -> int:
    """A run's duration. The two times can come from two clocks."""
    seconds = int((ended_at - started_at).total_seconds())
    return min(max(seconds, 0), MAX_DURATION_SECONDS)


def _is_same_end(run: ExecutionRun, end: ExecutionRunEnd) -> bool:
    coverage = CoverageData(**run.coverage_data) if run.coverage_data else None
    return (
        run.status == _map_run_status_to_model(end.status)
        and run.ended_at == end.ended_at
        and run.error_message == end.error_message
        and ExecutionStats(**run.stats) == end.stats
        and coverage == end.coverage
    )


# =============================================================================
# Type Mapping Functions
# =============================================================================


def _map_run_type_to_model(run_type: RunType) -> ExecutionRunType:
    """Map schema RunType to model ExecutionRunType."""
    mapping = {
        RunType.QA_TEST: ExecutionRunType.QA_TEST,
        RunType.INTEGRATION_TEST: ExecutionRunType.INTEGRATION_TEST,
        RunType.LIVE_AUTOMATION: ExecutionRunType.LIVE_AUTOMATION,
        RunType.RECORDING: ExecutionRunType.RECORDING,
        RunType.DEBUG: ExecutionRunType.DEBUG,
    }
    return mapping.get(run_type, ExecutionRunType.LIVE_AUTOMATION)


def _map_run_status_to_model(run_status: RunStatus) -> ExecutionRunStatus:
    """Map schema RunStatus to model ExecutionRunStatus."""
    mapping = {
        RunStatus.PENDING: ExecutionRunStatus.PENDING,
        RunStatus.RUNNING: ExecutionRunStatus.RUNNING,
        RunStatus.COMPLETED: ExecutionRunStatus.COMPLETED,
        RunStatus.FAILED: ExecutionRunStatus.FAILED,
        RunStatus.TIMEOUT: ExecutionRunStatus.TIMEOUT,
        RunStatus.CANCELLED: ExecutionRunStatus.CANCELLED,
        RunStatus.PAUSED: ExecutionRunStatus.PAUSED,
    }
    return mapping.get(run_status, ExecutionRunStatus.RUNNING)


def _map_action_type_to_model(action_type: ActionType) -> ActionExecutionType:
    """Map schema ActionType to model ActionExecutionType."""
    mapping = {
        ActionType.FIND: ActionExecutionType.FIND,
        ActionType.CLICK: ActionExecutionType.CLICK,
        ActionType.DOUBLE_CLICK: ActionExecutionType.DOUBLE_CLICK,
        ActionType.RIGHT_CLICK: ActionExecutionType.RIGHT_CLICK,
        ActionType.TYPE: ActionExecutionType.TYPE,
        ActionType.KEY_PRESS: ActionExecutionType.KEY_PRESS,
        ActionType.SCROLL: ActionExecutionType.SCROLL,
        ActionType.DRAG: ActionExecutionType.DRAG,
        ActionType.WAIT: ActionExecutionType.WAIT,
        ActionType.GO_TO_STATE: ActionExecutionType.GO_TO_STATE,
        ActionType.CUSTOM: ActionExecutionType.CUSTOM,
    }
    return mapping.get(action_type, ActionExecutionType.CUSTOM)


def _map_action_status_to_model(action_status: ActionStatus) -> ActionExecutionStatus:
    """Map schema ActionStatus to model ActionExecutionStatus."""
    mapping = {
        ActionStatus.SUCCESS: ActionExecutionStatus.SUCCESS,
        ActionStatus.FAILED: ActionExecutionStatus.FAILED,
        ActionStatus.TIMEOUT: ActionExecutionStatus.TIMEOUT,
        ActionStatus.SKIPPED: ActionExecutionStatus.SKIPPED,
        ActionStatus.ERROR: ActionExecutionStatus.ERROR,
        ActionStatus.PENDING: ActionExecutionStatus.PENDING,
    }
    return mapping.get(action_status, ActionExecutionStatus.PENDING)


# =============================================================================
# Response Mapping Functions
# =============================================================================


def model_to_run_response(run: ExecutionRun) -> ExecutionRunResponse:
    """Convert ExecutionRun model to ExecutionRunResponse schema."""
    return ExecutionRunResponse(
        id=run.id,
        project_id=run.project_id,
        run_type=RunType(
            run.run_type.value if hasattr(run.run_type, "value") else run.run_type
        ),
        run_name=run.run_name,
        status=RunStatus(
            run.status.value if hasattr(run.status, "value") else run.status
        ),
        started_at=run.started_at,
        ended_at=run.ended_at,
        duration_seconds=run.duration_seconds,
        runner_metadata=(
            RunnerMetadata(**run.runner_metadata)
            if run.runner_metadata
            else RunnerMetadata(
                runner_version="unknown",
                os="unknown",
                hostname="unknown",
                screen_resolution=None,
                python_version=None,
            )
        ),
        workflow_metadata=(
            ExecutionWorkflowMetadata(**run.workflow_metadata)
            if run.workflow_metadata
            else None
        ),
        created_at=run.created_at,
    )


def model_to_action_response(action: ActionExecution) -> ActionExecutionResponse:
    """Convert ActionExecution model to ActionExecutionResponse schema."""
    return ActionExecutionResponse(
        id=action.id,
        run_id=action.run_id,
        sequence_number=action.sequence_number,
        action_type=ActionType(
            action.action_type.value
            if hasattr(action.action_type, "value")
            else action.action_type
        ),
        action_name=action.action_name,
        status=ActionStatus(
            action.status.value if hasattr(action.status, "value") else action.status
        ),
        started_at=action.started_at,
        completed_at=action.completed_at or action.started_at,
        duration_ms=action.duration_ms or 0,
        from_state=action.from_state,
        to_state=action.to_state,
        error_message=action.error_message,
        llm_metrics=None,
    )


# =============================================================================
# Service Class
# =============================================================================


class ExecutionRunService:
    """Service for execution run operations."""

    def __init__(
        self,
        run_repo: ExecutionRunRepository,
        action_repo: ActionExecutionRepository,
    ) -> None:
        """Initialize with repositories."""
        self.run_repo = run_repo
        self.action_repo = action_repo

    async def create_run(
        self,
        db: AsyncSession,
        run_data: ExecutionRunStart,
        user_id: UUID,
    ) -> ExecutionRunResponse:
        """
        Create a new execution run, or answer the one an earlier try created.

        Args:
            db: Database session
            run_data: Run creation data
            user_id: ID of the user creating the run

        Returns:
            ExecutionRunResponse of the run

        Raises:
            ConflictError: The run id belongs to another start
        """
        now = utc_now()

        logger.info(
            "create_run_timestamp",
            now_str=str(now),
            now_repr=repr(now),
            now_iso=now.isoformat(),
            tzinfo=str(now.tzinfo),
        )

        # Ensure workflow_metadata includes initial_state_ids
        if run_data.workflow_metadata:
            wm_dict = run_data.workflow_metadata.model_dump()
            if (
                "initial_state_ids" not in wm_dict
                or wm_dict.get("initial_state_ids") is None
            ):
                wm_dict["initial_state_ids"] = (
                    run_data.workflow_metadata.initial_state_ids or []
                )
        else:
            wm_dict = None

        started_at = run_data.started_at or now
        run_id = run_data.run_id or uuid4()
        inserted = await db.scalar(
            insert(ExecutionRun)
            .values(
                id=run_id,
                project_id=run_data.project_id,
                created_by_user_id=user_id,
                run_type=_map_run_type_to_model(run_data.run_type),
                run_name=run_data.run_name,
                description=run_data.description,
                status=ExecutionRunStatus.RUNNING,
                started_at=started_at,
                runner_metadata=run_data.runner_metadata.model_dump(),
                workflow_metadata=wm_dict,
                configuration=run_data.configuration or {},
                max_duration_seconds=run_data.max_duration_seconds,
            )
            .on_conflict_do_nothing(index_elements=[ExecutionRun.id])
            .returning(ExecutionRun.id)
        )
        await db.commit()

        run = await self.run_repo.get_by_id(db, run_id)
        if (
            run is None
            or run.created_by_user_id != user_id
            or run.project_id != run_data.project_id
        ):
            # One text for another person's run, another project's and one deleted
            # meanwhile, so that it does not say which of them this is.
            raise ConflictError("This run id cannot be used.")
        if inserted is None:
            logger.info("execution_run_start_repeated", run_id=str(run_id))
            return model_to_run_response(run)

        logger.info(
            "Created execution run",
            run_id=str(run.id),
            run_name=run_data.run_name,
            run_type=run_data.run_type.value,
            project_id=str(run_data.project_id),
            user_id=str(user_id),
        )

        # Broadcast session_start event to Redis
        await self._broadcast_session_start(
            user_id, run, run_data, wm_dict or {}, started_at
        )

        return model_to_run_response(run)

    async def _broadcast_session_start(
        self,
        user_id: UUID,
        run: ExecutionRun,
        run_data: ExecutionRunStart,
        wm_dict: dict[str, Any],
        now: Any,
    ) -> None:
        """Broadcast session_start event to Redis for Live Monitor."""
        try:
            redis_client = await get_redis()
            runner_meta = run_data.runner_metadata.model_dump()
            session_start_event = {
                "type": "session_start",
                "session_id": str(run.id),
                "project_id": str(run_data.project_id),
                "runner_version": runner_meta.get("runner_version"),
                "runner_os": runner_meta.get("runner_os"),
                "runner_hostname": runner_meta.get("runner_hostname"),
                "workflow_name": wm_dict.get("workflow_name"),
                "run_name": run_data.run_name,
                "run_type": run_data.run_type.value,
                "timestamp": now.isoformat(),
            }
            channel = f"runner:status:updates:{user_id}"
            await redis_client.publish(channel, json.dumps(session_start_event))
            logger.info(
                "session_start_broadcast",
                user_id=str(user_id),
                run_id=str(run.id),
                channel=channel,
            )
        except Exception as e:
            logger.error("session_start_broadcast_failed", error=str(e))

    async def list_runs(
        self,
        db: AsyncSession,
        project_id: UUID | None = None,
        run_type: RunType | None = None,
        status_filter: RunStatus | None = None,
        workflow_name: str | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> ExecutionRunListResponse:
        """
        List execution runs with optional filtering.

        Args:
            db: Database session
            project_id: Optional filter by project ID
            run_type: Optional filter by run type
            status_filter: Optional filter by status
            workflow_name: Optional filter by workflow name
            start_date: Optional filter by start date (from)
            end_date: Optional filter by start date (to)
            offset: Pagination offset
            limit: Pagination limit

        Returns:
            ExecutionRunListResponse with runs and pagination
        """
        runs, total = await self.run_repo.list_runs(
            db,
            project_id=project_id,
            run_type=_map_run_type_to_model(run_type) if run_type else None,
            status=_map_run_status_to_model(status_filter) if status_filter else None,
            workflow_name=workflow_name,
            start_date=start_date,
            end_date=end_date,
            offset=offset,
            limit=limit,
        )

        return ExecutionRunListResponse(
            runs=[model_to_run_response(r) for r in runs],
            pagination=Pagination(
                total=total,
                limit=limit,
                offset=offset,
                has_more=offset + limit < total,
            ),
        )

    async def get_run_detail(
        self,
        db: AsyncSession,
        run_id: UUID,
    ) -> ExecutionRunDetail | None:
        """
        Get detailed execution run information.

        Args:
            db: Database session
            run_id: ID of the execution run

        Returns:
            ExecutionRunDetail or None if not found
        """
        run = await self.run_repo.get_run_with_details(db, run_id)
        if not run:
            return None

        # Calculate stats using repository helper
        stats_dict = self.run_repo.calculate_run_stats(run)
        stats = ExecutionStats(**stats_dict)

        return ExecutionRunDetail(
            id=run.id,
            project_id=run.project_id,
            run_type=RunType(
                run.run_type.value if hasattr(run.run_type, "value") else run.run_type
            ),
            run_name=run.run_name,
            status=RunStatus(
                run.status.value if hasattr(run.status, "value") else run.status
            ),
            started_at=run.started_at,
            ended_at=run.ended_at,
            duration_seconds=run.duration_seconds,
            runner_metadata=(
                RunnerMetadata(**run.runner_metadata)
                if run.runner_metadata
                else RunnerMetadata(
                    runner_version="unknown",
                    os="unknown",
                    hostname="unknown",
                    screen_resolution=None,
                    python_version=None,
                )
            ),
            workflow_metadata=(
                ExecutionWorkflowMetadata(**run.workflow_metadata)
                if run.workflow_metadata
                else None
            ),
            created_at=run.created_at,
            description=run.description,
            configuration=run.configuration or {},
            stats=stats,
            coverage=(CoverageData(**run.coverage_data) if run.coverage_data else None),
            updated_at=run.updated_at,
        )

    async def complete_run(
        self,
        db: AsyncSession,
        run_id: UUID,
        complete_data: ExecutionRunEnd,
        user_id: UUID,
    ) -> ExecutionRunCompleteResponse | None:
        """
        Complete an execution run.

        The first end a runner reports is final. An end that the web wrote itself
        gives way to it.

        Args:
            db: Database session
            run_id: ID of the execution run
            complete_data: Completion data
            user_id: ID of the user completing the run

        Returns:
            ExecutionRunCompleteResponse or None if not found

        Raises:
            ConflictError: The run already has a different end
        """
        run = await self.run_repo.get_by_id_for_update(db, run_id)
        if not run:
            return None

        duration_seconds = _seconds_between(run.started_at, complete_data.ended_at)
        response = ExecutionRunCompleteResponse(
            id=run_id,
            status=complete_data.status,
            started_at=run.started_at,
            ended_at=complete_data.ended_at,
            duration_seconds=duration_seconds,
            stats=complete_data.stats,
        )
        if _is_ended_by_runner(run):
            if not _is_same_end(run, complete_data):
                raise ConflictError("This run has already ended differently.")
            logger.info("execution_run_end_repeated", run_id=str(run_id))
            return response

        # Update run
        run.status = _map_run_status_to_model(complete_data.status)
        run.ended_at = complete_data.ended_at
        run.duration_seconds = duration_seconds
        run.stats = complete_data.stats.model_dump()
        run.coverage_data = (
            complete_data.coverage.model_dump() if complete_data.coverage else None
        )
        run.error_message = complete_data.error_message
        run.configuration = {
            key: value
            for key, value in run.configuration.items()
            if key not in ENDED_BY_WEB
        }
        run.updated_at = utc_now()

        await db.commit()

        logger.info(
            "Completed execution run",
            run_id=str(run_id),
            status=complete_data.status.value,
            duration_seconds=duration_seconds,
            user_id=str(user_id),
        )

        # Broadcast session_end event to Redis
        await self._broadcast_session_end(
            user_id, run_id, complete_data, duration_seconds
        )

        return response

    async def _broadcast_session_end(
        self,
        user_id: UUID,
        run_id: UUID,
        complete_data: ExecutionRunEnd,
        duration_seconds: int,
    ) -> None:
        """Broadcast session_end event to Redis for Live Monitor."""
        try:
            redis_client = await get_redis()
            session_end_event = {
                "type": "session_end",
                "session_id": str(run_id),
                "status": complete_data.status.value,
                "error_message": complete_data.error_message,
                "duration_seconds": duration_seconds,
                "timestamp": complete_data.ended_at.isoformat(),
            }
            channel = f"runner:status:updates:{user_id}"
            await redis_client.publish(channel, json.dumps(session_end_event))
            logger.info(
                "session_end_broadcast",
                user_id=str(user_id),
                run_id=str(run_id),
                channel=channel,
            )
        except Exception as e:
            logger.error("session_end_broadcast_failed", error=str(e))

    async def cancel_or_delete_run(
        self,
        db: AsyncSession,
        run_id: UUID,
        user_id: UUID,
    ) -> bool:
        """
        Cancel a running execution or delete a completed run.

        Args:
            db: Database session
            run_id: ID of the execution run
            user_id: ID of the user performing the action

        Returns:
            True if run was found and processed, False if not found
        """
        seen = await self.run_repo.get_by_id(db, run_id)
        was_running = seen is not None and seen.status == ExecutionRunStatus.RUNNING
        run = await self.run_repo.get_by_id_for_update(db, run_id)
        if not run:
            return False

        if run.status == ExecutionRunStatus.RUNNING:
            run.status = ExecutionRunStatus.CANCELLED
            run.ended_at = utc_now()
            run.duration_seconds = _seconds_between(run.started_at, run.ended_at)
            run.error_message = "Cancelled in the web app."
            run.configuration = {**run.configuration, **ENDED_BY_WEB}
            await db.commit()
            logger.info(
                "Cancelled execution run", run_id=str(run_id), user_id=str(user_id)
            )
        elif was_running:
            # It ended while this request waited for the row. The caller asked for
            # a running run to stop, not for a finished one to be deleted.
            logger.info("execution_run_ended_before_cancel", run_id=str(run_id))
        else:
            await db.delete(run)
            await db.commit()
            logger.info(
                "Deleted execution run", run_id=str(run_id), user_id=str(user_id)
            )

        return True

    async def list_workflows(
        self,
        db: AsyncSession,
        project_id: UUID,
    ) -> list[dict[str, Any]]:
        """
        Get unique workflows from execution runs for a project.

        Args:
            db: Database session
            project_id: Project ID to filter by

        Returns:
            List of workflow dicts with run counts
        """
        return await self.run_repo.list_unique_workflows(db, project_id)

    async def report_actions(
        self,
        db: AsyncSession,
        run_id: UUID,
        batch: ActionExecutionBatch,
    ) -> ActionExecutionBatchResponse | None:
        """
        Report a batch of action executions for a run.

        A step number the run already has is not stored again, so a batch sent
        twice is answered as it was the first time.

        Args:
            db: Database session
            run_id: ID of the execution run
            batch: Batch of actions to report

        Returns:
            ActionExecutionBatchResponse with the ID of each action's record,
            or None if the run was not found
        """
        run = await self.run_repo.get_by_id_for_update(db, run_id)
        if not run:
            return None

        recorded = await self.action_repo.ids_by_sequence_number(
            db, run_id, {action.sequence_number for action in batch.actions}
        )
        already_recorded = len(recorded)

        for action_data in batch.actions:
            if action_data.sequence_number in recorded:
                continue
            action_id = uuid4()
            recorded[action_data.sequence_number] = action_id
            db.add(
                ActionExecution(
                    id=action_id,
                    run_id=run_id,
                    sequence_number=action_data.sequence_number,
                    action_type=_map_action_type_to_model(action_data.action_type),
                    action_name=action_data.action_name,
                    status=_map_action_status_to_model(action_data.status),
                    started_at=action_data.started_at,
                    completed_at=action_data.completed_at,
                    duration_ms=action_data.duration_ms,
                    from_state=action_data.from_state,
                    to_state=action_data.to_state,
                    actual_state=action_data.actual_state,
                    input_data=action_data.input_data or {},
                    output_data=action_data.output_data or {},
                    error_message=action_data.error_message,
                    error_type=action_data.error_type,
                    extra_metadata=action_data.metadata or {},
                )
            )

        await db.commit()

        logger.info(
            "Reported action executions",
            run_id=str(run_id),
            action_count=len(batch.actions),
            already_recorded=already_recorded,
        )

        return ActionExecutionBatchResponse(
            run_id=run_id,
            actions_recorded=len(batch.actions),
            action_ids=[recorded[action.sequence_number] for action in batch.actions],
        )

    async def list_actions(
        self,
        db: AsyncSession,
        run_id: UUID,
        action_type: ActionType | None = None,
        status_filter: ActionStatus | None = None,
        offset: int = 0,
        limit: int = 100,
    ) -> ActionExecutionListResponse:
        """
        List action executions for a run.

        Args:
            db: Database session
            run_id: ID of the execution run
            action_type: Optional filter by action type
            status_filter: Optional filter by status
            offset: Pagination offset
            limit: Pagination limit

        Returns:
            ActionExecutionListResponse with actions and pagination
        """
        actions, total = await self.action_repo.list_for_run(
            db,
            run_id=run_id,
            action_type=(
                _map_action_type_to_model(action_type) if action_type else None
            ),
            status=(
                _map_action_status_to_model(status_filter) if status_filter else None
            ),
            offset=offset,
            limit=limit,
        )

        return ActionExecutionListResponse(
            actions=[model_to_action_response(a) for a in actions],
            pagination=Pagination(
                total=total,
                limit=limit,
                offset=offset,
                has_more=offset + limit < total,
            ),
        )

    async def get_execution_trends(
        self,
        db: AsyncSession,
        project_id: UUID,
        run_type: RunType | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
        granularity: str = "daily",
    ) -> ExecutionTrendResponse:
        """
        Get execution trend data for analytics.

        Args:
            db: Database session
            project_id: Project ID to filter by
            run_type: Optional filter by run type
            start_date: Start date for range
            end_date: End date for range
            granularity: Granularity (daily, weekly, monthly)

        Returns:
            ExecutionTrendResponse with trend data
        """
        data_points_raw = await self.run_repo.get_execution_trends(
            db,
            project_id=project_id,
            run_type=_map_run_type_to_model(run_type) if run_type else None,
            start_date=start_date,
            end_date=end_date,
        )

        # Convert to response schema
        data_points = [ExecutionTrendDataPoint(**dp) for dp in data_points_raw]

        # Calculate overall stats
        total_runs = sum(dp.runs_count for dp in data_points)
        total_actions = sum(dp.total_actions for dp in data_points)
        total_issues = sum(dp.issues_count for dp in data_points)

        # Calculate weighted success rate
        if data_points:
            weighted_success = sum(
                dp.success_rate * dp.runs_count
                for dp in data_points
                if dp.runs_count > 0
            )
            total_completed = sum(
                dp.runs_count for dp in data_points if dp.runs_count > 0
            )
            avg_success_rate = (
                round(weighted_success / total_completed, 2) if total_completed else 0
            )
        else:
            avg_success_rate = 0

        overall_stats = {
            "total_runs": total_runs,
            "successful_runs": 0,
            "failed_runs": 0,
            "success_rate": avg_success_rate,
            "avg_success_rate": avg_success_rate,
            "total_actions": total_actions,
            "total_issues": total_issues,
        }

        return ExecutionTrendResponse(
            project_id=project_id,
            run_type=run_type,
            start_date=start_date.isoformat() if start_date else "",
            end_date=end_date.isoformat() if end_date else "",
            granularity=granularity,
            data_points=data_points,
            overall_stats=overall_stats,
        )

    async def get_reliability_stats(
        self,
        db: AsyncSession,
        project_id: UUID,
        run_type: RunType | None = None,
        days: int = 30,
        limit: int = 20,
    ) -> list[ActionReliabilityStats]:
        """
        Get action reliability statistics.

        Args:
            db: Database session
            project_id: Project ID to filter by
            run_type: Optional filter by run type
            days: Number of days to analyze
            limit: Maximum number of actions to return

        Returns:
            List of ActionReliabilityStats
        """
        stats_raw = await self.run_repo.get_reliability_stats(
            db,
            project_id=project_id,
            run_type=_map_run_type_to_model(run_type) if run_type else None,
            days=days,
            limit=limit,
        )

        result_list: list[ActionReliabilityStats] = []
        for stat in stats_raw:
            action_type_value = stat["action_type"]
            result_list.append(
                ActionReliabilityStats(
                    action_name=stat["action_name"],
                    action_type=(
                        ActionType(action_type_value)
                        if action_type_value
                        else ActionType.CUSTOM
                    ),
                    total_executions=stat["total_executions"],
                    successful_executions=stat["successful_executions"],
                    failed_executions=stat["failed_executions"],
                    success_rate=stat["success_rate"],
                    avg_duration_ms=stat["avg_duration_ms"],
                    p50_duration_ms=stat["p50_duration_ms"],
                    p95_duration_ms=stat["p95_duration_ms"],
                    common_errors=stat["common_errors"],
                )
            )

        return result_list

    @staticmethod
    def _extract_llm_metrics(action: ActionExecution) -> dict[str, Any] | None:
        """
        Extract LLM metrics from an action's extra_metadata.

        The runner stores llm_metrics inside the metadata JSONB field.
        Returns the metrics dict if present and non-empty, else None.
        """
        metadata = action.extra_metadata or {}
        llm_metrics = metadata.get("llm_metrics")
        if llm_metrics and isinstance(llm_metrics, dict):
            return dict(llm_metrics)
        return None

    async def compute_llm_cost_summary(
        self,
        db: AsyncSession,
        run_id: UUID,
    ) -> LLMCostSummary:
        """
        Compute aggregate LLM cost summary for an execution run.

        Queries all ActionExecution rows for the run, extracts LLM metrics
        from extra_metadata, and returns per-model cost breakdown and totals.

        Args:
            db: Database session
            run_id: ID of the execution run

        Returns:
            LLMCostSummary with per-model breakdown and totals
        """
        actions = await self.action_repo.get_all_for_run(db, run_id)

        total_tokens_input = 0
        total_tokens_output = 0
        total_cost_usd = 0.0
        llm_action_count = 0
        model_agg: dict[str, dict[str, Any]] = {}

        for action in actions:
            metrics = self._extract_llm_metrics(action)
            if not metrics:
                continue

            llm_action_count += 1
            tokens_in = metrics.get("tokens_input") or 0
            tokens_out = metrics.get("tokens_output") or 0
            cost = metrics.get("cost_usd") or 0.0
            model_name = metrics.get("model") or "unknown"
            provider = metrics.get("provider")

            total_tokens_input += tokens_in
            total_tokens_output += tokens_out
            total_cost_usd += cost

            if model_name not in model_agg:
                model_agg[model_name] = {
                    "model": model_name,
                    "provider": provider,
                    "tokens_input": 0,
                    "tokens_output": 0,
                    "cost_usd": 0.0,
                    "action_count": 0,
                }

            model_agg[model_name]["tokens_input"] += tokens_in
            model_agg[model_name]["tokens_output"] += tokens_out
            model_agg[model_name]["cost_usd"] += cost
            model_agg[model_name]["action_count"] += 1

        per_model = [
            ModelCostBreakdown(**data)
            for data in sorted(
                model_agg.values(), key=lambda d: d["cost_usd"], reverse=True
            )
        ]

        logger.info(
            "Computed LLM cost summary",
            run_id=str(run_id),
            llm_action_count=llm_action_count,
            total_cost_usd=round(total_cost_usd, 6),
        )

        return LLMCostSummary(
            run_id=run_id,
            total_tokens_input=total_tokens_input,
            total_tokens_output=total_tokens_output,
            total_cost_usd=round(total_cost_usd, 6),
            llm_action_count=llm_action_count,
            per_model=per_model,
        )

    async def get_cost_trends(
        self,
        db: AsyncSession,
        project_id: UUID,
        start_date: date | None = None,
        end_date: date | None = None,
        granularity: str = "daily",
    ) -> CostTrendResponse:
        """
        Get LLM cost trend data for analytics.

        Aggregates cost data across runs grouped by date period.

        Args:
            db: Database session
            project_id: Project ID to filter by
            start_date: Start date for range
            end_date: End date for range
            granularity: Granularity (daily, weekly)

        Returns:
            CostTrendResponse with trend data
        """
        raw_data = await self.run_repo.get_cost_trend_data(
            db,
            project_id=project_id,
            start_date=start_date,
            end_date=end_date,
        )

        data_points: list[CostTrendDataPoint] = []
        overall_tokens_input = 0
        overall_tokens_output = 0
        overall_cost_usd = 0.0
        overall_llm_action_count = 0
        overall_runs_count = 0

        for day_data in raw_data:
            day_tokens_input = 0
            day_tokens_output = 0
            day_cost_usd = 0.0
            day_llm_action_count = 0

            for action in day_data["actions"]:
                metrics = self._extract_llm_metrics(action)
                if not metrics:
                    continue

                day_llm_action_count += 1
                day_tokens_input += metrics.get("tokens_input") or 0
                day_tokens_output += metrics.get("tokens_output") or 0
                day_cost_usd += metrics.get("cost_usd") or 0.0

            data_points.append(
                CostTrendDataPoint(
                    date=day_data["date"],
                    tokens_input=day_tokens_input,
                    tokens_output=day_tokens_output,
                    cost_usd=round(day_cost_usd, 6),
                    llm_action_count=day_llm_action_count,
                    runs_count=day_data["runs_count"],
                )
            )

            overall_tokens_input += day_tokens_input
            overall_tokens_output += day_tokens_output
            overall_cost_usd += day_cost_usd
            overall_llm_action_count += day_llm_action_count
            overall_runs_count += day_data["runs_count"]

        overall_stats = {
            "total_tokens_input": overall_tokens_input,
            "total_tokens_output": overall_tokens_output,
            "total_cost_usd": round(overall_cost_usd, 6),
            "total_llm_actions": overall_llm_action_count,
            "total_runs": overall_runs_count,
        }

        return CostTrendResponse(
            project_id=project_id,
            start_date=start_date.isoformat() if start_date else "",
            end_date=end_date.isoformat() if end_date else "",
            granularity=granularity,
            data_points=data_points,
            overall_stats=overall_stats,
        )
