"""Shared substrate for tests that run the real alembic chain.

Both migration tests need the same three things: a URL for the test Postgres,
a throwaway database inside it, and a way to invoke alembic against that
database. Before this module each test carried its own copy — ~60 duplicated
lines, and the copies had already drifted (one disposed its engine only on the
success path; both claimed a ``None`` return that no code path produced).

Why a throwaway database rather than the shared ``qontinui_test`` one
====================================================================

``conftest.py``'s ``test_engine`` fixture calls ``Base.metadata.create_all`` —
it does NOT run alembic, so that database's shape matches the SQLAlchemy models
rather than the revision chain. Running ``alembic upgrade`` on top of it would
either no-op (no version table) or collide with existing tables. A fresh
database is the only clean substrate, and it also lets a test walk
upgrade → downgrade → upgrade with no prior state, which is the only way to
catch a malformed ``down_revision`` or a downgrade that leaves residue.

CI provisions a Postgres service container at localhost:5432 (see
``.github/workflows/backend-ci.yml`` and ``tests/conftest.py``); locally these
tests skip unless one is reachable. In CI they fail. Point them at a different instance with
``QONTINUI_TEST_PG=host:port``, or at a throwaway database with a full
``QONTINUI_TEST_PG_DSN`` (e.g. from ``ephemeral-db.sh start pgvector``). Both
are ``conftest.py``'s overrides: it derives ``DATABASE_URL`` from them at
import time, and [`admin_database_url`] reads that.
"""

from __future__ import annotations

import ast
import contextlib
import functools
import importlib.util
import io
import logging
import os
import re
import subprocess
import sys
import traceback
import uuid
import warnings
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType
from typing import NamedTuple

import pytest
from alembic.config import CommandLine, Config
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import OperationalError

from tests._dsn_redaction import redact_dsn_passwords, redacted_url


def admin_database_url() -> str:
    """An admin URL to the test Postgres, matching ``conftest.py``'s credentials.

    Always returns a URL — reachability is a separate question, answered by
    [`can_connect`]. Async driver markers are stripped because alembic runs
    synchronously through psycopg2.
    """
    url = os.environ.get(
        "DATABASE_URL",
        "postgresql://qontinui_user:qontinui_dev_password@localhost:5432/qontinui_test",
    )
    return url.replace("postgresql+asyncpg://", "postgresql://")


def ci_promises_a_database() -> bool:
    """True where a Postgres is GUARANTEED, so an unreachable one is a defect.

    ``GITHUB_ACTIONS`` rather than the broader ``CI``: the promise is made by
    one specific thing, ``backend-ci.yml``'s ``services: postgres`` block. The
    runner-as-CI-node lane (``.qontinui/ci.toml``) runs no pytest today, and
    naming the narrower variable keeps it out of scope if it ever does.
    """
    return os.environ.get("GITHUB_ACTIONS") == "true"


#: Seconds libpq waits for one address to finish connecting; ``localhost`` can be
#: two. Without it, a server that accepts and then says nothing would hold the
#: test process for good.
_CONNECT_TIMEOUT_SECS = 5


@functools.cache
def connection_refusal(admin_url: str) -> str | None:
    """Why the server does not take a connection, password masked; None if it does.

    Remembered for the life of the process, because about 250 test modules ask at
    import. A test that needs a new answer uses the ``fresh_connection_answers``
    fixture. Two attempts, so that one slow connection does not decide a whole CI
    shard. Only ``OperationalError`` is an answer: any other error is a fault in
    the caller or here, and surfaces as itself.
    """
    engine = create_engine(
        admin_url,
        isolation_level="AUTOCOMMIT",
        connect_args={"connect_timeout": _CONNECT_TIMEOUT_SECS},
    )
    refusal = None
    try:
        for _ in range(2):
            try:
                with engine.connect() as conn:
                    conn.execute(text("SELECT 1"))
                return None
            except OperationalError as exc:
                refusal = redact_dsn_passwords(str(exc.orig).strip())
    finally:
        engine.dispose()
    return refusal


def can_connect(admin_url: str) -> bool:
    """True when the test Postgres accepts a connection — the skip predicate.

    Where CI promises a database it raises instead of answering False. Nearly
    every caller turns False into a skip, and a green run in which the migration
    tests never ran proves nothing. In a ``skipif`` mark the error stops the
    module's collection.
    """
    refusal = connection_refusal(admin_url)
    if refusal is not None and ci_promises_a_database():
        raise RuntimeError(
            f"no reachable Postgres at {redacted_url(admin_url)}, but "
            "GITHUB_ACTIONS is set. Every workflow that runs these tests "
            "provisions one as a `services: postgres` container and conftest.py "
            "points DATABASE_URL at it, so this is a broken CI database, not a "
            f"reason to skip. The server's answer: {refusal}"
        )
    return refusal is None


def admin_url_or_skip() -> str:
    """The test Postgres admin URL; skips the calling test when none answers.

    The one skip helper for tests that need a live database: a test or fixture
    calls it instead of pairing [`can_connect`] with its own ``pytest.skip``.
    ``test_live_walk_helpers_are_not_copied.py`` refuses a private copy. In CI it
    fails instead of skipping, as [`can_connect`] does.

    The reason shows the URL with its password masked, because pytest prints
    reasons to the console and the junit XML. A caller that needs its own
    message must mask the URL with [`redacted_url`] too;
    ``test_reasons_never_interpolate_a_database_url.py`` refuses one that does
    not.
    """
    url = admin_database_url()
    if not can_connect(url):
        pytest.skip(
            f"no reachable Postgres at {redacted_url(url)}; set QONTINUI_TEST_PG "
            "(host:port) or QONTINUI_TEST_PG_DSN"
        )
    return url


def backend_root() -> Path:
    """Resolve the backend root (where ``alembic.ini`` lives) from this file."""
    return Path(__file__).resolve().parent.parent


