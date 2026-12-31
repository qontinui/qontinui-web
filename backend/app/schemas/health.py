"""Health monitoring schemas for API responses."""

from typing import Literal

from pydantic import BaseModel, Field


class RedisHealth(BaseModel):
    """Redis health status and metrics."""

    status: Literal["healthy", "degraded", "down", "disabled"] = Field(
        ..., description="Redis status"
    )
    available: bool = Field(..., description="Whether Redis is available")
    uptime_seconds: int | None = Field(None, description="Redis uptime in seconds")
    uptime_hours: float | None = Field(None, description="Redis uptime in hours")
    memory_used_mb: float | None = Field(None, description="Memory used by Redis in MB")
    memory_total_mb: float | None = Field(
        None, description="Total memory available to Redis in MB"
    )
    memory_percent: float | None = Field(None, description="Memory usage percentage")
    connected_clients: int | None = Field(
        None, description="Number of connected clients"
    )
    ops_per_second: int | None = Field(None, description="Operations per second")
    ping_time_ms: float | None = Field(
        None, description="Ping response time in milliseconds"
    )
    alert_level: Literal["healthy", "warning", "critical"] = Field(
        ..., description="Alert level"
    )
    redis_version: str | None = Field(None, description="Redis version")
    mode: str | None = Field(None, description="Redis mode (standalone/cluster)")
    message: str | None = Field(None, description="Status message")
    error: str | None = Field(None, description="Error message if failed")


class DatabaseHealth(BaseModel):
    """Database health status and metrics."""

    status: Literal["healthy", "degraded", "down"] = Field(
        ..., description="Database status"
    )
    connection_status: str = Field(..., description="Connection status")
    pool_size: int = Field(..., description="Total connection pool size")
    active_connections: int = Field(..., description="Active connections")
    idle_connections: int = Field(..., description="Idle connections")
    pool_usage_percent: float = Field(
        ..., description="Connection pool usage percentage"
    )
    alert_level: Literal["healthy", "warning", "critical"] = Field(
        ..., description="Alert level"
    )
    error: str | None = Field(None, description="Error message if failed")


class TokenBlacklistStats(BaseModel):
    """Token blacklist statistics."""

    mode: Literal["redis", "memory", "disabled"] = Field(
        ..., description="Blacklist storage mode"
    )
    count: int = Field(..., description="Number of blacklisted tokens")
    size_mb: float = Field(..., description="Estimated size in megabytes")
    redis_keys: int | None = Field(
        None, description="Number of Redis keys (if Redis mode)"
    )
    available: bool = Field(..., description="Whether blacklist service is available")
    note: str | None = Field(None, description="Additional notes")
    error: str | None = Field(None, description="Error message if failed")


class SystemMetrics(BaseModel):
    """System resource metrics."""

    cpu_percent: float = Field(..., description="CPU usage percentage")
    cpu_count: int = Field(..., description="Number of CPU cores")
    memory_total_mb: float = Field(..., description="Total system memory in MB")
    memory_used_mb: float = Field(..., description="Used memory in MB")
    memory_available_mb: float = Field(..., description="Available memory in MB")
    memory_percent: float = Field(..., description="Memory usage percentage")
    disk_total_gb: float = Field(..., description="Total disk space in GB")
    disk_used_gb: float = Field(..., description="Used disk space in GB")
    disk_available_gb: float = Field(..., description="Available disk space in GB")
    disk_percent: float = Field(..., description="Disk usage percentage")
    alert_level: Literal["healthy", "warning", "critical", "unknown"] = Field(
        ..., description="System health alert level"
    )
    error: str | None = Field(None, description="Error message if failed")


class HealthOverview(BaseModel):
    """Comprehensive health overview."""

    overall_status: Literal["healthy", "warning", "degraded", "critical"] = Field(
        ..., description="Overall system health status"
    )
    timestamp: str = Field(..., description="Timestamp of health check (ISO format)")
    redis: RedisHealth = Field(..., description="Redis health metrics")
    database: DatabaseHealth = Field(..., description="Database health metrics")
    token_blacklist: TokenBlacklistStats = Field(
        ..., description="Token blacklist statistics"
    )
    system: SystemMetrics = Field(..., description="System resource metrics")


class HealthThresholds(BaseModel):
    """Health monitoring thresholds configuration."""

    cpu_warning: float = Field(70.0, description="CPU warning threshold (%)")
    cpu_critical: float = Field(90.0, description="CPU critical threshold (%)")
    memory_warning: float = Field(80.0, description="Memory warning threshold (%)")
    memory_critical: float = Field(95.0, description="Memory critical threshold (%)")
    disk_warning: float = Field(80.0, description="Disk warning threshold (%)")
    disk_critical: float = Field(95.0, description="Disk critical threshold (%)")
    redis_memory_warning: float = Field(
        80.0, description="Redis memory warning threshold (%)"
    )
    redis_memory_critical: float = Field(
        95.0, description="Redis memory critical threshold (%)"
    )
    db_connections_warning: float = Field(
        80.0, description="Database connections warning threshold (%)"
    )
    db_connections_critical: float = Field(
        95.0, description="Database connections critical threshold (%)"
    )


class AlertColorScheme(BaseModel):
    """Color coding for health alerts."""

    healthy: str = Field("green", description="Color for healthy status")
    warning: str = Field("yellow", description="Color for warning status")
    critical: str = Field("red", description="Color for critical status")
    unknown: str = Field("gray", description="Color for unknown status")
    degraded: str = Field("orange", description="Color for degraded status")
