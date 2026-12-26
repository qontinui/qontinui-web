"""
Pytest configuration and shared fixtures for integration tests.
"""

import asyncio
import os
import re
import sys
import tempfile
from collections.abc import AsyncGenerator, Generator, Sequence
from typing import Any
from uuid import uuid4

import psycopg2
import pytest
import pytest_asyncio
from fastapi.testclient import TestClient
from sqlalchemy import make_url, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import NullPool

from tests._dsn_redaction import (
    redact_dsn_passwords,
    redact_exception_message,
    redact_exception_repr,
    redact_item_id,
    redact_report,
    redact_warning,
    redacted_url,
    register_known_password,
)
from tests._expire_dead_tmp_locks import expire_dead_tmp_locks, keep_session_dir

# Set test environment
os.environ["TESTING"] = "1"
os.environ["ENVIRONMENT"] = "development"  # Use development for tests


def _isolate_from_the_shell() -> None:
    """Drop the coord and runner-database addresses this shell exports.

    A runner session exports the production coord URL. Settings read it, so a
    test that missed a mock could reach production. Runs before anything imports
    ``app``: settings load once, at import. The whole prefix goes, so a new
    ``COORD_*`` setting is covered too; an opt-in live test needs a variable
    name outside it.
    """
    for name in list(os.environ):
        if name.startswith("COORD_") or name == "RUNNER_DATABASE_URL":
            del os.environ[name]
    os.environ["COORD_URL"] = "http://localhost:9870"


_isolate_from_the_shell()


# Set required configuration for tests - use PostgreSQL test database.
#
# Two overrides, so a dev box can run the DB-backed suite without editing this
# file. The defaults are the CI topology, so CI behaviour is unchanged when
# both vars are unset.
#
# - QONTINUI_TEST_PG_DSN: a full DSN (`postgresql://user:pw@host:port/db`; a
#   `postgres://` or `postgresql+<driver>://` scheme is accepted too). It WINS
#   when set, and is the shape to use with a throwaway database whose
#   credentials and db name are not the CI ones. The sanctioned way to get one
#   is `bash qontinui-claude-config/scripts/ephemeral-db.sh start pgvector`,
#   which labels the container so `ephemeral-db.sh list`/`stop` can find it.
#   A query string (`?sslmode=...`) is refused: the same tail feeds asyncpg,
#   which rejects libpq-only keywords.
# - QONTINUI_TEST_PG: host:port only, with the CI credentials and db name
#   (e.g. the canonical dev stack publishes Postgres on 5433).
#
# One database per concurrent pytest session: `test_engine` creates every table
# at the start of a session and drops them all at its end. `test_database_lock`
# below holds an advisory lock on the database for as long as a session uses it,
# and a second session that finds the lock held stops with exit code 4 (2 from
# `pytest -n`) before touching anything. A session on a branch without that
# fixture takes no lock, so it can still drop the tables of a session that holds
# one.
def _test_pg_dsn_tail() -> str:
    """The DSN with its scheme stripped: `user:pw@host:port/db`."""
    dsn = os.environ.get("QONTINUI_TEST_PG_DSN", "").strip()
    if dsn:
        scheme, sep, tail = dsn.partition("://")
        dialect = scheme.split("+", 1)[0]
        if not sep or not tail or dialect not in ("postgresql", "postgres"):
            raise RuntimeError(
                "QONTINUI_TEST_PG_DSN must be a postgresql:// DSN, got a value "
                "with scheme " + repr(scheme if sep else "<none>")
            )
        if "?" in tail:
            raise RuntimeError(
                "QONTINUI_TEST_PG_DSN must not carry a query string: the same "
                "DSN feeds the asyncpg engine, which rejects libpq keywords"
            )
        if re.search(r"[/#\s\[\]]", tail.rpartition("@")[0]):
            # SQLAlchemy accepts these, but no one can tell where such a password
            # ends once the URL is inside other text, so reports would print it.
            # A bracket stops `urlsplit` from reading the URL at all.
            raise RuntimeError(
                "QONTINUI_TEST_PG_DSN has an unencoded '/', '#', '[', ']' or "
                "space in its user or password; percent-encode it"
            )
        return tail
    # Blank means unset here too, as for the DSN above: a set-but-empty value
    # would otherwise yield a host-less `user:pw@/qontinui_test`.
    hostport = os.environ.get("QONTINUI_TEST_PG", "").strip() or "localhost:5432"
    return f"qontinui_user:qontinui_dev_password@{hostport}/qontinui_test"


