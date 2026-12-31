"""Gauges of the Redis pools for ``/health``."""

from redis.asyncio import ConnectionPool

from app.core.db_pool_metrics import OccupancyWarner

# Process-wide, so the debounce holds across /health polls.
_warner = OccupancyWarner("redis_pool_high_occupancy")
_send_once_warner = OccupancyWarner("redis_send_once_pool_high_occupancy")
_subscriber_warner = OccupancyWarner("redis_subscriber_pool_high_occupancy")


def redis_pool_stats(pool: ConnectionPool) -> dict[str, int | float]:
    """Count the connections in use, one of which each subscription holds."""
    # redis-py has no public in-use count; this is the only place that reads it.
    in_use = len(pool._in_use_connections)
    capacity = pool.max_connections
    return {
        "in_use": in_use,
        "capacity": capacity,
        "occupancy": round(in_use / capacity, 3),
    }


def observe_redis_pool(pool: ConnectionPool) -> dict[str, int | float]:
    """Snapshot the command pool; warn (debounced) if occupancy is high."""
    stats = redis_pool_stats(pool)
    _warner.check(stats)
    return stats


def observe_redis_send_once_pool(pool: ConnectionPool) -> dict[str, int | float]:
    """Snapshot the send-once pool; warn (debounced) if occupancy is high."""
    stats = redis_pool_stats(pool)
    _send_once_warner.check(stats)
    return stats


def observe_redis_subscriber_pool(pool: ConnectionPool) -> dict[str, int | float]:
    """Snapshot the subscriber pool; warn (debounced) if occupancy is high."""
    stats = redis_pool_stats(pool)
    _subscriber_warner.check(stats)
    return stats