# The logging shape ``alembic.ini`` declares — ``[logger_root]`` at WARN with the
# ``console`` handler, ``[logger_alembic]`` at INFO, ``[logger_sqlalchemy]``
# (qualname ``sqlalchemy.engine``) at WARN, ``[formatter_generic]``. Installed
# for the duration of an in-process call in place of ``fileConfig`` (see
# ``_alembic_ini_logging``), so the captured stderr carries the same lines a
# subprocess's stderr did — every revision logs through
# ``alembic.runtime.migration``, and the migration tests assert on those lines.
_ALEMBIC_LOG_FORMAT = "%(levelname)-5.5s [%(name)s] %(message)s"
_ALEMBIC_ROOT_LEVEL = logging.WARNING
_ALEMBIC_LOGGER_LEVELS = {"alembic": logging.INFO, "sqlalchemy.engine": logging.WARNING}


@contextlib.contextmanager
def _alembic_ini_logging(stream: io.StringIO) -> Iterator[None]:
    """Route logging to ``stream`` exactly as ``alembic.ini`` would, then restore.

    ``fileConfig`` itself cannot be used in-process: it closes every live
    handler, replaces the root logger's handlers (pytest's capture handlers
    included) and, through ``disable_existing_loggers``, sets ``disabled`` on
    every ``app.*`` logger the test process already created — permanently, so a
    later test's ``caplog`` assertion would fail for a reason nowhere near it.
    ``alembic/env.py`` skips ``fileConfig`` when the harness says so, and this
    applies the same levels and handler for the call only.
    """
    root = logging.getLogger()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(logging.Formatter(_ALEMBIC_LOG_FORMAT))
    saved_root = (root.level, root.handlers[:])
    named = {name: logging.getLogger(name) for name in _ALEMBIC_LOGGER_LEVELS}
    saved_named = {
        name: (lg.level, lg.handlers[:], lg.propagate, lg.disabled)
        for name, lg in named.items()
    }
    root.handlers[:] = [handler]
    root.setLevel(_ALEMBIC_ROOT_LEVEL)
    for name, lg in named.items():
        lg.handlers[:] = []
        lg.setLevel(_ALEMBIC_LOGGER_LEVELS[name])
        lg.propagate = True
        lg.disabled = False
    try:
        yield
    finally:
        handler.flush()
        root.handlers[:] = saved_root[1]
        root.setLevel(saved_root[0])
        for name, lg in named.items():
            level, handlers, propagate, disabled = saved_named[name]
            lg.handlers[:] = handlers
            lg.setLevel(level)
            lg.propagate = propagate
            lg.disabled = disabled


@contextlib.contextmanager
def _isolated_process_state(cwd: Path) -> Iterator[None]:
    """Run the body in ``cwd``, then restore ``os.environ``, ``sys.path`` and cwd.

    A subprocess got all three for free. In-process, ``alembic/env.py`` reads
    ``DATABASE_URL`` from ``os.environ``, calls ``load_dotenv()`` (which ADDS any
    key in ``backend/.env`` that is not already set — on a dev box that is the
    developer's real settings) and inserts ``backend/`` into ``sys.path``; and
    ``alembic.ini``'s ``script_location`` is relative to the process cwd. None
    of that may outlive the call.
    """
    saved_env = os.environ.copy()
    saved_path = sys.path[:]
    saved_cwd = os.getcwd()
    os.chdir(cwd)
    try:
        yield
    finally:
        os.chdir(saved_cwd)
        sys.path[:] = saved_path
        for key in set(os.environ) - set(saved_env):
            del os.environ[key]
        for key, value in saved_env.items():
            if os.environ.get(key) != value:
                os.environ[key] = value


@contextlib.contextmanager
def _warnings_to(stream: io.StringIO) -> Iterator[None]:
    """Print Python warnings to ``stream`` for the call instead of raising them.

    In-process, a warning raised by alembic or a revision would otherwise land
    in pytest's warning collection — and under a ``-W error`` /
    ``filterwarnings = error`` configuration it would become an exception, so a
    deprecation alembic emits on EVERY call would turn every ``run_alembic`` into
    exit 1. Here every warning is printed to the captured stderr and the call
    carries on. That is somewhat MORE output than a child process gave: Python's
    default filters hid library DeprecationWarnings there, and the ``default``
    action shows them — deliberately, since a deprecation in the migration path
    is worth seeing in a failing test's stderr. The previous filters and hook
    are restored on exit.
    """

    def _show(
        message: Warning | str,
        category: type[Warning],
        filename: str,
        lineno: int,
        file: object = None,
        line: str | None = None,
    ) -> None:
        stream.write(warnings.formatwarning(message, category, filename, lineno, line))

    with warnings.catch_warnings():
        warnings.simplefilter("default")
        warnings.showwarning = _show
        yield


def _exit_status(code: object) -> int:
    """The status a process would have exited with for ``sys.exit(code)``."""
    if code is None:
        return 0
    if isinstance(code, int):
        return code & 0xFF
    return 1


