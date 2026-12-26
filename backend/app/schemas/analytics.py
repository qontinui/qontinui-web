"""Response models for the user analytics routes."""

from datetime import datetime

from pydantic import BaseModel, Field


class UsageSummary(BaseModel):
    """What the user currently has."""

    projects_count: int = Field(description="Total number of projects owned")
    storage_used: int = Field(description="Total storage used, in bytes")


class AnalyticsSummary(BaseModel):
    """What the user created in a period, and what they have in total."""

    period_days: int
    period_start: datetime
    period_end: datetime
    projects_created: int = Field(description="Projects created in the period")
    images_uploaded: int = Field(description="Images uploaded in the period")
    total_projects: int = Field(description="Total number of projects owned")
    total_storage_bytes: int = Field(description="Total storage used, in bytes")