_TEST_PG_DSN = _test_pg_dsn_tail()

os.environ["DATABASE_URL"] = f"postgresql://{_TEST_PG_DSN}"
register_known_password(os.environ["DATABASE_URL"])
os.environ["SECRET_KEY"] = "test-secret-key-for-testing-only-minimum-32-chars-required"
os.environ["ACCESS_SECRET_KEY"] = (
    "test-access-secret-key-minimum-32-characters-required"
)
os.environ["RESET_PASSWORD_SECRET_KEY"] = (
    "test-reset-password-secret-key-min-32-chars-required"
)
os.environ["VERIFICATION_SECRET_KEY"] = (
    "test-verification-secret-key-min-32-chars-required"
)
os.environ["ALGORITHM"] = "HS256"
os.environ["FRONTEND_URL"] = "http://localhost:3000"
os.environ["BACKEND_CORS_ORIGINS"] = '["http://localhost:3000"]'
os.environ["BACKEND_CORS_ORIGIN_REGEX"] = r"^https://([a-z0-9-]+\.)*qontinui\.io$"
os.environ["STORAGE_BACKEND"] = "local"
os.environ["REDIS_ENABLED"] = "false"  # Disable Redis for tests

# Keep the app's background scheduler OUT of the test session.
#
# `booted_app` below is session-scoped AND autouse: it enters `TestClient(app)`
# as a context manager, which runs the lifespan — and the lifespan calls
# `scheduler.start()` on the module-level singleton in `app.core.scheduler`.
# Left alone, that loop runs for the WHOLE session on the TestClient portal
# thread's event loop, concurrently with every test, and has been the hidden
# cause of a string of order- and timing-dependent reds:
#
# - `scheduled_dispatch` claimed rows `tests/test_scheduler_db.py` had seeded
#   (`due: 0` instead of `due: 1` on `TestDispatchFailure` / `TestNextFireAdvance`);
# - `memory_consolidate` swept the fresh tenant a memory test had just seeded
#   (qontinui-web#1103, `assert 2 == 1`; see `test_memory_lifecycle_db._job_rows`);
# - its `asyncio.sleep(next_due - now)` was recorded by the then process-wide
#   `asyncio.sleep` mock in `test_coord_proxy_contract.py` as `0.7789, 0.7788,
#   ...` (qontinui-web#1718, CI run 37519038790, shard 6/6, 2026-10-06; coord
#   finding 171089df) — the mock returned at once, so the loop spun, each delay a
#   few microseconds shorter. That mock has since been scoped to coord_proxy by
#   `tests/_coord_proxy_sleep.py`; the loop it exposed is what this stops.
#
# So `booted_app` STOPS the singleton scheduler right after boot (the lifespan
# still calls `start()`, so the production boot path is still exercised and the
# task inventory stays registered for `scheduler.status()`). Tests that need a
# scheduled job run its coroutine directly or build their own
# `SchedulerService`, which is what `tests/test_scheduler*.py` already do.
# `tests/test_scheduler_dispatch_sweeper_off_in_tests.py` pins that the loop is
# not running.
#
# The per-task switch below stays as defense in depth: if the stop above ever
# regresses, the task that claims rows other tests seeded is still off.
os.environ["QONTINUI_SCHEDULER_SCHEDULED_DISPATCH_ENABLED"] = "0"