def run_alembic(
    cwd: Path,
    db_url: str,
    *args: str,
    expect_success: bool = True,
) -> subprocess.CompletedProcess[str]:
    """Run alembic against ``db_url`` IN-PROCESS and return a completed process.

    The return type is still ``subprocess.CompletedProcess`` — ``returncode``,
    ``stdout`` and ``stderr`` — so no caller changes. What changed is that no
    process is spawned. Backend CI makes ~285 of these calls per run, and each
    used to pay a fresh interpreter plus the ``alembic`` / ``sqlalchemy`` /
    ``app`` imports (~9 s per call in CI, plan
    ``2026-09-12-backend-ci-pays-a-model-import-on-every-alembic-invocation``).
    In-process those imports are paid once per test session.

    Faithful to the CLI on the four things that matter:

    * **argv** is parsed by alembic's own ``CommandLine`` parser and dispatched
      by its own ``run_cmd``, and the parsed namespace is passed to ``Config``
      as ``cmd_opts`` — which is what ``alembic/env.py``'s lazy model import
      keys on, so ``upgrade`` / ``downgrade`` / ``stamp`` skip the model tree
      exactly as from the command line.
    * **The URL** is passed both ways (``-x db_url=`` and ``DATABASE_URL``) so
      the call does not depend on which side ``alembic/env.py`` reads.
    * **Output** — ``sys.stdout`` / ``sys.stderr`` are captured for the call,
      ``Config(stdout=...)`` too (its default is bound at import time, so it
      would escape a redirect), and logging is routed to the captured stderr in
      the shape ``alembic.ini`` declares. Offline ``--sql`` output, revision
      log lines and ``FAILED:`` messages all land where a subprocess put them.
    * **Failure** — an exception becomes ``returncode=1`` with its full
      traceback appended to ``stderr``; ``sys.exit`` keeps its status (alembic's
      ``FAILED:`` path exits ``-1``, i.e. 255). ``KeyboardInterrupt`` and
      ``pytest.fail`` / ``pytest.skip`` propagate. Python warnings are printed to
      ``stderr`` rather than raised into pytest's warning machinery.

    Process-global state ``env.py`` touches — ``os.environ``, ``sys.path``,
    cwd, and logging — is restored after the call (see
    ``_isolated_process_state`` and ``_alembic_ini_logging``).

    Deliberately NOT raising on failure by default: the failure is raised as an
    assertion carrying both streams instead, because a migration test that
    fails only in CI is exactly where alembic's traceback is needed.

    ``expect_success=False`` INVERTS that assertion, for the migration that is
    supposed to refuse. A revision whose job is to fail closed — one that raises
    on a catalog state it must not accept — needs a test that drives it there,
    and the default assertion makes the correct outcome indistinguishable from a
    broken migration: the helper fires first and reports "alembic ... failed with
    exit 1" for a refusal the test was asking for.
    """
    argv = ["-x", f"db_url={db_url}", *args]
    out, err = io.StringIO(), io.StringIO()
    returncode = 0
    with (
        _isolated_process_state(cwd),
        contextlib.redirect_stdout(out),
        contextlib.redirect_stderr(err),
        _alembic_ini_logging(err),
        _warnings_to(err),
    ):
        os.environ["DATABASE_URL"] = db_url
        cli = CommandLine(prog="alembic")
        try:
            options = cli.parser.parse_args(argv)
            if not hasattr(options, "cmd"):
                cli.parser.error("too few arguments")
            # The same ini / pyproject.toml resolution `alembic` itself does
            # (CommandLine.main), so ALEMBIC_CONFIG and `-c` behave identically.
            toml_file, ini_file = cli._inis_from_config(options)
            config = Config(
                file_=ini_file,
                toml_file=toml_file,
                ini_section=options.name,
                cmd_opts=options,
                stdout=out,
                attributes={"configure_logger": False},
            )
            cli.run_cmd(config, options)
        except SystemExit as exc:
            returncode = _exit_status(exc.code)
            if not isinstance(exc.code, (int, type(None))):
                print(exc.code, file=err)
        except Exception:
            # Not BaseException: `pytest.fail` / `pytest.skip` (and a timeout
            # plugin's) must propagate, never be read as the migration
            # refusing — which `expect_success=False` would pass.
            traceback.print_exc(file=err)
            returncode = 1
    # `args` is shown by the repr a failing test prints, so the URL is masked
    # here; alembic already had the plaintext one.
    proc = subprocess.CompletedProcess(
        args=["alembic", "-x", f"db_url={redacted_url(db_url)}", *args],
        returncode=returncode,
        stdout=out.getvalue(),
        stderr=err.getvalue(),
    )
    if expect_success:
        assert proc.returncode == 0, (
            f"alembic {' '.join(args)} failed with exit {proc.returncode}\n"
            f"--- stdout ---\n{proc.stdout}\n--- stderr ---\n{proc.stderr}"
        )
    else:
        assert proc.returncode != 0, (
            f"alembic {' '.join(args)} unexpectedly SUCCEEDED (exit 0) when the "
            "test required it to refuse\n"
            f"--- stdout ---\n{proc.stdout}\n--- stderr ---\n{proc.stderr}"
        )
    return proc


@contextlib.contextmanager
def ephemeral_database(
    admin_url: str, name_prefix: str
) -> Iterator[tuple[Engine, str]]:
    """Create a throwaway database, yield ``(engine, url)``, then drop it.

    Teardown runs whatever the body did: the engine is disposed first (so its
    pooled connections do not block the drop), lingering backends are
    terminated, then the database is dropped. Cleanup failures are suppressed
    rather than allowed to replace the body's own exception — a masked
    assertion error is far more expensive to debug than a leaked temp database.
    """
    db_name = f"{name_prefix}_{uuid.uuid4().hex[:12]}"
    base, _, _ = admin_url.rpartition("/")
    db_url = f"{base}/{db_name}"

    admin_engine = create_engine(admin_url, isolation_level="AUTOCOMMIT")
    target_engine: Engine | None = None
    try:
        with admin_engine.connect() as conn:
            conn.execute(text(f'CREATE DATABASE "{db_name}"'))
        target_engine = create_engine(db_url)
        yield target_engine, db_url
    finally:
        if target_engine is not None:
            with contextlib.suppress(Exception):
                target_engine.dispose()
        with contextlib.suppress(Exception):
            with admin_engine.connect() as conn:
                conn.execute(
                    text(
                        """
                        SELECT pg_terminate_backend(pid)
                          FROM pg_stat_activity
                         WHERE datname = :name
                           AND pid <> pg_backend_pid()
                        """
                    ),
                    {"name": db_name},
                )
                conn.execute(text(f'DROP DATABASE IF EXISTS "{db_name}"'))
        with contextlib.suppress(Exception):
            admin_engine.dispose()


