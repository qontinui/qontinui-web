"""
Repository for action execution database operations.

Handles query logic for action executions, encapsulating database access
and providing reusable methods for listing, filtering, and batch operations.
"""

from uuid import UUID

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.models.action_execution import ActionExecution, ActionExecutionStatus

logger = structlog.get_logger(__name__)


class ActionExecutionRepository:
    """Repository for action execution database operations."""

    @staticmethod
    async def list_for_run(
        db: AsyncSession,
        run_id: UUID,
        action_type: str | None = None,
        status: ActionExecutionStatus | None = None,
        offset: int = 0,
        limit: int = 100,
    ) -> tuple[list[ActionExecution], int]:
        """
        List action executions for a run with optional filtering.

        Args:
            db: Database session
            run_id: ID of the execution run
            action_type: Optional filter by action type
            status: Optional filter by status
            offset: Pagination offset
            limit: Pagination limit

        Returns:
            Tuple of (list of ActionExecution, total count)
        """
        # Build query
        query = select(ActionExecution).where(ActionExecution.run_id == run_id)

        if action_type:
            query = query.where(ActionExecution.action_type == action_type)
        if status:
            query = query.where(ActionExecution.status == status)

        # Get total count
        count_query = select(func.count()).select_from(query.subquery())
        total_result = await db.execute(count_query)
        total = total_result.scalar() or 0

        # Apply ordering and pagination. The id comes last so that the order is fixed
        # even without the index that keeps a number unique in a run.
        query = (
            query.order_by(ActionExecution.sequence_number, ActionExecution.id)
            .offset(offset)
            .limit(limit)
        )

        result = await db.execute(query)
        actions = list(result.scalars().all())

        logger.debug(
            "list_for_run_executed",
            run_id=str(run_id),
            total=total,
            returned=len(actions),
        )

        return actions, total

    @staticmethod
    async def get_all_for_run(
        db: AsyncSession,
        run_id: UUID,
        *,
        with_payload: bool = True,
    ) -> list[ActionExecution]:
        """
        Get all action executions for a run (no pagination).

        Used for aggregation operations like cost summaries where
        all actions must be inspected.

        Args:
            db: Database session
            run_id: ID of the execution run
            with_payload: Load the JSON columns too. Without them, reading one
                of them raises an error.

        Returns:
            List of all ActionExecution records for the run
        """
        query = (
            select(ActionExecution)
            .where(ActionExecution.run_id == run_id)
            .order_by(ActionExecution.sequence_number, ActionExecution.id)
        )
        if not with_payload:
            query = query.options(
                defer(ActionExecution.input_data, raiseload=True),
                defer(ActionExecution.output_data, raiseload=True),
                defer(ActionExecution.extra_metadata, raiseload=True),
            )
        result = await db.execute(query)
        actions = list(result.scalars().all())

        logger.debug(
            "get_all_for_run_executed",
            run_id=str(run_id),
            total=len(actions),
        )

        return actions

    @staticmethod
    async def get_by_id(
        db: AsyncSession,
        action_id: UUID,
    ) -> ActionExecution | None:
        """
        Get action execution by ID.

        Args:
            db: Database session
            action_id: ID of the action execution

        Returns:
            ActionExecution or None if not found
        """
        query = select(ActionExecution).where(ActionExecution.id == action_id)
        result = await db.execute(query)
        return result.scalar_one_or_none()

    @staticmethod
    async def get_by_run_and_sequence(
        db: AsyncSession,
        run_id: UUID,
        sequence_number: int,
    ) -> ActionExecution | None:
        """
        Get action execution by run ID and sequence number.

        Args:
            db: Database session
            run_id: ID of the execution run
            sequence_number: Sequence number of the action

        Returns:
            ActionExecution or None if not found
        """
        query = select(ActionExecution).where(
            ActionExecution.run_id == run_id,
            ActionExecution.sequence_number == sequence_number,
        )
        result = await db.execute(query)
        return result.scalar_one_or_none()
