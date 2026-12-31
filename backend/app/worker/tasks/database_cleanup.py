"""Cleanup task for the token blacklist."""

from typing import Any

from app.core.config import settings
from app.worker.tasks.cleanup_utils import (
    CleanupResult,
    TaskTimer,
    create_error_result,
    create_success_result,
    logger,
)


async def cleanup_token_blacklist(ctx: dict[str, Any]) -> CleanupResult:
    """Clean up expired tokens from the blacklist.

    For Redis: This is automatic via TTL, returns 0.
    For in-memory: Manually removes expired tokens.

    Args:
        ctx: ARQ context

    Returns:
        Dict with cleanup statistics
    """
    logger.info("cleanup_token_blacklist_started")

    with TaskTimer() as timer:
        try:
            from app.services.auth.token_blacklist_service import (
                token_blacklist_service,
            )

            deleted_count = await token_blacklist_service.clean_expired_tokens()

            logger.info(
                "cleanup_token_blacklist_completed",
                deleted_count=deleted_count,
                execution_time_seconds=round(timer.elapsed, 2),
            )

            return create_success_result(
                task_name="cleanup_token_blacklist",
                execution_time=timer.elapsed,
                deleted_count=deleted_count,
                note=(
                    "Redis handles TTL automatically"
                    if settings.REDIS_ENABLED
                    else "In-memory cleanup"
                ),
            )

        except Exception as e:
            logger.exception(
                "cleanup_token_blacklist_failed",
                error=str(e),
                error_type=type(e).__name__,
                execution_time_seconds=round(timer.elapsed, 2),
            )
            return create_error_result(
                task_name="cleanup_token_blacklist",
                error=e,
                execution_time=timer.elapsed,
            )


__all__ = [
    "cleanup_token_blacklist",
]