# Cloud-control side-effect import — must run before any `app.models` import
# so cloud-control's add_model_registrar() hook is in place by the time
# `app/models/__init__.py:506-508`'s `register_cloud_models()` fires.
# Without this, Subscription/AdminNotificationSettings never register on
# Base.metadata and `configure_mappers()` blows up resolving
# `User.subscription`. The production app does this at `app/main.py:18`.
#
# OSS-only setups have no cloud-control package — that's fine, the OSS test
# suite collects normally. But on CI we install cloud-control as a sibling,
# so a missing import there is a real workflow bug — fail loud, not silent.
try:
    import qontinui_cloud_control  # noqa: F401  -- side-effect: registers hooks
except ImportError:
    if os.environ.get("CI") == "true" or os.environ.get("REQUIRE_CLOUD_CONTROL") == "1":
        raise


@pytest.fixture(scope="session", autouse=True)
def booted_app() -> Generator[TestClient, None, None]:
    """Boot the FastAPI app ONCE, at a fixed point in every session.

    `autouse` is the whole point. `TestClient(app)` used as a context manager
    runs the app's lifespan, so while this was a lazily-pulled fixture, *when the
    app booted* was a hidden global decided by which collected file happened to
    request it first — i.e. by the file set, not by anything a test declares.
    Measured: adding one new file that pulled the old `test_client` fixture made
    `test_memory_api_db.py` fail a varying 1-5 tests per run, a different set
    each time, with the code under test untouched.

    Session-scoped + autouse makes boot happen once, before any test, in the same
    place for every run — including runs of a single file. The other half of the
    fix is that startup itself is now inert under tests: `app/main.py`'s
    `_boot_side_effects_disabled()` gates `init_db`, the wrapper-registry sync
    loop, the coord service-account mint and the recording-pipeline recovery
    UPDATE on `TESTING=1` (set at the top of this file). `scheduler.start()` is
    still CALLED (the boot path stays the production one), and then STOPPED
    here — see the comment above QONTINUI_SCHEDULER_SCHEDULED_DISPATCH_ENABLED.

    Being autouse, this is the FIRST session fixture set up and therefore the
    LAST torn down, so it now boots BEFORE `test_engine` creates the tables and
    shuts down AFTER `test_engine` drops them. Both directions are safe only
    because of those gates: nothing in boot or shutdown queries a table.
    """
    from app.core.scheduler import scheduler
    from app.main import app

    with TestClient(app) as client:
        # Stop the loop on the event loop that owns it (the TestClient portal's),
        # so it is cancelled and awaited there rather than left ticking for the
        # whole session. Its first pass may already have fired the boot-time
        # jobs; `stop()` cancels and awaits those too. The lifespan's own
        # `scheduler.stop()` at shutdown is then a no-op.
        client.portal.call(scheduler.stop)
        yield client


@pytest.fixture(scope="session")
def test_client(booted_app: TestClient) -> TestClient:
    """The session's HTTP client against the booted app.

    Kept as a name for the tests that request one (`test_file_execution_e2e.py`),
    but it no longer OWNS the lifespan — `booted_app` does, unconditionally. So
    requesting this fixture can no longer move when the app boots.
    """
    return booted_app


@pytest.fixture(scope="function")
def temp_dir() -> Generator[str, None, None]:
    """
    Create a temporary directory for test files.
    Automatically cleaned up after test.
    """
    with tempfile.TemporaryDirectory() as tmpdir:
        yield tmpdir


@pytest.fixture(scope="function")
def mock_user_token(test_client: TestClient) -> str:
    """
    Create a mock authentication token for testing.
    """
    # Local token minting was removed (Cognito-only). This is a static
    # placeholder bearer for tests that only need an Authorization header
    # shape; tests that exercise real auth mock the Cognito verifier.
    return "test-mock-token"


@pytest.fixture(scope="function")
def authenticated_client(test_client: TestClient, mock_user_token: str) -> TestClient:
    """
    Create a test client with authentication headers.
    """
    test_client.headers = {"Authorization": f"Bearer {mock_user_token}"}
    return test_client


