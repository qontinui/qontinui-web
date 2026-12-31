"""
Repository for execution run database operations.

Handles query logic for execution runs, encapsulating database access
and providing reusable methods for listing, filtering, and aggregating
execution data.
"""

from collections import defaultdict
from collections.abc import Sequence
from datetime import date, timedelta
from typing import Any, NamedTuple
from uuid import UUID

import structlog
from sqlalchemy import (
    ARRAY,
    ColumnElement,
    Row,
    ScalarSelect,
    and_,
    any_,
    func,
    literal,
    or_,
    select,
)
from sqlalchemy.dialects.postgresql import UUID as PGUUID
from sqlalchemy.dialects.postgresql import aggregate_order_by
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, aliased

from app.models.action_execution import ActionExecution, ActionExecutionStatus
from app.models.execution_issue import ExecutionIssue
from app.models.execution_run import ExecutionRun, ExecutionRunStatus, ExecutionRunType
from app.models.execution_screenshot import ExecutionScreenshot

logger = structlog.get_logger(__name__)

#: How a step ends that failed. Every count of failed steps uses this.
FAILED_STEP_STATUSES = (
    ActionExecutionStatus.FAILED,
    ActionExecutionStatus.TIMEOUT,
    ActionExecutionStatus.ERROR,
)

#: The status of a step that was not tried.
UNTRIED_STEP_STATUSES = (
    ActionExecutionStatus.SKIPPED,
    ActionExecutionStatus.PENDING,
)

#: The status of a run that has ended. Every other run is still going.
ENDED_RUN_STATUSES = (
    ExecutionRunStatus.COMPLETED,
    ExecutionRunStatus.FAILED,
    ExecutionRunStatus.TIMEOUT,
    ExecutionRunStatus.CANCELLED,
)

#: The runs an automation is judged by. In the other types a person tries
#: something out.
JUDGED_RUN_TYPES = (
    ExecutionRunType.LIVE_AUTOMATION,
    ExecutionRunType.QA_TEST,
    ExecutionRunType.INTEGRATION_TEST,
)

#: The execution modes that do nothing on the real application. Runs in them
#: are not judged either.
SIMULATED_EXECUTION_MODES = ("mock", "screenshot")

#: How many ended runs of an automation the overview shows.
RECENT_RUNS = 10

#: The pauses between the starts of an automation's runs that the overview gets
#: besides, to see which weekdays it rests: those longer than ``LONG_PAUSE`` in
#: the ``PAUSES_WITHIN`` before its last start, also one that began earlier and
#: ended in it. That is two weeks and the days of a rest before them, and 37 rows
#: at most.
LONG_PAUSE = timedelta(hours=12)
PAUSES_WITHIN = timedelta(days=18)

_NEWEST_FIRST = (ExecutionRun.started_at.desc(), ExecutionRun.id)
_STEP_FAILED = ActionExecution.status.in_(FAILED_STEP_STATUSES)
_STEP_SUCCEEDED = ActionExecution.status == ActionExecutionStatus.SUCCESS
_STEP_UNTRIED = ActionExecution.status.in_(UNTRIED_STEP_STATUSES)

_WORKFLOW_ID = func.nullif(ExecutionRun.workflow_metadata["workflow_id"].astext, "")
_WORKFLOW_NAME = func.nullif(ExecutionRun.workflow_metadata["workflow_name"].astext, "")
#: What tells the automations apart. NULL for a run that names none.
_AUTOMATION = func.coalesce(_WORKFLOW_ID, _WORKFLOW_NAME)
_AUTOMATION_NAME = func.coalesce(_WORKFLOW_NAME, _WORKFLOW_ID)

_RUN_ENDED = ExecutionRun.status.in_(ENDED_RUN_STATUSES)
_RUN_JUDGED = and_(
    ExecutionRun.run_type.in_(JUDGED_RUN_TYPES),
    func.coalesce(ExecutionRun.configuration["execution_mode"].astext, "").not_in(
        SIMULATED_EXECUTION_MODES
    ),
)


class FirstFailedStep(NamedTuple):
    """The first step of a run that failed."""

    #: Position in the run, counted from 1. Stored numbers can have gaps.
    number: int
    name: str
    type: str
    error_message: str | None