def table_exists(engine: Engine, schema: str, table: str) -> bool:
    """True when ``schema.table`` is present in ``information_schema``."""
    sql = text(
        """
        SELECT EXISTS(
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = :schema AND table_name = :table
        )
        """
    )
    with engine.connect() as conn:
        return bool(conn.execute(sql, {"schema": schema, "table": table}).scalar())


def index_exists(engine: Engine, index_name: str, schema: str = "coord") -> bool:
    """True when ``index_name`` exists in ``schema`` (``pg_indexes`` has no prefix)."""
    sql = text(
        """
        SELECT EXISTS(
            SELECT 1 FROM pg_indexes
            WHERE schemaname = :schema AND indexname = :idx
        )
        """
    )
    with engine.connect() as conn:
        return bool(conn.execute(sql, {"schema": schema, "idx": index_name}).scalar())


# --------------------------------------------------------------------------
# Catalog readers
#
# These were copied into every migration test that needed them, which is the
# drift this module's docstring was written about. They live here now.
#
# One object by name: [`column_info`], [`constraint_state`], [`index_state`]. Every
# one of a table: [`table_columns`], [`table_constraints`], [`table_indexes`]. What
# is still private reads something these do not hold, or is one of the
# `_columns` readers, which return a dozen different shapes.
# A private reader of ONE named constraint is refused by
# `test_live_walk_helpers_are_not_copied.py`: use [`constraint_state`].
# --------------------------------------------------------------------------


def column_info(
    engine: Engine, table: str, column: str, schema: str = "coord"
) -> tuple[str, str, str | None] | None:
    """``(data_type, is_nullable, column_default)`` for the column, or None."""
    sql = text(
        """
        SELECT data_type, is_nullable, column_default
          FROM information_schema.columns
         WHERE table_schema = :schema
           AND table_name = :table
           AND column_name = :column
        """
    )
    with engine.connect() as conn:
        row = conn.execute(
            sql, {"schema": schema, "table": table, "column": column}
        ).fetchone()
    return (row[0], row[1], row[2]) if row else None


def table_columns(
    engine: Engine, table: str, schema: str = "coord"
) -> dict[str, tuple[str, str, str | None]]:
    """Every column of ``schema.table`` in order, each as [`column_info`] has it.

    Empty when the table is absent.
    """
    sql = text(
        """
        SELECT column_name, data_type, is_nullable, column_default
          FROM information_schema.columns
         WHERE table_schema = :schema AND table_name = :table
         ORDER BY ordinal_position
        """
    )
    with engine.connect() as conn:
        rows = conn.execute(sql, {"schema": schema, "table": table}).all()
    return {row[0]: (row[1], row[2], row[3]) for row in rows}


def scalar(engine: Engine, sql: str, **params: object) -> object:
    """One value from a one-row query. Raises if the query returns no row."""
    with engine.connect() as conn:
        return conn.execute(text(sql), params).scalar_one()


def column_comment(
    engine: Engine, table: str, column: str, schema: str = "coord"
) -> str | None:
    """``col_description`` for the column: its comment, or None.

    ``scalar_one_or_none``, not ``scalar_one``: an ABSENT column yields no row
    at all, and the caller asking "what comment does this carry" is entitled to
    ``None`` for both "no comment" and "no column". The copies this replaced
    used ``scalar_one`` under a ``str | None`` annotation, so
    ``assert column_comment(...) is None`` after a drop raised ``NoResultFound``
    instead of failing on its own terms.
    """
    with engine.connect() as conn:
        return conn.execute(  # type: ignore[return-value]
            text(
                """
                SELECT col_description(att.attrelid, att.attnum)
                  FROM pg_attribute att
                 WHERE att.attrelid = to_regclass(:schema || '.' || :table)
                   AND att.attname = :column
                   AND att.attnum > 0
                   AND NOT att.attisdropped
                """
            ),
            {"schema": schema, "table": table, "column": column},
        ).scalar_one_or_none()


class ConstraintState(NamedTuple):
    """One constraint as the catalog holds it. See [`constraint_state`]."""

    kind: str
    """``contype``: ``c`` CHECK, ``f`` foreign key, ``p`` primary key, ``u`` unique,
    ``x`` exclusion, ``t`` constraint trigger."""
    validated: bool
    """``convalidated``: False for a constraint added ``NOT VALID``."""
    definition: str
    """``pg_get_constraintdef``, with every relation schema-qualified."""
    columns: tuple[str, ...]
    """The constrained columns, in key order."""
    on_delete: str | None
    """``confdeltype`` of a foreign key (``c`` cascade, ``n`` set null), else None."""


_CONSTRAINTS_OF_A_TABLE = """
    SELECT c.conname::text, c.contype::text, c.convalidated,
           pg_get_constraintdef(c.oid),
           ARRAY(
               SELECT a.attname::text
                 FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                 JOIN pg_attribute a
                   ON a.attrelid = c.conrelid AND a.attnum = k.attnum
                ORDER BY k.ord
           ),
           CASE WHEN c.contype = 'f' THEN c.confdeltype::text END
      FROM pg_constraint c
     WHERE c.conrelid = to_regclass(:schema || '.' || :table)
"""


def _read_constraints(
    engine: Engine, condition: str, **params: object
) -> dict[str, ConstraintState]:
    """The search path is pinned so ``definition`` does not depend on the role's."""
    with engine.begin() as conn:
        conn.execute(text("SET LOCAL search_path = pg_catalog"))
        rows = conn.execute(
            text(f"{_CONSTRAINTS_OF_A_TABLE} AND {condition} ORDER BY c.conname"),
            params,
        ).all()
    return {r[0]: ConstraintState(r[1], r[2], r[3], tuple(r[4]), r[5]) for r in rows}