# Configure pytest markers
def pytest_configure(config):
    """Register custom pytest markers."""
    config.addinivalue_line("markers", "integration: mark test as integration test")
    config.addinivalue_line("markers", "e2e: mark test as end-to-end test")
    config.addinivalue_line("markers", "slow: mark test as slow running")
    config.addinivalue_line("markers", "requires_api: mark test as requiring live API")


# Configure test collection
def pytest_collection_modifyitems(config, items):
    """
    Modify test collection to add markers automatically.
    """
    for item in items:
        # Add integration marker to tests in test_integration_e2e.py
        if "test_integration_e2e" in str(item.fspath):
            item.add_marker(pytest.mark.integration)
            item.add_marker(pytest.mark.e2e)

        # Mark slow tests
        if "test_large" in item.name or "test_many" in item.name:
            item.add_marker(pytest.mark.slow)

        # Masked, not refused: xdist loses the message of an error raised here,
        # and prints the id.
        redact_item_id(item)


@pytest.hookimpl(tryfirst=True)  # before pytest deletes the session's directory
def pytest_sessionfinish(session: pytest.Session) -> None:
    """Let pytest's exit-time cleanup delete the temp trees of killed sessions."""
    # The terminal prints this after every hook here has run.
    if isinstance(session.shouldfail, str):
        session.shouldfail = redact_dsn_passwords(session.shouldfail)
    try:
        keep_session_dir(session.config)
        expire_dead_tmp_locks(session.config)
    except Exception as error:  # noqa: BLE001
        # Raised from here, it would replace the session's failures and summary.
        print(f"temp-tree housekeeping failed: {error!r}", file=sys.stderr)


# ===== REPORT REDACTION =====
#
# The test database's URL carries its password, and `--showlocals` prints any
# local that holds it. The first two hooks mask it in every report. `tryfirst`
# makes them the outermost wrappers, so they run after pytest's own have filled in
# the report, and before an xdist worker serializes it. The others cover what
# pytest prints outside those reports; there `tryfirst` runs them before the
# plugin that prints. `pytest_collection_modifyitems` above masks test ids.
#
# Some outputs are NOT masked. The ones we know of:
# - `-s`, which sends a test's own prints straight to the terminal. No hook sees
#   them, and rewriting `sys.stdout` would break the live output it is for.
# - `pytest.exit` before the session starts, whose message pytest writes to stderr
#   before it calls any hook. `test_reasons_never_interpolate_a_database_url.py`
#   refuses a URL in that call.
# - A `pytest.UsageError` raised while pytest starts.
# - `log_cli`, `--setup-show` and `--full-trace`, which no CI job turns on and
#   which print outside these hooks.
# - `record_testsuite_property`, which goes straight into the junit XML.


@pytest.hookimpl(wrapper=True, tryfirst=True)
def pytest_runtest_makereport(item, call):
    report = yield
    redact_report(report)
    return report


@pytest.hookimpl(wrapper=True, tryfirst=True)
def pytest_make_collect_report(collector):
    report = yield
    redact_report(report)
    return report


@pytest.hookimpl(tryfirst=True)
def pytest_runtest_logreport(report):
    """Mask a subtest's report, which pytest builds after the hooks above."""
    redact_report(report)


@pytest.hookimpl(tryfirst=True)
def pytest_warning_recorded(warning_message):
    redact_warning(warning_message)


@pytest.hookimpl(tryfirst=True)
def pytest_keyboard_interrupt(excinfo):
    """Mask the message of `pytest.exit`, and of a run stopped by `shouldstop`."""
    redact_exception_message(excinfo.value)


@pytest.hookimpl(tryfirst=True)
def pytest_internalerror(excrepr):
    redact_exception_repr(excrepr)


# ===== ASYNC DATABASE FIXTURES =====

