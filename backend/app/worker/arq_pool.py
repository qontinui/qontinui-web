"""ARQ connection pool for FastAPI integration."""

import structlog
from arq import create_pool
from arq.connections import ArqRedis

from app.worker.settings import get_arq_redis_settings

logger = structlog.get_logger(__name__)

# Global connection pool
_arq_pool: ArqRedis | None = None


async def get_arq_pool() -> ArqRedis:
    """
    Get or create ARQ Redis connection pool.

    Returns:
        ArqRedis connection pool
    """
    global _arq_pool

    if _arq_pool is None:
        redis_settings = get_arq_redis_settings()
        _arq_pool = await create_pool(redis_settings)
        logger.info("arq_redis_pool_created")

    return _arq_pool


async def close_arq_pool() -> None:
    """Close ARQ Redis connection pool."""
    global _arq_pool

    if _arq_pool is not None:
        await _arq_pool.close()
        _arq_pool = None
        logger.info("arq_redis_pool_closed")