def constraint_state(
    engine: Engine, table: str, name: str, schema: str = "coord"
) -> ConstraintState | None:
    """The named constraint on ``schema.table``, or None.

    None both when the table is absent and when it carries no such constraint.
    The lookup is scoped to the table, because Postgres lets two tables carry
    constraints of the same name.
    """
    return _read_constraints(
        engine, "c.conname = :name", schema=schema, table=table, name=name
    ).get(name)


def table_constraints(
    engine: Engine, table: str, schema: str = "coord"
) -> dict[str, ConstraintState]:
    """Every constraint on ``schema.table`` by name. Raises when it is absent.

    Raising keeps a check that a table carries no such constraint from passing
    because the table is gone or misnamed.

    Without ``NOT NULL``, which Postgres 18 records as constraints of kind ``n``
    and earlier versions do not. [`table_columns`] has the nullability.
    """
    found = _read_constraints(engine, "c.contype <> 'n'", schema=schema, table=table)
    if not found and not table_exists(engine, schema, table):
        raise LookupError(f"no table {schema}.{table}")
    return found


def primary_key(engine: Engine, table: str, schema: str = "coord") -> str | None:
    """The primary key's whole definition, ``PRIMARY KEY (b, a)``; None without one.

    The definition and not only the columns, so that a key which becomes
    ``DEFERRABLE`` or gains ``INCLUDE`` columns is seen. Raises as
    [`table_constraints`] does.
    """
    for state in table_constraints(engine, table, schema).values():
        if state.kind == "p":
            return state.definition
    return None


# --------------------------------------------------------------------------
# Index readers, for revisions that build an index CONCURRENTLY
#
# A killed CONCURRENTLY build leaves an INVALID index that ``IF NOT EXISTS``
# keeps. So a test of such a revision checks validity and the key and predicate
# as Postgres renders them, and tells a REINDEX (same oid, new storage file)
# from a rebuild (new oid) and from no work at all. Older suites keep private
# single-index copies of these. New tests use these instead.
# --------------------------------------------------------------------------


def index_state(
    engine: Engine, index_name: str, schema: str = "coord"
) -> tuple[bool, bool, str]:
    """``(indisvalid, indisunique, predicate)``, predicate ``""`` when none.

    Raises when the index does not exist.
    """
    with engine.connect() as conn:
        row = conn.execute(
            text(
                """
                SELECT i.indisvalid, i.indisunique,
                       pg_get_expr(i.indpred, i.indrelid)
                  FROM pg_index i
                  JOIN pg_class c ON c.oid = i.indexrelid
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = :schema AND c.relname = :idx
                """
            ),
            {"schema": schema, "idx": index_name},
        ).one()
    return bool(row[0]), bool(row[1]), str(row[2] or "")


def table_indexes(engine: Engine, table: str, schema: str = "coord") -> dict[str, str]:
    """Every index on ``schema.table``: name to definition, constraints' included.

    Empty when the table is absent. The search path is pinned as for
    [`table_constraints`].
    """
    with engine.begin() as conn:
        conn.execute(text("SET LOCAL search_path = pg_catalog"))
        rows = conn.execute(
            text(
                """
                SELECT indexname::text, indexdef FROM pg_indexes
                 WHERE schemaname = :schema AND tablename = :table
                 ORDER BY indexname
                """
            ),
            {"schema": schema, "table": table},
        ).all()
    return {row[0]: row[1] for row in rows}


def index_definition(engine: Engine, index_name: str, schema: str = "coord") -> str:
    """``pg_get_indexdef`` for the index: its key as Postgres renders it."""
    with engine.connect() as conn:
        return str(
            conn.execute(
                text("SELECT pg_get_indexdef(CAST(:q AS regclass))"),
                {"q": f"{schema}.{index_name}"},
            ).scalar_one()
        )


def index_oid(engine: Engine, index_name: str, schema: str = "coord") -> int:
    """The index's oid. A drop and re-create changes it; a REINDEX keeps it."""
    with engine.connect() as conn:
        return int(
            conn.execute(
                text("SELECT CAST(:q AS regclass)::oid"),
                {"q": f"{schema}.{index_name}"},
            ).scalar_one()
        )


def index_filenode(engine: Engine, index_name: str, schema: str = "coord") -> int:
    """The index's storage file. A REINDEX gives it a new one under the same oid."""
    with engine.connect() as conn:
        return int(
            conn.execute(
                text(
                    "SELECT relfilenode FROM pg_class WHERE oid = CAST(:q AS regclass)"
                ),
                {"q": f"{schema}.{index_name}"},
            ).scalar_one()
        )


def is_superuser(engine: Engine) -> bool:
    """Whether the connected role may write ``pg_index``, as
    :func:`invalidate_index` needs."""
    with engine.connect() as conn:
        return (
            conn.execute(text("SELECT current_setting('is_superuser')")).scalar()
            == "on"
        )


def invalidate_index(engine: Engine, index_name: str, schema: str = "coord") -> None:
    """Mark the index INVALID, the state a killed CONCURRENTLY build leaves.

    Writes ``pg_index``, so the role must be a superuser (:func:`is_superuser`).
    """
    with engine.begin() as conn:
        updated = conn.execute(
            text(
                """
                UPDATE pg_index i
                   SET indisvalid = false
                  FROM pg_class c
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE c.oid = i.indexrelid
                   AND n.nspname = :schema AND c.relname = :idx
                """
            ),
            {"schema": schema, "idx": index_name},
        ).rowcount
    assert updated == 1, f"expected to invalidate exactly {schema}.{index_name}"


