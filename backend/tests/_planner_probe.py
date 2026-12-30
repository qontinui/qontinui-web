"""Planner probes for tests that ask PostgreSQL which plan a statement gets.

A migration test that adds an index proves the planner uses it: it explains the
read, prices the alternatives out, or prepares the statement and forces a custom
or a generic plan. This module is the one copy of that machinery. A test imports
it and keeps only its own SQL and its own assertions::

    from tests._planner_probe import explain, prepared, top_buffers

    plan = explain(engine, _READ, {"repo": _REPO}, no_alternative=_INDEX_NAME)
    assert _INDEX_NAME in plan

Every probe leaves the database and the connection as it found them. An
``Engine`` gets a connection and a transaction of its own, which is rolled back.
A ``Connection`` gets a savepoint, so the caller's transaction and its
uncommitted rows are still there afterwards. Settings are ``SET LOCAL``, a
dropped index comes back with the rollback, and a prepared statement, which a
rollback does not remove, is deallocated on every path.

``test_planner_probe_convention.py`` fails a test file that spells ``EXPLAIN``,
``PREPARE`` or a planner setting itself.
"""

from __future__ import annotations

import contextlib
import re
import uuid
from collections.abc import Iterable, Iterator, Mapping
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine, Row
from sqlalchemy.exc import DBAPIError
from sqlalchemy.sql import ClauseElement

Bind = Engine | Connection

#: How long a probe waits for a lock. ``no_alternative`` drops indexes, which
#: needs ACCESS EXCLUSIVE: a lock the test itself still holds on another
#: connection must fail the probe, not hang it.
LOCK_TIMEOUT = "10s"

PLAN_CACHE_MODES = ("force_custom_plan", "force_generic_plan")

_SETTING_NAME = re.compile(r"[a-z_]+")
_TIMEOUT = re.compile(r"\d+(?:ms|s)")

# The DBAPI then receives no parameter collection and leaves a ``%`` alone.
_NO_PARAMETERS: dict[str, Any] = {"no_parameters": True}


def explain(
    bind: Bind,
    sql: str | ClauseElement,
    params: Mapping[str, Any] | None = None,
    *,
    options: str = "",
    disable: Iterable[str] = (),
    no_alternative: str | None = None,
    schema: str = "coord",
    statement_timeout: str | None = None,
) -> str:
    """The plan of ``sql``, its lines joined.

    ``options`` is what goes between EXPLAIN's parentheses, such as
    ``"ANALYZE, BUFFERS"``. ``sql`` takes ``:name`` binds from ``params``, or is
    a SQLAlchemy statement that carries its own.

    ``disable`` names planner methods to price out: ``("seqscan",)`` runs
    ``SET LOCAL enable_seqscan = off``. On a small table a sequential scan is
    cheapest whatever the indexes, so without it the plan says nothing about
    whether an index can serve the read. An index that cannot is still not used.

    ``no_alternative`` names an index in ``schema``. Every other droppable index
    on its table goes, and sequential scans are priced out. If a partial index's
    predicate can be proved from the statement's clauses the plan names the
    index; if it cannot, no cost can make it.

    ``statement_timeout`` (``"5s"``, ``"200ms"``) bounds the EXPLAIN. Running out
    is SQLSTATE 57014, and like every driver error it reaches the caller as it is.
    """
    prefix = f"EXPLAIN {_options(options)}"
    if isinstance(sql, ClauseElement) and params is not None:
        raise ValueError("a SQLAlchemy statement carries its own parameters")
    with _scope(
        bind, disable, no_alternative, schema, statement_timeout=statement_timeout
    ) as conn:
        if isinstance(sql, ClauseElement):
            compiled = sql.compile(dialect=conn.dialect)
            result = conn.exec_driver_sql(f"{prefix}{compiled}", compiled.params)
        else:
            result = conn.execute(text(f"{prefix}{sql}"), params or {})
        return plan_text(result.all())


def query(
    bind: Bind,
    sql: str,
    params: Mapping[str, Any] | None = None,
    *,
    disable: Iterable[str] = (),
    no_alternative: str | None = None,
    schema: str = "coord",
) -> list[Row[Any]]:
    """The rows of ``sql`` itself, under the settings [`explain`] takes."""
    with _scope(bind, disable, no_alternative, schema) as conn:
        return list(conn.execute(text(sql), params or {}).all())


def prepared(
    bind: Bind,
    *,
    sql: str,
    plan_cache_mode: str,
    types: str | None = None,
    args: str | None = None,
    explain_options: str | None = None,
    disable: Iterable[str] = (),
    no_alternative: str | None = None,
    schema: str = "coord",
) -> list[tuple[Any, ...]]:
    """``sql`` as a prepared statement under ``plan_cache_mode``: rows or plan.

    ``force_custom_plan`` plans it with its bound values, ``force_generic_plan``
    without them, as a cached statement can switch to.

    ``explain_options`` is ``None`` to execute the statement and return its rows,
    ``""`` for a plain EXPLAIN, or EXPLAIN's options; [`plan_text`] joins the
    lines. ``sql`` uses ``$1``, ``types`` declares them (``"text, uuid"``) and
    ``args`` gives the values as SQL literals. Both stay ``None`` for a statement
    without parameters.
    """
    if plan_cache_mode not in PLAN_CACHE_MODES:
        raise ValueError(
            f"plan_cache_mode must be one of {PLAN_CACHE_MODES}, got "
            f"{plan_cache_mode!r}: any other mode leaves the choice to PostgreSQL"
        )
    name = f"probe_{uuid.uuid4().hex}"
    signature = "" if types is None else f"({types})"
    arguments = "" if args is None else f"({args})"
    prefix = "" if explain_options is None else f"EXPLAIN {_options(explain_options)}"
    with _scope(bind, disable, no_alternative, schema, deallocate=name) as conn:
        conn.execute(text(f"SET LOCAL plan_cache_mode = {plan_cache_mode}"))
        _driver_sql(conn, f"PREPARE {name}{signature} AS {sql}")
        result = _driver_sql(conn, f"{prefix}EXECUTE {name}{arguments}")
        return [tuple(row) for row in result.all()]


