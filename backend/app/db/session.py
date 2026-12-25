import asyncio
import os
import ssl
from collections.abc import AsyncGenerator, Callable, Coroutine
from typing import Any

import structlog
from sqlalchemy import create_engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.db.driver_errors import install_driver_error_scrub

#: Every engine leaves a statement's bound values out of the text of the
#: errors it raises (and out of ``echo``). That text is logged (``error=str(e)``
#: on the error handler's ERROR lines) and so reaches Sentry, and a statement
#: can bind a credential: a redeem looks its pair code up by value, so a
#: database failure mid-redeem would otherwise print a code that is still
#: redeemable. The setting reaches no further than SQLAlchemy's rendering of
#: the bound values. The same ERROR line's ``path``, like every request log
#: line's, still names a redeem's code (Sentry's filters scrub it there; the log
#: keeps it), and the error's text still carries the driver's own message, in
#: which a unique violation's DETAIL names the key's value.
HIDE_PARAMETERS = True

# Sync engine only for Alembic migrations and init_db
database_url_str = str(settings.DATABASE_URL)
sync_engine = create_engine(database_url_str, hide_parameters=HIDE_PARAMETERS)
# The driver's own message, which HIDE_PARAMETERS does not reach, is withheld here.
install_driver_error_scrub(sync_engine)

# Export as 'engine' for Alembic
engine = sync_engine

# Sync session only for init_db and metrics flush (to be migrated)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=sync_engine)

# Async engine with asyncpg for PostgreSQL
if database_url_str.startswith("postgresql://"):
    async_database_url = database_url_str.replace(
        "postgresql://", "postgresql+asyncpg://"
    )
else:
    async_database_url = database_url_str

# Handle SSL configuration for asyncpg
# asyncpg doesn't accept sslmode in the URL, so we parse it and configure separately

connect_args = {}
if "sslmode=require" in async_database_url:
    # Remove sslmode from URL and configure SSL via connect_args
    async_database_url = async_database_url.replace("?sslmode=require", "")
    async_database_url = async_database_url.replace("&sslmode=require", "")
    # For asyncpg with RDS, create SSL context that doesn't verify certificates
    ssl_context = ssl.create_default_context()
    ssl_context.check_hostname = False
    ssl_context.verify_mode = ssl.CERT_NONE
    connect_args["ssl"] = ssl_context
else:
    # For local development without SSL (Docker PostgreSQL)
    # asyncpg tries SSL by default, so we need to explicitly disable it
    connect_args["ssl"] = False  # type: ignore[assignment]

# Shared-schema mode: when the web backend uses the same PG instance as the
# Tauri runner (dev/self-hosted), set search_path so unqualified table
# references resolve against `runner.*` (which has the full schema + user data)
# before falling back to `public.*`. Matches runner_db.py's behaviour and the
# Tauri runner's own per-connection `SET search_path TO runner, public`.
#
# Controlled by WEB_DB_USE_RUNNER_SCHEMA env var (default: true for dev).
# Set to "false" in production where the web backend has its own public.* tables.
if os.getenv("WEB_DB_USE_RUNNER_SCHEMA", "true").lower() == "true":
    connect_args["server_settings"] = {"search_path": "runner,public"}  # type: ignore[assignment]

# ============================================================================
# OPTIMIZED CONNECTION POOL CONFIGURATION
# ============================================================================

# Get pool settings from environment or use defaults based on environment

environment = getattr(settings, "ENVIRONMENT", "development")
num_instances = int(os.getenv("APP_INSTANCE_COUNT", "1"))

# Pool size configuration by environment
if environment == "production":
    base_pool_size = int(os.getenv("DB_POOL_SIZE", "10"))
    base_max_overflow = int(os.getenv("DB_MAX_OVERFLOW", "15"))
    pool_timeout = int(os.getenv("DB_POOL_TIMEOUT", "30"))
    pool_recycle = int(os.getenv("DB_POOL_RECYCLE", "1800"))  # 30 minutes
elif environment == "staging":
    base_pool_size = int(os.getenv("DB_POOL_SIZE", "8"))
    base_max_overflow = int(os.getenv("DB_MAX_OVERFLOW", "12"))
    pool_timeout = int(os.getenv("DB_POOL_TIMEOUT", "30"))
    pool_recycle = int(os.getenv("DB_POOL_RECYCLE", "1800"))