def load_revision_module(path: Path, module_name: str) -> ModuleType:
    """Import a revision file directly, so its functions can be re-invoked.

    Alembic's own runner will not do this: once ``alembic_version`` names the
    revision, a second ``upgrade <rev>`` is a no-op. Loading by path is the only
    way to exercise a revision's idempotency guards.
    """
    spec = importlib.util.spec_from_file_location(module_name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _alembic_graph() -> ModuleType:
    """The head gate's own module, ``scripts/ci/_alembic_graph.py``.

    Imported lazily and by path-on-``sys.path`` because ``scripts/ci`` is not a
    package of this backend; importing it here rather than in each test keeps
    the ``sys.path`` edit in one place.
    """
    scripts_ci = str(backend_root().parent / "scripts" / "ci")
    if scripts_ci not in sys.path:
        sys.path.insert(0, scripts_ci)
    import _alembic_graph

    return _alembic_graph


def declared_parent_revision_ids(source: str) -> list[str] | None:
    """Every parent a revision file's ``down_revision`` declares, in order.

    Read through THE GATE'S OWN PARSER (``parse_source`` + ``parent_refs``), not
    a private regex, so a migration test cannot disagree with the lane that
    actually blocks about what a parent is: the text is masked (a docstring that
    discusses ``down_revision`` cannot supply one), a trailing ``# ...`` comment
    is skipped (a paren inside it cannot truncate a wrapped assignment), both
    quote styles and the formatter-wrapped ``= (\\n"x"\\n)`` form are read, and a
    merge tuple yields ALL its parents rather than its first. ``None`` when the
    source declares no ``revision = ...`` at all.
    """
    graph = _alembic_graph()
    parsed = graph.parse_source(source)
    if parsed is None:
        return None
    return graph.parent_refs(parsed[1])


def declared_parent_revision_id(source: str, label: str) -> str:
    """The ONE parent a revision file declares — refusing a merge or a root.

    ``label`` names the file in the failure message. A migration test walks
    back to this parent and asserts against the "clean" database it finds
    there, so it needs exactly one place to stop: a merge revision (a tuple)
    needs its own downgrade target chosen deliberately, never the tuple's first
    element, and a root revision has no parent to rewind to.
    """
    parents = declared_parent_revision_ids(source)
    assert parents is not None, f"{label} declares no parseable revision id"
    assert len(parents) == 1, (
        f"{label} must declare exactly ONE parent so the downgrade walk has one "
        f"place to stop; the head gate's parser read {parents!r} from its "
        f"down_revision. A merge revision (a tuple) needs its own downgrade "
        f"target chosen deliberately, not the tuple's first element."
    )
    return parents[0]


# A SQL string literal, with `''` as the escaped apostrophe.
_SQL_LITERAL = re.compile(r"'((?:[^']|'')*)'")


def comment_body_from_source(
    source: str, qualified_column: str, *, object_kind: str = "COLUMN"
) -> str:
    """The ``COMMENT ON <object_kind>`` body a revision's SOURCE emits.

    PostgreSQL concatenates adjacent string literals separated by a newline, and
    the revisions here write each comment as one such run inside a triple-quoted
    block. The doubled apostrophes are collapsed the way the SQL parser collapses
    them, so the result is what ``col_description`` will return.

    Exists so a test can compare against the ONE author of a body rather than
    holding a copy of it: two revisions restore ``pdaw_01``'s two comments, and a
    third copy in a test is the divergence such a test exists to catch.

    ``object_kind`` is ``COLUMN`` by default and ``TABLE`` for a
    ``COMMENT ON TABLE`` (``pdpub_01`` ships one, and its body carries the D1
    tenant-agnosticism contract, so it is worth reading back).

    The marker is matched whitespace-TOLERANTLY. A revision is free to wrap a
    long ``COMMENT ON COLUMN coord.<table>.<column> IS`` across two source lines
    — ``pdpub_02`` does, for the two ``prompt_document_versions`` columns — and a
    literal ``str.find`` on the one-line spelling reports that as "the source no
    longer contains this comment", which reads like a deleted comment rather
    than like a wrapped line.
    """
    marker_re = re.compile(
        r"COMMENT\s+ON\s+"
        + object_kind
        + r"\s+"
        + re.escape(qualified_column)
        + r"\s+IS"
    )
    matches = list(marker_re.finditer(source))
    assert matches, (
        f"source no longer contains a COMMENT ON {object_kind} for {qualified_column!r}"
    )
    assert len(matches) == 1, (
        f"COMMENT ON {object_kind} {qualified_column} appears {len(matches)} "
        "times; this reader would silently pick the first, which is not "
        "necessarily the one the caller meant"
    )
    marker = matches[0].group(0)
    start = matches[0].end()
    end = source.find('"""', start)
    assert end > start, f"unterminated COMMENT block for {qualified_column}"

    remainder = _SQL_LITERAL.sub("", source[start:end])
    assert not remainder.strip(), (
        "the COMMENT block holds something other than adjacent string "
        f"literals, so this reader cannot reassemble it: {remainder!r}"
    )

    parts = _SQL_LITERAL.findall(source[start:end])
    assert parts, f"no SQL string literals found after {marker!r}"
    return "".join(part.replace("''", "'") for part in parts)


@dataclass(frozen=True)
class UpgradeExecute:
    """One ``op.execute(...)`` call inside a revision's ``upgrade()``."""

    #: The call's argument, or None when it is not ONE static ``str`` literal.
    sql: str | None
    #: True when the call sits inside ``with op.get_context().autocommit_block():``.
    in_autocommit_block: bool


def _is_autocommit_block(item: ast.withitem) -> bool:
    """``op.get_context().autocommit_block()`` exactly, with no arguments."""
    call = item.context_expr
    if not (isinstance(call, ast.Call) and not call.args and not call.keywords):
        return False
    method = call.func
    if not (isinstance(method, ast.Attribute) and method.attr == "autocommit_block"):
        return False
    ctx = method.value
    return (
        isinstance(ctx, ast.Call)
        and isinstance(ctx.func, ast.Attribute)
        and ctx.func.attr == "get_context"
        and isinstance(ctx.func.value, ast.Name)
        and ctx.func.value.id == "op"
    )


def upgrade_execute_calls(
    path: Path, *, function: str = "upgrade"
) -> list[UpgradeExecute]:
    """Every ``op.execute(...)`` in ``function`` (default ``upgrade()``), via ``ast``.

    Lets a test run a revision's REAL DDL without a copy that can drift, and
    check the call shapes coord's migration classifier requires: a static
    inline literal argument (anything else is reported as ``sql=None``) and,
    for a CONCURRENTLY build, an enclosing ``autocommit_block``.

    ``function="downgrade"`` reads ``downgrade()`` the same way, for a test that
    holds the rollback path to the same shape.
    """
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    upgrades = [
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == function
    ]
    assert len(upgrades) == 1, f"{path.name} must define exactly one {function}()"

    calls: list[UpgradeExecute] = []

    def visit(node: ast.AST, in_block: bool) -> None:
        if isinstance(node, ast.With):
            in_block = in_block or any(_is_autocommit_block(i) for i in node.items)
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "execute"
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "op"
        ):
            arg = node.args[0] if len(node.args) == 1 and not node.keywords else None
            sql = (
                arg.value
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str)
                else None
            )
            calls.append(UpgradeExecute(sql=sql, in_autocommit_block=in_block))
        for child in ast.iter_child_nodes(node):
            visit(child, in_block)

    for statement in upgrades[0].body:
        visit(statement, False)
    return calls