# PostgreSQL test database URL (overridable via QONTINUI_TEST_PG_DSN or
# QONTINUI_TEST_PG; see the top of this file).
TEST_DATABASE_URL = f"postgresql+asyncpg://{_TEST_PG_DSN}"

# The advisory-lock key a pytest session holds on its test database:
# `int.from_bytes(b"qonttest", "big")`, the convention of MIGRATION_LOCK_KEY in
# `app/db/migration_lock.py`. Advisory locks are scoped to one database, so
# sessions on different databases never contend.
TEST_DATABASE_LOCK_KEY = 8173873295148807028

# A session-level advisory lock on one bigint appears in pg_locks with classid =
# high 32 bits, objid = low 32 bits and objsubid = 1.
_LOCK_HOLDER_SQL = """
    SELECT a.application_name, a.pid, a.backend_start
      FROM pg_locks l
      JOIN pg_stat_activity a ON a.pid = l.pid
     WHERE l.locktype = 'advisory'
       AND l.granted
       AND l.objsubid = 1
       AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
       AND ((l.classid::bigint << 32) | l.objid::bigint) = %s
     LIMIT 1
"""


def _database_in_use_message(holder: tuple[Any, ...] | None) -> str:
    """Why this run stopped. Names the database, never its user or password."""
    url = make_url(f"postgresql://{_TEST_PG_DSN}")
    database = f"{url.host}:{url.port or 5432}/{url.database}"
    held_by = (
        "{}, pid {}, connected since {}".format(*holder)
        if holder
        else "holder not visible"
    )
    return (
        f"test database {database} is in use by another pytest session ({held_by}); "
        "this run stopped before touching it. Give each concurrent run its own "
        "database: bash qontinui-claude-config/scripts/ephemeral-db.sh start "
        "pgvector, then export the DSN it prints as QONTINUI_TEST_PG_DSN"
    )


@pytest.fixture(scope="session")
def test_database_lock(request: pytest.FixtureRequest) -> Generator[Any, None, None]:
    """Hold the test database for this session, or stop the run.

    Anything that runs DDL on `TEST_DATABASE_URL`, or deletes rows other tests
    seeded there, must depend on this fixture first. It is not autouse, so a run
    without database tests still needs no Postgres. It yields the connection that
    holds the lock: closing it releases the lock, however the session ends.

    Do not request it inside a `try/except Exception`: `pytest.exit` raises an
    `Exception` subclass, and the handler would turn the refusal into a skip.
    """
    connection = psycopg2.connect(
        f"postgresql://{_TEST_PG_DSN}",
        application_name=f"qontinui-web-pytest:{os.getpid()}",
    )
    try:
        # Autocommit, so it never sits idle in a transaction for the whole run.
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_try_advisory_lock(%s)", (TEST_DATABASE_LOCK_KEY,))
            if not cursor.fetchone()[0]:
                cursor.execute(_LOCK_HOLDER_SQL, (TEST_DATABASE_LOCK_KEY,))
                message = _database_in_use_message(cursor.fetchone())
                # For an xdist worker, whose own output is lost: the controller
                # reads `shouldstop`, stops the run and prints it. Without it,
                # the worker's unfinished tests crash the controller.
                request.session.shouldstop = message
                pytest.exit(message, returncode=pytest.ExitCode.USAGE_ERROR)
        yield connection
    finally:
        connection.close()


def _run_sql(engine: AsyncEngine, statements: Sequence[str]) -> None:
    async def _go() -> None:
        async with engine.begin() as connection:
            for statement in statements:
                await connection.execute(text(statement))

    asyncio.run(_go())


