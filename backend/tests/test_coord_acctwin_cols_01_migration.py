"""Behaviour test for the ``coord_acctwin_cols_01`` revision.

Phase 1 of plan
``2026-12-24-the-twin-cannot-say-when-an-account-window-will-refuse-work``.
coord's usage ingest and launch booking are built against these two columns, so
this module pins their types, their CHECKs and that nothing is backfilled.
"""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Connection, Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    backfill_statements,
    collapsed_upper,
    column_comment,
    constraint_state,
    declared_parent_revision_id,
    drop_statements,
    ephemeral_database,
    run_alembic,
    upgrade_execute_calls,
)

_REVISION_ID = "coord_acctwin_cols_01"
_PATH = (
    backend_root()
    / "alembic"
    / "versions"
    / f"{_REVISION_ID}_census_sessions_admitted_under.py"
)
#: Read from the revision itself, because a land re-points it.
_PARENT_REVISION_ID = declared_parent_revision_id(
    _PATH.read_text(encoding="utf-8"), _PATH.name
)

_SAMPLES = "account_usage_samples"
_LEDGER = "launch_ledger"
_CENSUS_CHECK = "ck_account_usage_samples_census_sessions_nonneg"
_ADMITTED_CHECK = "ck_launch_ledger_admitted_under_object"
_TENANT = "11111111-2222-4333-8444-555555555555"


def _insert(conn: Connection, table: str, row: dict[str, Any]) -> None:
    # Names come from this module's own literals, never from input.
    columns = ", ".join(row)
    values = ", ".join(f":{c}" for c in row)
    conn.execute(text(f"INSERT INTO coord.{table} ({columns}) VALUES ({values})"), row)


def _sample(**columns: Any) -> dict[str, Any]:
    return {
        "tenant_id": _TENANT,
        "device_id": str(uuid.uuid4()),
        "account_label": ".claude-a",
        **columns,
    }


def _booking(**columns: Any) -> dict[str, Any]:
    return {
        "tenant_id": _TENANT,
        "account_label": ".claude-a",
        "launcher": "vet-imp-sweep",
        "label": "run-1",
        "launched_at": "2026-12-26T00:00:00Z",
        **columns,
    }


def _assert_only_refusal(
    conn: Connection, table: str, constraint: str, row: dict[str, Any]
) -> None:
    """``row`` is refused by ``constraint``, and by nothing once it is gone."""
    savepoint = conn.begin_nested()
    with pytest.raises(IntegrityError) as excinfo:
        _insert(conn, table, row)
    savepoint.rollback()
    assert excinfo.value.orig.diag.constraint_name == constraint  # type: ignore[union-attr]
    conn.execute(text(f"ALTER TABLE coord.{table} DROP CONSTRAINT {constraint}"))
    _insert(conn, table, row)


def _columns(conn: Connection, table: str) -> list[tuple[str, str, bool, str | None]]:
    rows = conn.execute(
        text(
            """
            SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
                   pg_get_expr(d.adbin, d.adrelid)
              FROM pg_attribute a
              LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attrelid = to_regclass('coord.' || :t)
               AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum
            """
        ),
        {"t": table},
    ).all()
    return [(r[0], r[1], r[2], r[3]) for r in rows]


# --- no database -----------------------------------------------------------


def test_the_upgrade_is_additive_static_sql() -> None:
    source = _PATH.read_text(encoding="utf-8")
    assert re.search(rf"^Revises: {_PARENT_REVISION_ID}$", source, re.M)

    calls = upgrade_execute_calls(_PATH)
    assert all(call.sql is not None for call in calls), "one static literal each"
    assert not any(call.in_autocommit_block for call in calls)
    sql = [str(call.sql) for call in calls]
    # The bound on the lock wait comes before every statement that takes a lock.
    assert collapsed_upper(sql[0]) == "SET LOCAL LOCK_TIMEOUT = '3S'"
    assert backfill_statements(sql) == []
    assert drop_statements(sql) == []
    assert [s for s in map(collapsed_upper, sql) if s.startswith("ALTER")] == [
        "ALTER TABLE COORD.ACCOUNT_USAGE_SAMPLES "
        "ADD COLUMN IF NOT EXISTS CENSUS_SESSIONS SMALLINT "
        "CONSTRAINT CK_ACCOUNT_USAGE_SAMPLES_CENSUS_SESSIONS_NONNEG "
        "CHECK (CENSUS_SESSIONS >= 0)",
        "ALTER TABLE COORD.LAUNCH_LEDGER "
        "ADD COLUMN IF NOT EXISTS ADMITTED_UNDER JSONB "
        "CONSTRAINT CK_LAUNCH_LEDGER_ADMITTED_UNDER_OBJECT "
        "CHECK (JSONB_TYPEOF(ADMITTED_UNDER) = 'OBJECT')",
    ]


