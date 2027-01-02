"""
Alert threshold constants for health monitoring.

Defines warning and critical thresholds for system resources,
Redis, and database connections.
"""

THRESHOLDS = {
    # System resources
    "cpu_warning": 70.0,  # CPU usage %
    "cpu_critical": 90.0,
    "memory_warning": 80.0,  # Memory usage %
    "memory_critical": 95.0,
    "disk_warning": 80.0,  # Disk usage %
    "disk_critical": 95.0,
    # Redis
    "redis_memory_warning": 80.0,  # Redis memory usage %
    "redis_memory_critical": 95.0,
    # Database
    "db_connections_warning": 80.0,  # Pool usage %
    "db_connections_critical": 95.0,
}