def executed_sql(path: Path, *, function: str = "upgrade") -> list[str]:
    """The SQL of every ``op.execute(...)`` in ``function``, verbatim.

    For a test that reads line structure, runs the SQL again, or reads a revision
    [`statement_shape`] refuses (a ``try`` or an ``if``). Any other ``op.<x>(...)``
    fails, except the ``with`` line of an autocommit block. A helper call is not
    seen, so a test that can use ``statement_shape`` should.
    """
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    others: list[str] = []

    def visit(node: ast.AST) -> None:
        if isinstance(node, ast.withitem) and _is_autocommit_block(node):
            return
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "op"
            and node.func.attr != "execute"
        ):
            others.append(ast.unparse(node))
        for child in ast.iter_child_nodes(node):
            visit(child)

    for fn in tree.body:
        if isinstance(fn, ast.FunctionDef) and fn.name == function:
            visit(fn)
    assert not others, f"{path.name}: {function}() also calls {others}"
    sqls = [call.sql for call in upgrade_execute_calls(path, function=function)]
    literals = [sql for sql in sqls if sql is not None]
    assert len(literals) == len(sqls), (
        f"{path.name}: an op.execute in {function}() is not one string literal"
    )
    return literals


# ---------------------------------------------------------------------------
# Recorded-SQL helpers for revisions written as static ``op.execute`` DDL.
#
# topcons_01's and kernel_gauges_01's tests each carried a private copy of
# these, and scanned for forbidden clauses only on the lines containing
# ``ADD COLUMN``, so a ``NOT NULL`` or ``DEFAULT`` on a continuation line, a
# ``NOT NULL`` split across lines, or an ``ADD CONSTRAINT`` in the same ALTER
# passed. runmem_01's test (web#2207, open when this landed, still carrying its
# own private copy) fixed the scan; this hoists that fix so every migration
# test can share it.
# ---------------------------------------------------------------------------

#: Clauses a nullable "NULL means UNKNOWN" column's ADD must never carry: each
#: either fabricates a reading or puts a second door on an input coord
#: validates app-side.
FORBIDDEN_ADD_CLAUSES: tuple[str, ...] = (
    "NOT NULL",
    "DEFAULT",
    "CHECK",
    "CONSTRAINT",
    "REFERENCES",
    "UNIQUE",
)


def recorded_sql(
    module: ModuleType, step: str, monkeypatch: pytest.MonkeyPatch
) -> list[str]:
    """Run ``module.upgrade()`` / ``downgrade()`` against a recording ``op``.

    Returns every ``op.execute`` argument, in order, as a string. Only
    ``execute`` is stubbed: a revision that reaches for any other ``op``
    method raises ``AttributeError``, which is the right failure for a test
    that relies on the DDL being static ``op.execute`` text.
    """
    executed: list[str] = []

    class _RecordingOp:
        @staticmethod
        def execute(sql: object) -> None:
            executed.append(str(sql))

    monkeypatch.setattr(module, "op", _RecordingOp)
    getattr(module, step)()
    return executed


def alter_statement(statements: list[str], schema: str, table: str, verb: str) -> str:
    """The ONE ``ALTER TABLE <schema>.<table> ... <verb> COLUMN`` statement.

    Fails (assert) on zero or on more than one, so a revision that splits its
    ADD across two ALTERs is caught rather than half-read.
    """
    head = re.compile(rf"^\s*ALTER TABLE {re.escape(schema)}\.{re.escape(table)}\s")
    found = [
        sql for sql in statements if head.match(sql) and f"{verb} COLUMN" in sql.upper()
    ]
    assert len(found) == 1, (
        f"expected one {verb} statement for {schema}.{table}, got {len(found)}"
    )
    return found[0]


def collapsed_upper(sql: str) -> str:
    """``sql`` upper-cased with every whitespace run collapsed to one space."""
    return " ".join(sql.upper().split())


def forbidden_add_clauses(
    statement: str, clauses: tuple[str, ...] = FORBIDDEN_ADD_CLAUSES
) -> list[str]:
    """The forbidden clauses present ANYWHERE in ``statement``.

    Reads the WHOLE statement, whitespace-collapsed, so a clause on a
    continuation line or split across lines is found; matches on word
    boundaries, so a column NAMED ``default_x`` or ``checked_at`` is not.
    """
    text_ = collapsed_upper(statement)
    return [
        clause
        for clause in clauses
        if re.search(rf"(?<![\w]){re.escape(clause)}(?![\w])", text_)
    ]