def plan_text(rows: Iterable[Any]) -> str:
    """The first column of EXPLAIN's rows, one line each."""
    return "\n".join(str(row[0]) for row in rows)


def top_buffers(plan: str) -> int:
    """The buffers the whole statement touched: the plan's first Buffers line."""
    first = re.search(r"Buffers: shared(?: hit=(\d+))?(?: read=(\d+))?", plan)
    assert first is not None, plan
    return int(first.group(1) or 0) + int(first.group(2) or 0)


def _options(options: str) -> str:
    if re.search(r"\bformat\b", options, re.IGNORECASE):
        raise ValueError(f"a probe reads EXPLAIN's text format only: {options!r}")
    return f"({options}) " if options else ""


def _driver_sql(conn: Connection, sql: str) -> Any:
    return conn.exec_driver_sql(sql, execution_options=_NO_PARAMETERS)


@contextlib.contextmanager
def _scope(
    bind: Bind,
    disable: Iterable[str],
    no_alternative: str | None,
    schema: str,
    *,
    statement_timeout: str | None = None,
    deallocate: str | None = None,
) -> Iterator[Connection]:
    """A connection with the planner settings applied, all undone on exit."""
    methods = tuple(disable)
    for method in methods:
        if not _SETTING_NAME.fullmatch(method):
            raise ValueError(f"not the name of a planner method: {method!r}")
    if statement_timeout is not None and not _TIMEOUT.fullmatch(statement_timeout):
        raise ValueError(f"not a timeout such as '5s': {statement_timeout!r}")
    with _connection(bind) as conn:
        outer = conn.begin() if isinstance(bind, Engine) else conn.begin_nested()
        try:
            conn.execute(text(f"SET LOCAL lock_timeout = '{LOCK_TIMEOUT}'"))
            if no_alternative is not None:
                _drop_alternatives(conn, no_alternative, schema)
            for method in methods:
                conn.execute(text(f"SET LOCAL enable_{method} = off"))
            if statement_timeout is not None:
                conn.execute(
                    text(f"SET LOCAL statement_timeout = '{statement_timeout}'")
                )
            yield conn
        finally:
            outer.rollback()
            if deallocate is not None:
                _deallocate(conn, deallocate)


@contextlib.contextmanager
def _connection(bind: Bind) -> Iterator[Connection]:
    if isinstance(bind, Engine):
        with bind.connect() as conn:
            _refuse_autocommit(conn)
            yield conn
    else:
        _refuse_autocommit(bind)
        yield bind


def _refuse_autocommit(conn: Connection) -> None:
    """``SET LOCAL`` does nothing outside a transaction, so the probe would
    measure the default plan and a dropped index would stay dropped."""
    if getattr(conn.connection.dbapi_connection, "autocommit", False):
        raise ValueError("a planner probe needs a transaction: this is AUTOCOMMIT")


def _deallocate(conn: Connection, name: str) -> None:
    """Drop a prepared statement, which is session state a rollback keeps.

    Suppressed when it fails, so it cannot replace the probe's own error, and in
    a savepoint, so its failure cannot abort the caller's transaction.
    """
    with contextlib.suppress(DBAPIError):
        with conn.begin_nested():
            _driver_sql(conn, f"DEALLOCATE {name}")


def _drop_alternatives(conn: Connection, index: str, schema: str) -> None:
    """Leave ``schema.index`` as the only droppable index on its table.

    An index that backs a constraint cannot be dropped on its own and stays. A
    target PostgreSQL would never plan is refused: every assertion that a read
    must NOT use it would pass without testing anything.
    """
    target = conn.execute(
        text(
            """
            SELECT i.indexrelid, i.indrelid, i.indisvalid
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              LEFT JOIN pg_index i ON i.indexrelid = c.oid
             WHERE n.nspname = :schema AND c.relname = :index
            """
        ),
        {"schema": schema, "index": index},
    ).one_or_none()
    if target is None or target.indexrelid is None:
        raise ValueError(f"no_alternative names no index: {schema}.{index}")
    if not target.indisvalid:
        raise ValueError(f"no_alternative names an INVALID index: {schema}.{index}")
    others = conn.execute(
        text(
            """
            SELECT format('%I.%I', n.nspname, c.relname)
              FROM pg_index i
              JOIN pg_class c ON c.oid = i.indexrelid
              JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE i.indrelid = :table AND i.indexrelid <> :index
               AND NOT EXISTS (
                   SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid)
             ORDER BY 1
            """
        ),
        {"table": target.indrelid, "index": target.indexrelid},
    ).scalars()
    for other in others.all():
        conn.exec_driver_sql(f"DROP INDEX {other}")
    conn.execute(text("SET LOCAL enable_seqscan = off"))