# --- real Postgres ---------------------------------------------------------


@pytest.fixture(scope="module")
def db() -> Iterator[Engine]:
    """One database at the revision. Tests roll back whatever they write."""
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "coordacctwincols01") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


@pytest.fixture
def conn(db: Engine) -> Iterator[Connection]:
    with db.connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


def test_the_two_added_columns(db: Engine, conn: Connection) -> None:
    for table, column, data_type, check in (
        (_SAMPLES, "census_sessions", "smallint", _CENSUS_CHECK),
        (_LEDGER, "admitted_under", "jsonb", _ADMITTED_CHECK),
    ):
        assert (column, data_type, False, None) in _columns(conn, table)
        state = constraint_state(db, table, check)
        assert state is not None
        assert state.validated is True
        comment = column_comment(db, table, column)
        assert comment is not None
        assert "NULL = " in comment


def test_census_sessions(conn: Connection) -> None:
    for count in (None, 0, 7):
        _insert(conn, _SAMPLES, _sample(census_sessions=count))
    _assert_only_refusal(conn, _SAMPLES, _CENSUS_CHECK, _sample(census_sessions=-1))


@pytest.mark.parametrize("refused", [[], "launch", 1, None])
def test_admitted_under_holds_an_object_only(conn: Connection, refused: Any) -> None:
    _insert(conn, _LEDGER, _booking())
    _insert(conn, _LEDGER, _booking(admitted_under=json.dumps({"verdict": "LAUNCH"})))
    # json.dumps(None) is the JSON null, which is not SQL NULL.
    row = _booking(admitted_under=json.dumps(refused))
    _assert_only_refusal(conn, _LEDGER, _ADMITTED_CHECK, row)


def test_existing_rows_survive_the_upgrade_a_rerun_and_the_downgrade() -> None:
    root = backend_root()
    admin_url = admin_url_or_skip(fail_in_ci=True)
    with ephemeral_database(admin_url, "coordacctwincols01d") as (engine, url):

        def shape() -> dict[str, list[tuple[str, str, bool, str | None]]]:
            with engine.connect() as conn:
                return {t: _columns(conn, t) for t in (_SAMPLES, _LEDGER)}

        def stored() -> tuple[object, ...]:
            with engine.connect() as conn:
                return tuple(
                    conn.execute(text(f"SELECT count(*) FROM coord.{t}")).scalar_one()
                    for t in (_SAMPLES, _LEDGER)
                )

        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        before = shape()
        with engine.begin() as conn:
            _insert(conn, _SAMPLES, _sample())
            _insert(conn, _LEDGER, _booking())

        run_alembic(root, url, "upgrade", _REVISION_ID)
        with engine.begin() as conn:
            # Nothing is backfilled: the older rows say nothing.
            for table, column in (
                (_SAMPLES, "census_sessions"),
                (_LEDGER, "admitted_under"),
            ):
                value = conn.execute(text(f"SELECT {column} FROM coord.{table}"))
                assert value.scalar_one() is None

        after = shape()
        # Alembic skips an applied revision, so stamp back to run the SQL again.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert shape() == after
        assert stored() == (1, 1)

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert shape() == before
        for table, check in ((_SAMPLES, _CENSUS_CHECK), (_LEDGER, _ADMITTED_CHECK)):
            assert constraint_state(engine, table, check) is None
        assert stored() == (1, 1)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert shape() == after