class RunCounts(NamedTuple):
    """What was recorded for one run, counted in the rows."""

    steps: int = 0
    succeeded: int = 0
    failed: int = 0
    untried: int = 0
    issues: int = 0
    first_failed_step: FirstFailedStep | None = None


def _one_of(
    column: InstrumentedAttribute[UUID], ids: Sequence[UUID]
) -> ColumnElement[bool]:
    """``column`` is one of ``ids``, sent as one parameter however many there are."""
    return column == any_(literal(list(ids), ARRAY(PGUUID(as_uuid=True))))


def _step_position(
    run_id: ColumnElement[Any], sequence_number: ColumnElement[Any]
) -> ScalarSelect[int]:
    """The position of a step in its run, counted from 1."""
    earlier = aliased(ActionExecution)
    return (
        select(func.count())
        .select_from(earlier)
        .where(earlier.run_id == run_id, earlier.sequence_number <= sequence_number)
        .correlate_except(earlier)
        .scalar_subquery()
    )


class ExecutionRunRepository:
    """Repository for execution run database operations."""

    @staticmethod
    async def list_runs(
        db: AsyncSession,
        project_id: UUID | None = None,
        run_type: ExecutionRunType | None = None,
        status: ExecutionRunStatus | None = None,
        workflow_name: str | None = None,
        workflow_id: str | None = None,
        without_workflow_id: bool = False,
        start_date: date | None = None,
        end_date: date | None = None,
        offset: int = 0,
        limit: int = 50,
    ) -> tuple[list[ExecutionRun], int]:
        """
        List execution runs with optional filtering.

        Args:
            db: Database session
            project_id: Optional filter by project ID
            run_type: Optional filter by run type
            status: Optional filter by status
            workflow_name: Optional filter by workflow name from workflow_metadata
            workflow_id: Optional filter by workflow ID from workflow_metadata
            without_workflow_id: Only runs that recorded no workflow ID
            start_date: Optional filter by start date (from)
            end_date: Optional filter by start date (to)
            offset: Pagination offset
            limit: Pagination limit

        Returns:
            Tuple of (list of ExecutionRun, total count)
        """
        query = select(ExecutionRun)

        # Apply filters
        if project_id:
            query = query.where(ExecutionRun.project_id == project_id)
        if run_type:
            query = query.where(ExecutionRun.run_type == run_type)
        if status:
            query = query.where(ExecutionRun.status == status)
        if workflow_name:
            # Filter by workflow_name in JSONB workflow_metadata field
            query = query.where(
                ExecutionRun.workflow_metadata["workflow_name"].astext == workflow_name
            )
        if workflow_id:
            query = query.where(
                ExecutionRun.workflow_metadata["workflow_id"].astext == workflow_id
            )
        if without_workflow_id:
            query = query.where(_WORKFLOW_ID.is_(None))
        if start_date:
            query = query.where(func.date(ExecutionRun.started_at) >= start_date)
        if end_date:
            query = query.where(func.date(ExecutionRun.started_at) <= end_date)

        # Get total count
        count_query = select(func.count()).select_from(query.subquery())
        total_result = await db.execute(count_query)
        total = total_result.scalar() or 0

        # Apply ordering and pagination
        # The id settles runs with the same start, or a page could repeat one of
        # them and leave another one out.
        query = query.order_by(*_NEWEST_FIRST).offset(offset).limit(limit)

        # Execute query
        result = await db.execute(query)
        runs = list(result.scalars().all())

        logger.debug(
            "list_runs_query_executed",
            total=total,
            returned=len(runs),
            project_id=str(project_id) if project_id else None,
        )

        return runs, total

    @staticmethod
    async def count_for_runs(
        db: AsyncSession, run_ids: Sequence[UUID]
    ) -> dict[UUID, RunCounts]:
        """
        Count the steps and issues of runs and find their first failed step.

        Takes three statements, however many runs there are.

        Args:
            db: Database session
            run_ids: IDs of the execution runs

        Returns:
            The counts of every run in ``run_ids``
        """
        steps = await db.execute(
            select(
                ActionExecution.run_id,
                func.count(),
                func.count().filter(_STEP_SUCCEEDED),
                func.count().filter(_STEP_FAILED),
                func.count().filter(_STEP_UNTRIED),
            )
            .where(_one_of(ActionExecution.run_id, run_ids))
            .group_by(ActionExecution.run_id)
        )
        issues = await db.execute(
            select(ExecutionIssue.run_id, func.count())
            .where(_one_of(ExecutionIssue.run_id, run_ids))
            .group_by(ExecutionIssue.run_id)
        )
        first = (
            select(
                ActionExecution.run_id,
                func.min(ActionExecution.sequence_number).label("sequence_number"),
            )
            .where(_one_of(ActionExecution.run_id, run_ids), _STEP_FAILED)
            .group_by(ActionExecution.run_id)
            .subquery("first_failed")
        )
        failed = await db.execute(
            select(
                ActionExecution.run_id,
                _step_position(first.c.run_id, first.c.sequence_number),
                ActionExecution.action_name,
                ActionExecution.action_type,
                ActionExecution.error_message,
            ).join(
                first,
                and_(
                    ActionExecution.run_id == first.c.run_id,
                    ActionExecution.sequence_number == first.c.sequence_number,
                ),
            )
        )

        counts = dict.fromkeys(run_ids, RunCounts())
        for run_id, *numbers in steps:
            counts[run_id] = RunCounts(*numbers)
        for run_id, number in issues:
            counts[run_id] = counts[run_id]._replace(issues=number)
        for run_id, *step in failed:
            counts[run_id] = counts[run_id]._replace(
                first_failed_step=FirstFailedStep(*step)
            )
        return counts

    @staticmethod
    async def count_failed_steps(
        db: AsyncSession, run_ids: Sequence[UUID]
    ) -> dict[UUID, int]:
        """
        Count the failed steps of runs.

        Args:
            db: Database session
            run_ids: IDs of the execution runs

        Returns:
            The number for each run that has a failed step
        """
        result = await db.execute(
            select(ActionExecution.run_id, func.count())
            .where(_one_of(ActionExecution.run_id, run_ids), _STEP_FAILED)
            .group_by(ActionExecution.run_id)
        )
        return dict(result.tuples().all())

    @staticmethod
    async def count_run_rows(db: AsyncSession, run_id: UUID) -> dict[str, int]:
        """
        Count what was recorded for one run, without loading it.

        Args:
            db: Database session
            run_id: ID of the execution run

        Returns:
            Dictionary with stats (total_actions, successful_actions,
            failed_actions, skipped_actions, timeout_actions,
            total_screenshots, total_issues, unique_states_visited,
            unique_actions_executed). The successful, failed and skipped
            actions add up to the total; timeout_actions are the failed ones
            that ran out of time.
        """
        timed_out = ActionExecution.status == ActionExecutionStatus.TIMEOUT
        screenshots = select(func.count()).where(ExecutionScreenshot.run_id == run_id)
        issues = select(func.count()).where(ExecutionIssue.run_id == run_id)
        result = await db.execute(
            select(
                func.count().label("total_actions"),
                func.count().filter(_STEP_SUCCEEDED).label("successful_actions"),
                func.count().filter(_STEP_FAILED).label("failed_actions"),
                func.count().filter(_STEP_UNTRIED).label("skipped_actions"),
                func.count().filter(timed_out).label("timeout_actions"),
                screenshots.scalar_subquery().label("total_screenshots"),
                issues.scalar_subquery().label("total_issues"),
                func.count(
                    func.nullif(ActionExecution.from_state, "").distinct()
                ).label("unique_states_visited"),
                func.count(ActionExecution.action_type.distinct()).label(
                    "unique_actions_executed"
                ),
            ).where(ActionExecution.run_id == run_id)
        )
        return dict(result.one()._mapping)

    @staticmethod
    async def list_automations(
        db: AsyncSession, project_id: UUID
    ) -> Sequence[Row[Any]]:
        """
        List the automations that the runs of a project belong to.

        Args:
            db: Database session
            project_id: Project ID to filter by

        Returns:
            Rows with automation (what tells them apart), workflow_id,
            workflow_name (of the newest run), run_count, last_run_at and
            first_ended_run_at (of the runs it is judged by), the last used
            first. Runs that name no automation are the last row, with NULL for
            the first three.
        """
        last_run_at = func.max(ExecutionRun.started_at)
        names = func.array_agg(aggregate_order_by(_AUTOMATION_NAME, *_NEWEST_FIRST))
        result = await db.execute(
            select(
                _AUTOMATION.label("automation"),
                func.max(_WORKFLOW_ID).label("workflow_id"),
                names[1].label("workflow_name"),
                func.count().label("run_count"),
                last_run_at.label("last_run_at"),
                func.min(ExecutionRun.started_at)
                .filter(_RUN_JUDGED, _RUN_ENDED)
                .label("first_ended_run_at"),
            )
            .where(ExecutionRun.project_id == project_id)
            .group_by(_AUTOMATION)
            .order_by(_AUTOMATION.is_(None), last_run_at.desc(), _AUTOMATION)
        )
        return result.all()

    @staticmethod
    async def list_recent_runs(
        db: AsyncSession, project_id: UUID
    ) -> Sequence[Row[Any]]:
        """
        List the runs that say how the automations of a project are doing.

        These are the last ``RECENT_RUNS`` that ended and the newest that is
        still going, of the runs an automation is judged by.

        Args:
            db: Database session
            project_id: Project ID to filter by

        Returns:
            Rows with id, automation, status, started_at, ended_at and ended,
            the newest of each automation first
        """
        numbered = (
            select(
                ExecutionRun.id,
                _AUTOMATION.label("automation"),
                ExecutionRun.status,
                ExecutionRun.started_at,
                ExecutionRun.ended_at,
                _RUN_ENDED.label("ended"),
                func.row_number()
                .over(partition_by=(_AUTOMATION, _RUN_ENDED), order_by=_NEWEST_FIRST)
                .label("number"),
            )
            .where(ExecutionRun.project_id == project_id, _RUN_JUDGED)
            .subquery("numbered_runs")
        )
        kept = or_(
            and_(numbered.c.ended, numbered.c.number <= RECENT_RUNS),
            and_(~numbered.c.ended, numbered.c.number == 1),
        )
        result = await db.execute(
            select(numbered).where(kept).order_by(numbered.c.number)
        )
        return result.all()

    @staticmethod
    async def list_long_pauses(
        db: AsyncSession, project_id: UUID
    ) -> Sequence[Row[Any]]:
        """
        List the long pauses between the runs an automation is judged by.

        A pause lies between the starts of two consecutive runs that ended. See
        ``LONG_PAUSE`` and ``PAUSES_WITHIN`` for those that are listed.

        Args:
            db: Database session
            project_id: Project ID to filter by

        Returns:
            Rows with automation, began_at and length, the newest first
        """
        # Read once, because finding the automation is what takes long.
        run = (
            select(
                ExecutionRun.id,
                # In place of NULL for the runs that name no automation, so that a
                # join finds them. No automation has it for a name.
                func.coalesce(_AUTOMATION, "").label("key"),
                ExecutionRun.started_at.label("start"),
            )
            .where(ExecutionRun.project_id == project_id, _RUN_JUDGED, _RUN_ENDED)
            .cte("judged_runs")
        )
        window = (
            select(run.c.key, (func.max(run.c.start) - PAUSES_WITHIN).label("start"))
            .group_by(run.c.key)
            .cte("windows")
        )
        # The run with which a pause began that ended in the window.
        before = (
            select(run.c.key, func.max(run.c.start).label("start"))
            .join(window, and_(run.c.key == window.c.key, run.c.start < window.c.start))
            .group_by(run.c.key)
            .cte("starts_before")
        )
        next_start = func.lead(run.c.start).over(
            partition_by=run.c.key, order_by=(run.c.start, run.c.id.desc())
        )
        pauses = (
            select(
                func.nullif(run.c.key, "").label("automation"),
                run.c.start.label("began_at"),
                (next_start - run.c.start).label("length"),
            )
            .join(window, run.c.key == window.c.key)
            .outerjoin(before, run.c.key == before.c.key)
            .where(run.c.start >= func.coalesce(before.c.start, window.c.start))
            .subquery("pauses")
        )
        result = await db.execute(
            select(pauses.c.automation, pauses.c.began_at, pauses.c.length)
            .where(pauses.c.length > LONG_PAUSE)
            .order_by(pauses.c.began_at.desc())
        )
        return result.all()

    @staticmethod
    async def list_failing_steps(
        db: AsyncSession,
        project_id: UUID,
        workflow_id: str | None = None,
        runs: int = RECENT_RUNS,
        limit: int = 50,
    ) -> Sequence[Row[Any]]:
        """
        List the steps that failed in the last ended runs of their automation.

        A step is told by its name and type and is counted in runs, not in
        tries. Runs that name no automation have nothing in common and are left
        out.

        Args:
            db: Database session
            project_id: Project ID to filter by
            workflow_id: Optional filter by workflow ID
            runs: How many ended runs of each automation to look at
            limit: Maximum number of steps to return

        Returns:
            Rows with workflow_id, workflow_name, action_name, action_type,
            runs_looked_at, runs_tried, runs_failed, failed_in_last_run, and
            run_id, started_at, step_number and error_message of the last
            failure. Those that failed in the last run come first, then by
            runs_failed.
        """
        step = ActionExecution
        named = select(
            ExecutionRun.id,
            ExecutionRun.started_at,
            _AUTOMATION.label("automation"),
            func.max(_WORKFLOW_ID).over(partition_by=_AUTOMATION).label("workflow_id"),
            func.first_value(_AUTOMATION_NAME)
            .over(partition_by=_AUTOMATION, order_by=_NEWEST_FIRST)
            .label("workflow_name"),
            and_(_RUN_JUDGED, _RUN_ENDED).label("counts"),
        ).where(ExecutionRun.project_id == project_id, _AUTOMATION.is_not(None))
        if workflow_id:
            named = named.where(_WORKFLOW_ID == workflow_id)
        all_runs = named.subquery("all_runs")
        # Number 1 is the last run.
        numbered = (
            select(
                all_runs,
                func.row_number()
                .over(
                    partition_by=all_runs.c.automation,
                    order_by=(all_runs.c.started_at.desc(), all_runs.c.id),
                )
                .label("number"),
            )
            .where(all_runs.c.counts)
            .subquery("numbered_runs")
        )
        recent = (
            select(
                numbered,
                func.count()
                .over(partition_by=numbered.c.automation)
                .label("runs_looked_at"),
            )
            .where(numbered.c.number <= runs)
            .cte("recent_runs")
        )

        # One row for each run a step failed in, with its last failure there.
        failures = (
            select(
                recent.c.automation,
                recent.c.number,
                recent.c.id.label("run_id"),
                step.action_name,
                step.action_type,
                func.max(step.sequence_number).label("sequence_number"),
            )
            .join(step, step.run_id == recent.c.id)
            .where(_STEP_FAILED)
            .group_by(
                recent.c.automation,
                recent.c.number,
                recent.c.id,
                step.action_name,
                step.action_type,
            )
            .cte("failures")
        )
        per_step = (
            failures.c.automation,
            failures.c.action_name,
            failures.c.action_type,
        )
        grouped = (
            select(
                *per_step,
                func.count().label("runs_failed"),
                func.min(failures.c.number).label("number"),
            )
            .group_by(*per_step)
            .subquery("grouped")
        )
        last_run = recent.alias("last_run")
        worst_first = (
            (grouped.c.number == 1).desc(),
            grouped.c.runs_failed.desc(),
            last_run.c.started_at.desc(),
            grouped.c.automation,
            grouped.c.action_name,
            grouped.c.action_type,
        )
        worst = (
            select(
                grouped,
                last_run.c.id.label("run_id"),
                last_run.c.started_at,
                last_run.c.workflow_id,
                last_run.c.workflow_name,
                last_run.c.runs_looked_at,
                func.row_number().over(order_by=worst_first).label("rank"),
            )
            .join(
                last_run,
                and_(
                    last_run.c.automation == grouped.c.automation,
                    last_run.c.number == grouped.c.number,
                ),
            )
            .order_by(*worst_first)
            .limit(limit)
            .cte("worst")
        )
        tried = (
            select(worst.c.rank, func.count(step.run_id.distinct()).label("runs_tried"))
            .join(recent, recent.c.automation == worst.c.automation)
            .join(
                step,
                and_(
                    step.run_id == recent.c.id,
                    step.action_name == worst.c.action_name,
                    step.action_type == worst.c.action_type,
                ),
            )
            .where(~_STEP_UNTRIED)
            .group_by(worst.c.rank)
            .subquery("tried")
        )
        result = await db.execute(
            select(
                worst.c.workflow_id,
                worst.c.workflow_name,
                worst.c.action_name,
                worst.c.action_type,
                worst.c.runs_looked_at,
                tried.c.runs_tried,
                worst.c.runs_failed,
                (worst.c.number == 1).label("failed_in_last_run"),
                worst.c.run_id,
                worst.c.started_at,
                _step_position(failures.c.run_id, failures.c.sequence_number).label(
                    "step_number"
                ),
                step.error_message,
            )
            .select_from(worst)
            .join(tried, tried.c.rank == worst.c.rank)
            .join(
                failures,
                and_(
                    failures.c.run_id == worst.c.run_id,
                    failures.c.action_name == worst.c.action_name,
                    failures.c.action_type == worst.c.action_type,
                ),
            )
            .join(
                step,
                and_(
                    step.run_id == failures.c.run_id,
                    step.sequence_number == failures.c.sequence_number,
                ),
            )
            .order_by(worst.c.rank)
        )
        return result.all()

    @staticmethod
    async def get_by_ids(
        db: AsyncSession, run_ids: Sequence[UUID]
    ) -> dict[UUID, ExecutionRun]:
        """
        Get execution runs by ID.

        Args:
            db: Database session
            run_ids: IDs of the execution runs

        Returns:
            The runs that exist, by their ID
        """
        query = select(ExecutionRun).where(_one_of(ExecutionRun.id, run_ids))
        return {run.id: run for run in (await db.execute(query)).scalars()}

    @staticmethod
    async def get_by_id(
        db: AsyncSession,
        run_id: UUID,
    ) -> ExecutionRun | None:
        """
        Get execution run by ID.

        Args:
            db: Database session
            run_id: ID of the execution run

        Returns:
            ExecutionRun or None if not found
        """
        query = select(ExecutionRun).where(ExecutionRun.id == run_id)
        result = await db.execute(query)
        return result.scalar_one_or_none()

    @staticmethod
    async def get_cost_trend_data(
        db: AsyncSession,
        project_id: UUID,
        start_date: date | None = None,
        end_date: date | None = None,
    ) -> list[dict[str, Any]]:
        """
        Get execution runs with their action executions for cost trend analysis.

        Returns run IDs grouped by date, along with all associated actions
        so callers can extract LLM metrics from extra_metadata.

        Args:
            db: Database session
            project_id: Project ID to filter by
            start_date: Start date for range
            end_date: End date for range

        Returns:
            List of dicts with run date info and associated action executions
        """
        # Get runs in range
        query = select(ExecutionRun).where(ExecutionRun.project_id == project_id)

        if start_date:
            query = query.where(func.date(ExecutionRun.started_at) >= start_date)
        if end_date:
            query = query.where(func.date(ExecutionRun.started_at) <= end_date)

        result = await db.execute(query)
        runs = result.scalars().all()

        if not runs:
            return []

        # Group runs by date
        daily_runs: dict[str, list[ExecutionRun]] = defaultdict(list)
        for r in runs:
            day = r.started_at.date().isoformat()
            daily_runs[day].append(r)

        # For each day, fetch all actions
        data_points: list[dict[str, Any]] = []
        for day_str, day_runs in sorted(daily_runs.items()):
            run_ids = [r.id for r in day_runs]

            action_query = select(ActionExecution).where(
                ActionExecution.run_id.in_(run_ids)
            )
            action_result = await db.execute(action_query)
            actions = list(action_result.scalars().all())

            data_points.append(
                {
                    "date": day_str,
                    "runs_count": len(day_runs),
                    "actions": actions,
                }
            )

        logger.debug(
            "get_cost_trend_data_executed",
            project_id=str(project_id),
            data_point_count=len(data_points),
        )

        return data_points
