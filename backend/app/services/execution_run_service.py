"""
Service for execution run business logic.

Handles run creation, completion, action reporting, analytics,
and response mapping. Separates business logic from HTTP handling.
"""

import json
from datetime import date
from typing import Any
from uuid import UUID

import structlog

# Import schemas from qontinui-schemas
from qontinui_schemas.api.execution import (
    ActionExecutionBatch,
    ActionExecutionBatchResponse,
    ActionExecutionListResponse,
    ActionExecutionResponse,
    ActionStatus,
    ActionType,
    CostTrendDataPoint,
    CostTrendResponse,
    CoverageData,
    ExecutionRunComplete,
    ExecutionRunCompleteResponse,
    ExecutionRunCreate,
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
from sqlalchemy.ext.asyncio import AsyncSession

from app.config.redis_config import get_redis
from app.models.action_execution import (
    ActionExecution,
    ActionExecutionStatus,
    ActionExecutionType,
)
from app.models.execution_run import ExecutionRun, ExecutionRunStatus, ExecutionRunType
from app.repositories.action_execution import ActionExecutionRepository
from app.repositories.execution_run import ExecutionRunRepository, RunCounts
from app.schemas.execution import (
    ActiveRun,
    AutomationSummary,
    EndedRun,
    ExecutionRunDetailWithReason,
    ExecutionRunSummary,
    ExecutionRunSummaryListResponse,
    FailedStep,
    FailingStep,
    LastFailure,
    RunStepCounts,
)

logger = structlog.get_logger(__name__)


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


def _workflow_metadata(
    stored: dict[str, Any] | None,
) -> ExecutionWorkflowMetadata | None:
    """
    Convert stored workflow metadata to its schema.

    The schema wants an ID and a name. A stored run can lack one, and it must not
    take the whole list it is in with it.
    """
    if not stored:
        return None
    known = {
        "workflow_id": stored.get("workflow_id") or "",
        "workflow_name": stored.get("workflow_name") or "",
    }
    return ExecutionWorkflowMetadata(**{**stored, **known})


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
        workflow_metadata=_workflow_metadata(run.workflow_metadata),
        created_at=run.created_at,
    )