else:  # development
    base_pool_size = int(os.getenv("DB_POOL_SIZE", "5"))
    base_max_overflow = int(os.getenv("DB_MAX_OVERFLOW", "10"))
    pool_timeout = int(os.getenv("DB_POOL_TIMEOUT", "10"))
    pool_recycle = int(os.getenv("DB_POOL_RECYCLE", "600"))  # 10 minutes

# Divide pool size by number of instances (for auto-scaling)
pool_size = max(base_pool_size // num_instances, 3)  # Minimum 3 per instance
max_overflow = max(base_max_overflow // num_instances, 5)  # Minimum 5 overflow

# Get pre_ping setting (default: True)
pool_pre_ping = os.getenv("DB_POOL_PRE_PING", "true").lower() == "true"

async_engine = create_async_engine(
    async_database_url,
    echo=settings.DEBUG if hasattr(settings, "DEBUG") else False,
    future=True,
    # Connection pool settings (optimized)
    pool_size=pool_size,  # Core persistent connections
    max_overflow=max_overflow,  # Additional connections when pool exhausted
    pool_timeout=pool_timeout,  # Max seconds to wait for connection
    pool_recycle=pool_recycle,  # Recycle connections after N seconds (prevents stale connections)
    pool_pre_ping=pool_pre_ping,  # Test connection validity before checkout
    pool_use_lifo=True,  # LIFO ordering for better connection locality
    connect_args=connect_args,
    hide_parameters=HIDE_PARAMETERS,
)
install_driver_error_scrub(async_engine)

# Log pool configuration on startup

logger = structlog.get_logger(__name__)
logger.info(
    "database_pool_configured",
    environment=environment,
    pool_size=pool_size,
    max_overflow=max_overflow,
    max_connections=pool_size + max_overflow,
    pool_timeout=pool_timeout,
    pool_recycle=pool_recycle,
    pool_pre_ping=pool_pre_ping,
    num_instances=num_instances,
)

# ============================================================================

AsyncSessionLocal = async_sessionmaker(
    async_engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)


def run_db_task_in_fresh_loop[T](
    core: Callable[[async_sessionmaker[AsyncSession]], Coroutine[Any, Any, T]],
) -> T:
    """Run an async DB core in its own event loop over a DEDICATED engine.

    For sync Celery workers (and any other sync context that spins up a
    throwaway ``asyncio.run`` loop): the shared module-level
    ``async_engine`` pools asyncpg connections that are bound to the
    event loop they were created on — reusing it across successive
    ``asyncio.run`` loops poisons the pool ("Event loop is closed").
    Each invocation therefore gets its own ``NullPool`` engine (no
    pooled connections to leak across loops), disposed in a ``finally``
    BEFORE the loop closes.

    ``core`` receives a session maker bound to the per-invocation engine
    and owns its own session/commit discipline.
    """

    async def _go() -> T:
        engine = create_async_engine(
            async_database_url,
            poolclass=NullPool,
            connect_args=connect_args,
            hide_parameters=HIDE_PARAMETERS,
        )
        install_driver_error_scrub(engine)
        try:
            maker = async_sessionmaker(
                engine, class_=AsyncSession, expire_on_commit=False
            )
            return await core(maker)
        finally:
            await engine.dispose()

    return asyncio.run(_go())


def get_sync_db():
    """Dependency for getting sync database sessions (for Alembic migrations and init_db)."""
    db = SessionLocal()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


async def get_async_db() -> AsyncGenerator[AsyncSession, None]:
    """Dependency for getting async database sessions.

    WARNING: This function is designed to be used as a FastAPI dependency.
    Do NOT use it with `async for` and `break` - this leaves the generator
    in an invalid state and causes IllegalStateChangeError.

    For WebSocket handlers or other non-dependency contexts, use
    AsyncSessionLocal() directly:
        async with AsyncSessionLocal() as session:
            # ... your code ...
    """
    session = AsyncSessionLocal()
    generator_exited = False
    try:
        yield session
        await session.commit()
    except GeneratorExit:
        # Generator closed prematurely (client disconnect, early return, etc.).
        # The session may have an in-flight operation (_connection_for_bind).
        # Do NOT call close() or rollback() - it would trigger
        # IllegalStateChangeError. The connection pool reclaims the connection.
        generator_exited = True
    except Exception:
        await session.rollback()
        raise
    finally:
        if not generator_exited:
            try:
                await session.close()
            except Exception:
                pass
