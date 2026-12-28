from datetime import datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.usage_metric import UsageMetric


class MetricsService:
    """Reads over the recorded usage metrics"""

    async def get_user_metrics(
        self,
        db: AsyncSession,
        user_id: UUID,
        start_date: datetime | None = None,
        end_date: datetime | None = None,
        metric_type: str | None = None,
    ) -> list[UsageMetric]:
        """
        Retrieve user metrics with optional filtering

        Args:
            db: Database session
            user_id: User ID to get metrics for
            start_date: Optional start date filter
            end_date: Optional end date filter
            metric_type: Optional metric type filter (api_call, project_created, etc.)

        Returns:
            List of UsageMetric objects
        """
        query = select(UsageMetric).filter(UsageMetric.user_id == user_id)

        if start_date:
            query = query.filter(UsageMetric.timestamp >= start_date)

        if end_date:
            query = query.filter(UsageMetric.timestamp <= end_date)

        if metric_type:
            query = query.filter(UsageMetric.metric_type == metric_type)

        result = await db.execute(query.order_by(UsageMetric.timestamp.desc()))
        return result.scalars().all()  # type: ignore[return-value]

    async def get_api_calls_count(
        self,
        db: AsyncSession,
        user_id: UUID,
        start_date: datetime | None = None,
        end_date: datetime | None = None,
    ) -> int:
        """Get count of API calls for a user in a time period"""
        query = select(func.count(UsageMetric.id)).filter(
            UsageMetric.user_id == user_id, UsageMetric.metric_type == "api_call"
        )

        if start_date:
            query = query.filter(UsageMetric.timestamp >= start_date)

        if end_date:
            query = query.filter(UsageMetric.timestamp <= end_date)

        result = await db.execute(query)
        return result.scalar() or 0

    async def get_event_count(
        self,
        db: AsyncSession,
        user_id: UUID,
        event_type: str,
        start_date: datetime | None = None,
    ) -> int:
        """Get count of specific events for a user"""
        query = select(func.count(UsageMetric.id)).filter(
            UsageMetric.user_id == user_id, UsageMetric.metric_type == event_type
        )

        if start_date:
            query = query.filter(UsageMetric.timestamp >= start_date)

        result = await db.execute(query)
        return result.scalar() or 0

    async def get_average_response_time(
        self, db: AsyncSession, user_id: UUID, endpoint: str | None = None
    ) -> float:
        """Get average API response time for a user or specific endpoint"""
        # Query metrics and calculate average from metadata
        result = await db.execute(
            select(UsageMetric).filter(
                UsageMetric.user_id == user_id, UsageMetric.metric_type == "api_call"
            )
        )
        metrics = result.scalars().all()

        response_times = []
        for metric in metrics:
            if metric.metric_metadata and "response_time" in metric.metric_metadata:
                if (
                    endpoint is None
                    or metric.metric_metadata.get("endpoint") == endpoint
                ):
                    response_times.append(
                        float(metric.metric_metadata["response_time"])
                    )

        if response_times:
            return sum(response_times) / len(response_times)
        return 0.0

    async def get_last_activity(
        self, db: AsyncSession, user_id: UUID
    ) -> datetime | None:
        """Get timestamp of user's last activity"""
        result = await db.execute(
            select(func.max(UsageMetric.timestamp)).filter(
                UsageMetric.user_id == user_id
            )
        )
        return result.scalar()


# Shared read-only instance
metrics_service = MetricsService()