def model_to_run_summary(run: ExecutionRun, counts: RunCounts) -> ExecutionRunSummary:
    """Convert ExecutionRun model and its counts to ExecutionRunSummary schema."""
    failed = counts.first_failed_step
    mode = (run.configuration or {}).get("execution_mode")
    return ExecutionRunSummary(
        **dict(model_to_run_response(run)),
        steps=RunStepCounts(
            total=counts.steps,
            succeeded=counts.succeeded,
            failed=counts.failed,
            skipped=counts.untried,
        ),
        issue_count=counts.issues,
        error_message=run.error_message,
        first_failed_step=FailedStep(**failed._asdict()) if failed else None,
        execution_mode=str(mode) if mode else None,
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
        run_data: ExecutionRunCreate,
        user_id: UUID,
    ) -> ExecutionRunResponse:
        """
        Create a new execution run.

        Args:
            db: Database session
            run_data: Run creation data
            user_id: ID of the user creating the run

        Returns:
            Created ExecutionRunResponse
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

        run = ExecutionRun(
            project_id=run_data.project_id,
            created_by_user_id=user_id,
            run_type=_map_run_type_to_model(run_data.run_type),
            run_name=run_data.run_name,
            description=run_data.description,
            status=ExecutionRunStatus.RUNNING,
            started_at=now,
            runner_metadata=run_data.runner_metadata.model_dump(),
            workflow_metadata=wm_dict,
            configuration=run_data.configuration or {},
            max_duration_seconds=run_data.max_duration_seconds,
        )

        db.add(run)
        await db.commit()
        await db.refresh(run)

        logger.info(
            "Created execution run",
            run_id=str(run.id),
            run_name=run_data.run_name,
            run_type=run_data.run_type.value,
            project_id=str(run_data.project_id),
            user_id=str(user_id),
        )

        # Broadcast session_start event to Redis
        await self._broadcast_session_start(user_id, run, run_data, wm_dict or {}, now)

        return model_to_run_response(run)

    async def _broadcast_session_start(
        self,
        user_id: UUID,
        run: ExecutionRun,
        run_data: ExecutionRunCreate,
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
        workflow_id: str | None = None,
        workflow_name: str | None = None,
        start_date: date | None = None,
        end_date: date | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> ExecutionRunSummaryListResponse:
        """
        List execution runs with optional filtering.

        Args:
            db: Database session
            project_id: Optional filter by project ID
            run_type: Optional filter by run type
            status_filter: Optional filter by status
            workflow_id: Optional filter by workflow ID
            workflow_name: Optional filter by workflow name
            start_date: Optional filter by start date (from)
            end_date: Optional filter by start date (to)
            offset: Pagination offset
            limit: Pagination limit

        Returns:
            ExecutionRunSummaryListResponse with runs and pagination
        """
        runs, total = await self.run_repo.list_runs(
            db,
            project_id=project_id,
            run_type=_map_run_type_to_model(run_type) if run_type else None,
            status=_map_run_status_to_model(status_filter) if status_filter else None,
            workflow_id=workflow_id,
            workflow_name=workflow_name,
            start_date=start_date,
            end_date=end_date,
            offset=offset,
            limit=limit,
        )

        counts = await self.run_repo.count_for_runs(db, [r.id for r in runs])

        return ExecutionRunSummaryListResponse(
            runs=[model_to_run_summary(r, counts[r.id]) for r in runs],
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
    ) -> ExecutionRunDetailWithReason | None:
        """
        Get detailed execution run information.

        Args:
            db: Database session
            run_id: ID of the execution run

        Returns:
            ExecutionRunDetailWithReason or None if not found
        """
        run = await self.run_repo.get_by_id(db, run_id)
        if not run:
            return None

        stats = ExecutionStats(**await self.run_repo.calculate_run_stats(db, run_id))

        return ExecutionRunDetailWithReason(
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
            workflow_metadata=_workflow_metadata(run.workflow_metadata),
            created_at=run.created_at,
            description=run.description,
            configuration=run.configuration or {},
            stats=stats,
            coverage=(CoverageData(**run.coverage_data) if run.coverage_data else None),
            updated_at=run.updated_at,
            error_message=run.error_message,
        )

    async def complete_run(
        self,
        db: AsyncSession,
        run_id: UUID,
        complete_data: ExecutionRunComplete,
        user_id: UUID,
    ) -> ExecutionRunCompleteResponse | None:
        """
        Complete an execution run.

        Args:
            db: Database session
            run_id: ID of the execution run
            complete_data: Completion data
            user_id: ID of the user completing the run

        Returns:
            ExecutionRunCompleteResponse or None if not found
        """
        run = await self.run_repo.get_by_id(db, run_id)
        if not run:
            return None

        # Calculate duration
        duration_seconds = int(
            (complete_data.ended_at - run.started_at).total_seconds()
        )

        # Update run
        run.status = _map_run_status_to_model(complete_data.status)
        run.ended_at = complete_data.ended_at
        run.duration_seconds = duration_seconds
        run.stats = complete_data.stats.model_dump()
        run.coverage_data = (
            complete_data.coverage.model_dump() if complete_data.coverage else None
        )
        run.error_message = complete_data.error_message
        run.updated_at = utc_now()

        await db.commit()
        await db.refresh(run)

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

        return ExecutionRunCompleteResponse(
            id=run_id,
            status=complete_data.status,
            started_at=run.started_at,
            ended_at=complete_data.ended_at,
            duration_seconds=duration_seconds,
            stats=complete_data.stats,
        )

    async def _broadcast_session_end(
        self,
        user_id: UUID,
        run_id: UUID,
        complete_data: ExecutionRunComplete,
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
        run = await self.run_repo.get_by_id(db, run_id)
        if not run:
            return False

        if run.status == ExecutionRunStatus.RUNNING:
            run.status = ExecutionRunStatus.CANCELLED
            run.ended_at = utc_now()
            run.duration_seconds = int((run.ended_at - run.started_at).total_seconds())
            await db.commit()
            logger.info(
                "Cancelled execution run", run_id=str(run_id), user_id=str(user_id)
            )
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
    ) -> list[AutomationSummary]:
        """
        List the automations of a project and how their last runs ended.

        Args:
            db: Database session
            project_id: Project ID to filter by

        Returns:
            One AutomationSummary for each automation, the last used first
        """
        automations = await self.run_repo.list_automations(db, project_id)
        recent = await self.run_repo.list_recent_runs(db, project_id)

        ended: dict[str | None, list[Any]] = {}
        active: dict[str | None, Any] = {}
        for run in recent:
            if run.ended:
                ended.setdefault(run.automation, []).append(run)
            else:
                active[run.automation] = run

        failed_steps = await self.run_repo.count_failed_steps(
            db, [run.id for runs in ended.values() for run in runs]
        )
        last_ids = [runs[0].id for runs in ended.values()]
        last_runs = await self.run_repo.get_by_ids(db, last_ids)
        counts = await self.run_repo.count_for_runs(db, last_ids)

        summaries = []
        for automation in automations:
            runs = ended.get(automation.automation, [])
            going = active.get(automation.automation)
            # Missing when the run was deleted between two of the statements.
            last = last_runs.get(runs[0].id) if runs else None
            summaries.append(
                AutomationSummary(
                    workflow_id=automation.workflow_id,
                    workflow_name=automation.workflow_name,
                    run_count=automation.run_count,
                    last_run_at=automation.last_run_at,
                    last_ended_run=(
                        model_to_run_summary(last, counts[last.id]) if last else None
                    ),
                    recent_runs=[
                        EndedRun(
                            id=run.id,
                            status=RunStatus(run.status),
                            started_at=run.started_at,
                            ended_at=run.ended_at,
                            failed_steps=failed_steps.get(run.id, 0),
                        )
                        for run in runs
                    ],
                    active_run=(
                        ActiveRun(
                            id=going.id,
                            status=RunStatus(going.status),
                            started_at=going.started_at,
                        )
                        if going
                        else None
                    ),
                )
            )
        return summaries

    async def report_actions(
        self,
        db: AsyncSession,
        run_id: UUID,
        batch: ActionExecutionBatch,
    ) -> ActionExecutionBatchResponse:
        """
        Report a batch of action executions for a run.

        Args:
            db: Database session
            run_id: ID of the execution run
            batch: Batch of actions to report

        Returns:
            ActionExecutionBatchResponse with created action IDs
        """
        action_ids: list[UUID] = []

        for action_data in batch.actions:
            action = ActionExecution(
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
            db.add(action)
            await db.flush()
            action_ids.append(action.id)

        await db.commit()

        logger.info(
            "Reported action executions",
            run_id=str(run_id),
            action_count=len(batch.actions),
        )

        return ActionExecutionBatchResponse(
            run_id=run_id,
            actions_recorded=len(batch.actions),
            action_ids=action_ids,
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

    async def list_failing_steps(
        self,
        db: AsyncSession,
        project_id: UUID,
        workflow_id: str | None,
        runs: int,
        limit: int,
    ) -> list[FailingStep]:
        """
        List the steps that failed in the last ended runs of their automation.

        Args:
            db: Database session
            project_id: Project ID to filter by
            workflow_id: Optional filter by workflow ID
            runs: How many ended runs of each automation to look at
            limit: Maximum number of steps to return

        Returns:
            List of FailingStep, those that failed in the last run first
        """
        rows = await self.run_repo.list_failing_steps(
            db, project_id, workflow_id=workflow_id, runs=runs, limit=limit
        )
        return [
            FailingStep(
                workflow_id=row.workflow_id,
                workflow_name=row.workflow_name,
                action_name=row.action_name,
                action_type=row.action_type,
                runs_tried=row.runs_tried,
                runs_failed=row.runs_failed,
                failed_in_last_run=row.failed_in_last_run,
                last_failure=LastFailure(
                    run_id=row.run_id,
                    started_at=row.started_at,
                    step_number=row.step_number,
                    error_message=row.error_message,
                ),
            )
            for row in rows
        ]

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
