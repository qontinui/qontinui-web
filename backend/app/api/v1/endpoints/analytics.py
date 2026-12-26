from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.models.user import User
from app.schemas.analytics import AnalyticsSummary, UsageSummary
from app.services.analytics_service import analytics_service

router = APIRouter()


@router.get("/analytics/usage", response_model=UsageSummary)
async def get_usage_analytics(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> UsageSummary:
    """Get the current user's project count and storage used."""
    return await analytics_service.get_user_usage_summary(current_user.id, db)


@router.get("/analytics/summary", response_model=AnalyticsSummary)
async def get_analytics_summary(
    days: Annotated[int, Query(ge=1, le=3650)] = 30,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> AnalyticsSummary:
    """
    Get what the current user created over a period, plus their totals

    Query params:
        - days: Number of days to look back (1 to 3650, default 30)
    """
    return await analytics_service.get_analytics_summary(current_user.id, days, db)