def _require_sql(engine: AsyncEngine, statement: str, missing: str) -> None:
    """Run ``statement``; when it fails, skip, or fail where CI promises it works."""
    try:
        _run_sql(engine, [statement])
        return
    except Exception as error:  # noqa: BLE001 -- any failure means "not usable"
        cause = redact_dsn_passwords(f"{type(error).__name__}: {error}")
    # Imported here because the harness imports alembic, which most runs never need.
    from tests._alembic_harness import ci_promises_a_database

    # Outside the handler, so the report does not chain the driver's traceback.
    reason = f"{missing} at {redacted_url(TEST_DATABASE_URL)}: {cause}"
    if ci_promises_a_database():
        pytest.fail(
            f"{reason}\nGITHUB_ACTIONS is set, and every workflow that runs these "
            "tests provisions a pgvector Postgres, so this is a broken CI database, "
            "not a reason to skip.",
            pytrace=False,
        )
    pytest.skip(f"{reason}; set QONTINUI_TEST_PG_DSN or QONTINUI_TEST_PG")


def pgvector_test_engine(
    request: pytest.FixtureRequest, *setup: Sequence[str]
) -> Generator[AsyncEngine, None, None]:
    """An engine on `TEST_DATABASE_URL` with pgvector, after running ``setup``.

    For a module-scoped fixture: ``yield from pgvector_test_engine(request, SQL)``.
    Without a usable database it skips locally and FAILS in CI, where a skip would
    leave the module's contracts unchecked behind a green run.

    NullPool, because each `asyncio.run` has its own event loop and an asyncpg
    connection cannot cross loops.
    """
    engine = create_async_engine(TEST_DATABASE_URL, poolclass=NullPool, echo=False)
    try:
        _require_sql(engine, "SELECT 1", "test PostgreSQL unavailable")
        # Before any DDL, and outside any handler: see `test_database_lock`.
        request.getfixturevalue("test_database_lock")
        _require_sql(
            engine, "CREATE EXTENSION IF NOT EXISTS vector", "pgvector unavailable"
        )
        for statements in setup:
            _run_sql(engine, statements)
        yield engine
    finally:
        asyncio.run(engine.dispose())


# Session-scoped engine for reuse across tests
_test_engine = None


@pytest.fixture(scope="session")
def migrated_url() -> Generator[str, None, None]:
    """A throwaway database at the alembic heads, the shape production has.

    Session-scoped because the chain takes minutes to run. Tests share its rows, so
    each one creates its own user and reads only what that user owns.
    """
    from tests._alembic_harness import (
        admin_url_or_skip,
        backend_root,
        ephemeral_database,
        run_alembic,
    )

    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "migrated") as (_, url):
        run_alembic(backend_root(), url, "upgrade", "heads")
        yield url


@pytest_asyncio.fixture
async def session_factory(
    migrated_url: str,
) -> AsyncGenerator[async_sessionmaker[AsyncSession], None]:
    """Sessions on ``migrated_url``, with the application's own session setting."""
    engine = create_async_engine(
        migrated_url.replace("postgresql://", "postgresql+asyncpg://"),
        poolclass=NullPool,
    )
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


