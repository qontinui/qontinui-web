"""Service for user analytics and usage statistics."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import Project
from app.models.storage_usage import StorageUsage
from app.schemas.analytics import AnalyticsSummary, UsageSummary


class AnalyticsService:
    """Handles analytics queries and aggregations."""

    async def _count_projects(self, user_id: UUID, db: AsyncSession) -> int:
        result = await db.execute(
            select(func.count(Project.id)).filter(Project.owner_id == user_id)
        )
        return result.scalar() or 0

    async def _sum_storage(self, user_id: UUID, db: AsyncSession) -> int:
        result = await db.execute(
            select(func.sum(StorageUsage.file_size)).filter(
                StorageUsage.user_id == user_id
            )
        )
        return int(result.scalar() or 0)

    async def get_user_usage_summary(
        self, user_id: UUID, db: AsyncSession
    ) -> UsageSummary:
        """
        Get the user's current totals.

        Args:
            user_id: The user's ID
            db: Database session

        Returns:
            UsageSummary with the all-time project count and storage used
        """
        return UsageSummary(
            projects_count=await self._count_projects(user_id, db),
            storage_used=await self._sum_storage(user_id, db),
        )

    async def get_analytics_summary(
        self, user_id: UUID, days: int, db: AsyncSession
    ) -> AnalyticsSummary:
        """
        Get what a user created over the last ``days`` days, plus their totals.

        Args:
            user_id: The user's ID
            days: Number of days to look back
            db: Database session

        Returns:
            AnalyticsSummary counted from the rows' own creation times
        """
        period_end = datetime.now(UTC)
        period_start = period_end - timedelta(days=days)

        result = await db.execute(
            select(func.count(Project.id)).filter(
                Project.owner_id == user_id,
                Project.created_at >= period_start,
            )
        )
        projects_created = result.scalar() or 0

        # The served upload route (endpoints/images.py) records an upload only
        # here, under an "originals" key; images cropped from a screenshot are
        # also type "image" but have no such key.
        result = await db.execute(
            select(func.count(StorageUsage.id)).filter(
                StorageUsage.user_id == user_id,
                StorageUsage.file_type == "image",
                StorageUsage.file_path.contains("/originals/"),
                StorageUsage.created_at >= period_start,
            )
        )
        images_uploaded = result.scalar() or 0

        return AnalyticsSummary(
            period_days=days,
            period_start=period_start,
            period_end=period_end,
            projects_created=projects_created,
            images_uploaded=images_uploaded,
            total_projects=await self._count_projects(user_id, db),
            total_storage_bytes=await self._sum_storage(user_id, db),
        )


# Create singleton instance
analytics_service = AnalyticsService()
