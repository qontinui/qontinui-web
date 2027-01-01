"""Background tasks package."""

# Import cleanup tasks from dedicated modules
from app.worker.tasks.automation_cleanup import (
    cleanup_old_automation_data,
    cleanup_orphaned_sessions,
)
from app.worker.tasks.database_cleanup import (
    cleanup_expired_device_sessions,
    cleanup_expired_sessions,
    cleanup_token_blacklist,
)
from app.worker.tasks.metrics_cleanup import (
    archive_old_analytics_to_s3,
    cleanup_old_analytics_events,
)
from app.worker.tasks.storage_cleanup import cleanup_old_screenshots

__all__ = [
    # Database cleanup tasks
    "cleanup_expired_sessions",
    "cleanup_expired_device_sessions",
    "cleanup_token_blacklist",
    # Storage cleanup tasks
    "cleanup_old_screenshots",
    # Metrics cleanup tasks
    "cleanup_old_analytics_events",
    "archive_old_analytics_to_s3",
    # Automation cleanup tasks
    "cleanup_orphaned_sessions",
    "cleanup_old_automation_data",
]