@pytest_asyncio.fixture(scope="session")
async def test_engine(test_database_lock):
    """
    Create a shared async engine for the test session.
    Creates all tables once at start of test session.
    """
    global _test_engine
    from app.db.base import Base
    from app.db.driver_errors import install_driver_error_scrub

    _test_engine = create_async_engine(
        TEST_DATABASE_URL,
        poolclass=NullPool,
        echo=False,
    )
    # As the app's engines are, so that every suite reads a violation the way
    # the app does: its text is withheld.
    install_driver_error_scrub(_test_engine)

    # The models live in several named Postgres schemas (auth, project,
    # coord, web, devenv, ...). The test DB is created from template0 and has
    # none of them; `Base.metadata.create_all` does NOT create schemas, so
    # table creation fails with InvalidSchemaNameError until the schemas
    # exist. Derive the set of declared schemas from the metadata and create
    # each (idempotently) before building the tables.
    from sqlalchemy import text as _sa_text

    declared_schemas = {
        table.schema for table in Base.metadata.tables.values() if table.schema
    }

    # pgvector: a few project.* tables declare VECTOR(...) columns. Try to
    # enable the extension in its OWN transaction first; a failed
    # CREATE EXTENSION aborts the surrounding transaction, so it must not
    # share the table-build transaction. If the server build doesn't ship
    # pgvector (common on a vanilla Postgres test instance) skip ONLY the
    # vector-dependent tables so the rest of the schema still builds. The
    # features under test here don't use vector columns.
    vector_available = True
    try:
        async with _test_engine.begin() as ext_conn:
            await ext_conn.execute(_sa_text("CREATE EXTENSION IF NOT EXISTS vector"))
    except Exception:  # noqa: BLE001 — best-effort; degrade gracefully
        vector_available = False

    # pg_trgm: agent.work_artifacts declares a ``gin_trgm_ops`` index on slug
    # (``plan_library_13_search_tsv_and_slug_trgm``), which create_all cannot
    # build without the extension. Unguarded, unlike vector above: pg_trgm is
    # a contrib module, which the official postgres and pgvector images (CI's
    # substrate) and RDS all carry; a distro build packages contrib
    # separately (e.g. ``postgresql-contrib``), and a substrate missing it
    # should fail loudly rather than quietly drop a table.
    async with _test_engine.begin() as ext_conn:
        await ext_conn.execute(_sa_text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))

    def _has_vector_column(table) -> bool:
        for col in table.columns:
            if "vector" in type(col.type).__name__.lower():
                return True
        return False

    # Create all tables at start of test session
    async with _test_engine.begin() as conn:
        for schema_name in sorted(declared_schemas):
            await conn.execute(_sa_text(f'CREATE SCHEMA IF NOT EXISTS "{schema_name}"'))

        if vector_available:
            tables_to_create = None  # create everything
        else:
            # Exclude vector-column tables AND, transitively, any table whose
            # FKs reference an excluded table (e.g. association tables like
            # project.ui_bridge_state_domain_knowledge) — otherwise their
            # CREATE TABLE fails on the missing referenced relation.
            excluded = {
                t.key for t in Base.metadata.tables.values() if _has_vector_column(t)
            }
            changed = True
            while changed:
                changed = False
                for t in Base.metadata.tables.values():
                    if t.key in excluded:
                        continue
                    for fk in t.foreign_keys:
                        if fk.column.table.key in excluded:
                            excluded.add(t.key)
                            changed = True
                            break
            tables_to_create = [
                t for t in Base.metadata.sorted_tables if t.key not in excluded
            ]

        await conn.run_sync(Base.metadata.create_all, tables=tables_to_create)

    yield _test_engine

    # Drop all tables at end of test session, but only while the lock is still
    # ours. If its connection died, another session may hold the database by now:
    # this raises, and nothing is dropped.
    with test_database_lock.cursor() as cursor:
        cursor.execute("SELECT 1")
    async with _test_engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)

    await _test_engine.dispose()
    _test_engine = None


@pytest_asyncio.fixture(scope="function")
async def async_db_session(test_engine) -> AsyncGenerator[AsyncSession, None]:
    """
    Create an async database session for testing.
    Uses PostgreSQL for full compatibility with production.
    Each test runs in a transaction that is rolled back after the test.
    """
    # Create session factory
    async_session_maker = sessionmaker(
        test_engine, class_=AsyncSession, expire_on_commit=False
    )

    # Start a transaction for the test
    async with test_engine.connect() as connection:
        transaction = await connection.begin()

        # Create session bound to the connection
        async with async_session_maker(bind=connection) as session:
            yield session

        # Rollback the transaction to clean up test data
        await transaction.rollback()


@pytest_asyncio.fixture(scope="function")
async def test_user(async_db_session: AsyncSession):
    """
    Create a test user in the database.
    """
    from app.models.user import User

    user = User(
        email=f"testuser_{uuid4()}@example.com",
        username=f"testuser_{uuid4().hex[:8]}",
        full_name="Test User",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    await async_db_session.refresh(user)

    return user