# A ``COMMENT ON ... IS`` and the run of string literals after it. Only this text
# is prose: a ``DO`` block may ``EXECUTE 'DROP ...'``, so other strings are kept.
_COMMENT_TEXT = re.compile(
    r"(\bCOMMENT\s+ON\b[^';]*?\bIS\s+)E?'(?:[^']|'')*'(?:\s*'(?:[^']|'')*')*", re.I
)


def _without_comment_text(sql: str) -> str:
    return _COMMENT_TEXT.sub(r"\1''", sql)


def backfill_statements(statements: list[str]) -> list[str]:
    """Every recorded statement that may write rows.

    Any statement that, outside the text of a ``COMMENT ON``,
    mentions ``UPDATE``, ``INSERT`` or ``COPY`` as a word — so a
    ``WITH ... UPDATE`` or a ``DO`` block is caught, not only a statement that
    starts with the verb.
    """
    return [
        sql
        for sql in statements
        if re.search(r"\b(UPDATE|INSERT|COPY)\b", _without_comment_text(sql), re.I)
    ]


def drop_statements(statements: list[str]) -> list[str]:
    """Every recorded statement naming ``DROP`` outside a comment's own text.

    Case-insensitive and word-bounded. A column comment that mentions dropping
    something is not a false positive, and a ``DROP`` chained after a comment in
    the same ``op.execute`` is still found.
    """
    return [
        sql
        for sql in statements
        if re.search(r"\bDROP\b", _without_comment_text(sql), re.I)
    ]


def assert_nullable_add_only(statements: list[str], schema: str, table: str) -> None:
    """The recorded ``upgrade()`` is ONE nullable ADD on ``schema.table``, then
    only ``COMMENT ON COLUMN`` statements: no forbidden clause anywhere in the
    ADD, no DROP, no backfill.

    Static (no database), so it runs where the DB walks skip. For a revision
    that also emits a lock bound, compose the parts by hand instead.
    """
    add = alter_statement(statements, schema, table, "ADD")
    found = forbidden_add_clauses(add)
    assert not found, f"the ADD carries {found}; NULL is load-bearing"
    assert not drop_statements(statements), drop_statements(statements)
    assert not backfill_statements(statements), (
        "the revision backfills; rows written before it must keep NULL"
    )
    # Pin the shape so a second ALTER the finder's anchor does not match
    # (``ALTER TABLE ONLY``, another table, a ``SET DEFAULT``) cannot slip past.
    others = [sql for sql in statements if sql is not add]
    assert all(sql.lstrip().startswith("COMMENT ON COLUMN") for sql in others), others


# ---------------------------------------------------------------------------
# Reading a revision's statement shape and its offline render. What coord's
# alembic re-point would call destructive is read in tests/_e6_mirror.py.
#
# Revision-agnostic, so migration tests share one copy instead of each carrying
# its own. tests/test_alembic_harness_revision_scans.py pins them.
# ---------------------------------------------------------------------------


def collapsed(sql: str) -> str:
    """``sql`` with every whitespace run collapsed to one space, case kept."""
    return " ".join(sql.split())


#: How [`statement_shape`] renders an ``autocommit_block``: entering one COMMITs
#: the open transaction, leaving it BEGINs the next.
ENTER_AUTOCOMMIT = "<enter autocommit_block: COMMIT>"
LEAVE_AUTOCOMMIT = "<leave autocommit_block: BEGIN>"


def statement_shape(fn: ast.FunctionDef) -> tuple[str, ...]:
    """``fn``'s body as it runs: each ``op.execute`` literal, whitespace-
    collapsed, and each ``with op.get_context().autocommit_block():`` as
    ``ENTER_AUTOCOMMIT``, the statements inside it, then ``LEAVE_AUTOCOMMIT``.

    A docstring and ``pass`` are skipped. ANY other statement fails: an
    ``op.alter_column``, an ``op.execute`` of a non-literal, a helper call. So a
    golden comparison against this shape cannot be passed by a statement that
    [`upgrade_execute_calls`], which reads ``op.execute`` calls only, never sees.
    """
    shape: list[str] = []

    def visit(body: list[ast.stmt]) -> None:
        for stmt in body:
            if isinstance(stmt, ast.Pass):
                continue
            if isinstance(stmt, ast.With):
                assert all(_is_autocommit_block(item) for item in stmt.items), (
                    ast.unparse(stmt)
                )
                shape.append(ENTER_AUTOCOMMIT)
                visit(stmt.body)
                shape.append(LEAVE_AUTOCOMMIT)
                continue
            assert isinstance(stmt, ast.Expr), ast.unparse(stmt)
            call = stmt.value
            if isinstance(call, ast.Constant) and isinstance(call.value, str):
                continue  # a docstring
            assert (
                isinstance(call, ast.Call)
                and ast.unparse(call.func) == "op.execute"
                and len(call.args) == 1
                and not call.keywords
            ), ast.unparse(stmt)
            sql = call.args[0]
            assert isinstance(sql, ast.Constant) and isinstance(sql.value, str), (
                ast.unparse(stmt)
            )
            shape.append(collapsed(sql.value))

    visit(fn.body)
    return tuple(shape)


def offline_framing(sql: str) -> list[str]:
    """The bare ``BEGIN;`` / ``COMMIT;`` lines of an offline ``--sql`` render, in
    order: the batch's own pair, plus a ``COMMIT;`` then ``BEGIN;`` for every
    ``autocommit_block`` the render passes through."""
    return [
        line.strip()
        for line in sql.splitlines()
        if line.strip() in ("BEGIN;", "COMMIT;")
    ]


def assert_in_order(text: str, markers: Iterable[str]) -> None:
    """Every marker occurs in ``text``, each after the end of the one before."""
    at = 0
    for marker in markers:
        found = text.find(marker, at)
        assert found >= 0, f"{marker!r} missing or out of order in:\n{text}"
        at = found + len(marker)
