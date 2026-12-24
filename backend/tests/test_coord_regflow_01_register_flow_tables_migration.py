"""Behaviour test for the ``coord_regflow_01_register_flow_tables`` revision.

Pins the contract coord's hourly register-flow writer relies on (plan
``2026-12-10-coords-deviation-registers-keep-no-history-of-their-flows``
Phase 3a):

1. **Classifier shape** (static, no database) — static literals only, and the
   one standalone index built ``CONCURRENTLY IF NOT EXISTS`` inside an
   ``autocommit_block``.
2. **Shape** — each table's exact columns, constraints, key and comment.
3. **The freeze** — a second fold of the same key with ``ON CONFLICT DO
   NOTHING`` leaves the first row as written, a NULL tenant included.
4. **Constraints** — each CHECK refuses a violating row, by name, and the rows
   the writer and the backfill must be able to store are accepted.
5. **Reversal** — the downgrade drops the tables and a second upgrade works.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. The chain is walked once per
module; each database test writes rows under its own tenant or hour.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    index_exists,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "coord_regflow_01_register_flow_tables"
_REVISION_PATH = backend_root() / "alembic" / "versions" / f"{_REVISION_ID}.py"
# Parsed at runtime: coord re-points down_revision when the head moves.
_PARENT_REVISION_ID = declared_parent_revision_id(
    _REVISION_PATH.read_text(encoding="utf-8"), _REVISION_PATH.name
)

_HOURLY = "register_flow_hourly"
_DAILY = "register_flow_daily"
_HOURS = "register_flow_hours"
_HOUR_INDEX = "idx_register_flow_hourly_hour"
_PLAN = "2026-12-10-coords-deviation-registers-keep-no-history-of-their-flows"

_TS = "timestamp with time zone"

_FLOW_COLUMNS: dict[str, tuple[str, str]] = {
    "id": ("bigint", "NO"),
    "tenant_id": ("uuid", "YES"),
    "register": ("text", "NO"),
    "class": ("text", "NO"),
    "open_end": ("bigint", "YES"),
    "arrivals": ("bigint", "NO"),
    "departures": ("bigint", "NO"),
    "departures_by_exit": ("jsonb", "NO"),
    "residual": ("bigint", "YES"),
    "not_reobserved_24h": ("bigint", "YES"),
    "blind": ("bigint", "YES"),
    "oldest_open_age_seconds": ("bigint", "YES"),
    "written_at": (_TS, "NO"),
}

# The column contract shared with coord: name -> (data_type, nullable).
_COLUMNS: dict[str, dict[str, tuple[str, str]]] = {
    _HOURLY: {**_FLOW_COLUMNS, "hour": (_TS, "NO")},
    _DAILY: {**_FLOW_COLUMNS, "day": ("date", "NO"), "complete": ("boolean", "NO")},
    _HOURS: {
        "register": ("text", "NO"),
        "hour": (_TS, "NO"),
        "status": ("text", "NO"),
        "reason": ("text", "YES"),
        "basis": ("text", "NO"),
        "written_at": (_TS, "NO"),
    },
}


def _flow_constraints(table: str) -> dict[str, str]:
    return {
        f"{table}_pkey": "p",
        f"uq_{table}_key": "u",
        f"ck_{table}_register": "c",
        f"ck_{table}_non_negative": "c",
        f"ck_{table}_exits_object": "c",
        f"ck_{table}_exits_present": "c",
        f"ck_{table}_alerts_only": "c",
    }


# name -> contype. Exact equality, so an added foreign key fails here.
_CONSTRAINTS: dict[str, dict[str, str]] = {
    _HOURLY: {
        **_flow_constraints(_HOURLY),
        f"ck_{_HOURLY}_on_the_hour": "c",
        f"ck_{_HOURLY}_residual_needs_stock": "c",
    },
    _DAILY: _flow_constraints(_DAILY),
    _HOURS: {
        f"{_HOURS}_pkey": "p",
        f"ck_{_HOURS}_register": "c",
        f"ck_{_HOURS}_on_the_hour": "c",
        f"ck_{_HOURS}_status": "c",
        f"ck_{_HOURS}_basis": "c",
        f"ck_{_HOURS}_incomplete_says_why": "c",
    },
}

# The conflict target each writer INSERT names.
_CONFLICT_KEYS = {
    _HOURLY: "(tenant_id, register, class, hour)",
    _DAILY: "(tenant_id, register, class, day)",
    _HOURS: "(register, hour)",
}

_KEY_DEFINITIONS = {
    _HOURLY: f"UNIQUE NULLS NOT DISTINCT {_CONFLICT_KEYS[_HOURLY]}",
    _DAILY: f"UNIQUE NULLS NOT DISTINCT {_CONFLICT_KEYS[_DAILY]}",
    _HOURS: f"PRIMARY KEY {_CONFLICT_KEYS[_HOURS]}",
}

_COMMENT_PHRASES = {
    _HOURLY: "never recomputed",
    _DAILY: "NEVER SWEPT",
    _HOURS: "UNKNOWN, never zero",
}

_needs_postgres = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, point QONTINUI_TEST_PG_DSN at a "
        "throwaway Postgres before running this test."
    ),
)


def _insert(
    engine: Engine, table: str, row: dict[str, object], suffix: str = ""
) -> int:
    """Insert one row and return how many rows were written."""
    values = ", ".join(
        f"CAST(:{c} AS jsonb)" if c == "departures_by_exit" else f":{c}" for c in row
    )
    with engine.begin() as conn:
        return conn.execute(
            text(
                f"INSERT INTO coord.{table} ({', '.join(row)}) "
                f"VALUES ({values}) {suffix}"
            ),
            row,
        ).rowcount


def _flow(table: str, **overrides: object) -> dict[str, object]:
    """A well-formed live alerts row for the hourly or the daily table."""
    row: dict[str, object] = {
        "tenant_id": uuid.uuid4(),
        "register": "alerts",
        "class": "machine_degraded",
        "open_end": 7,
        "arrivals": 4,
        "departures": 3,
        "departures_by_exit": '{"auto_resolved": 2, "untyped": 1}',
        "residual": 0,
        "not_reobserved_24h": 1,
        "blind": 0,
        "oldest_open_age_seconds": 86400,
    }
    if table == _HOURLY:
        row["hour"] = "2026-12-24T06:00:00Z"
    else:
        row["day"] = "2026-12-24"
        row["complete"] = True
    row.update(overrides)
    return row


def _coverage(**overrides: object) -> dict[str, object]:
    """A well-formed live coverage row."""
    row: dict[str, object] = {
        "register": "alerts",
        "hour": "2026-12-24T06:00:00Z",
        "status": "folded",
        "basis": "live",
    }
    row.update(overrides)
    return row


@pytest.fixture(scope="module")
def migrated() -> Iterator[Engine]:
    """A database at this revision, reached from its parent."""
    with ephemeral_database(admin_database_url(), "regflow01_test") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _PARENT_REVISION_ID)
        for table in _COLUMNS:
            assert not table_exists(engine, "coord", table), (
                f"{table} must be created by this revision, not an earlier one"
            )
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


def test_upgrade_is_shaped_for_the_migration_classifier() -> None:
    """Static: the call shapes qontinui-coord's migration_classifier admits."""
    calls = upgrade_execute_calls(_REVISION_PATH)
    assert all(call.sql is not None for call in calls), (
        "an op.execute in upgrade() does not take ONE inline static literal — "
        "coord's classifier holds that as dynamic SQL"
    )
    statements = [(" ".join((c.sql or "").split()), c) for c in calls]
    assert statements[0][0] == "SET LOCAL lock_timeout = '3s'"
    tables = [s for s, _ in statements if s.startswith("CREATE TABLE")]
    assert [s.split(" (")[0] for s in tables] == [
        f"CREATE TABLE IF NOT EXISTS coord.{table}"
        for table in (_HOURLY, _DAILY, _HOURS)
    ]
    # The autocommit block commits, which is what ends the SET LOCAL: it must
    # stay last, or the timeout leaks into the next revision of the run.
    index, call = statements[-1]
    assert index == (
        f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {_HOUR_INDEX} "
        f"ON coord.{_HOURLY} (hour)"
    )
    assert call.in_autocommit_block
    assert [c.in_autocommit_block for _, c in statements].count(True) == 1
    assert all(
        s.startswith(("CREATE ", "COMMENT ON TABLE ")) for s, _ in statements[1:]
    )


@_needs_postgres
@pytest.mark.parametrize("table", sorted(_COLUMNS))
def test_table_has_its_columns_constraints_and_comment(
    migrated: Engine, table: str
) -> None:
    with migrated.connect() as conn:
        columns = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :table
                """
            ),
            {"table": table},
        ).all()
        constraints = conn.execute(
            text(
                """
                SELECT conname, contype::text, pg_get_constraintdef(oid)
                  FROM pg_constraint
                 WHERE conrelid = CAST(:table AS regclass)
                   AND contype <> 'n'
                """
            ),
            {"table": f"coord.{table}"},
        ).all()
        comment = conn.execute(
            text("SELECT obj_description(CAST(:table AS regclass), 'pg_class')"),
            {"table": f"coord.{table}"},
        ).scalar_one()

    assert {name: (dtype, null) for name, dtype, null, _ in columns} == _COLUMNS[table]
    # A default on any other column would store a guess where the writer, by
    # omitting the column, meant UNKNOWN.
    assert {name for name, *_, default in columns if default is not None} == {
        "written_at"
    }
    assert {name: kind for name, kind, _ in constraints} == _CONSTRAINTS[table]
    assert _KEY_DEFINITIONS[table] in [definition for *_, definition in constraints]
    assert _COMMENT_PHRASES[table] in comment and _PLAN in comment


@_needs_postgres
def test_retention_index_has_its_shape_and_is_valid(migrated: Engine) -> None:
    with migrated.connect() as conn:
        definition, valid = conn.execute(
            text(
                """
                SELECT pg_get_indexdef(indexrelid), indisvalid
                  FROM pg_index
                 WHERE indexrelid = CAST(:name AS regclass)
                """
            ),
            {"name": f"coord.{_HOUR_INDEX}"},
        ).one()
    assert definition.endswith("(hour)"), definition
    assert valid is True, "the CONCURRENTLY build left an INVALID index"


@_needs_postgres
@pytest.mark.parametrize("table", [_HOURLY, _DAILY])
@pytest.mark.parametrize("stamped", [True, False], ids=["stamped", "unstamped"])
def test_a_second_fold_leaves_the_first_row_as_written(
    migrated: Engine, table: str, stamped: bool
) -> None:
    """The freeze. An unstamped (NULL-tenant) group must conflict with itself."""
    key: dict[str, object] = {
        "tenant_id": uuid.uuid4() if stamped else None,
        "class": "freeze",
    }
    do_nothing = f"ON CONFLICT {_CONFLICT_KEYS[table]} DO NOTHING"

    assert _insert(migrated, table, _flow(table, **key), do_nothing) == 1
    again = _flow(table, **key, arrivals=99, open_end=99)
    assert _insert(migrated, table, again, do_nothing) == 0

    with migrated.connect() as conn:
        stored = conn.execute(
            text(
                f"SELECT arrivals, open_end FROM coord.{table} "
                "WHERE class = :class "
                "AND tenant_id IS NOT DISTINCT FROM CAST(:tenant_id AS uuid)"
            ),
            key,
        ).all()
    assert [tuple(row) for row in stored] == [(4, 7)]


@_needs_postgres
def test_an_hour_is_covered_once_per_register(migrated: Engine) -> None:
    row = _coverage(hour="2026-12-23T00:00:00Z")
    do_nothing = f"ON CONFLICT {_CONFLICT_KEYS[_HOURS]} DO NOTHING"
    assert _insert(migrated, _HOURS, row, do_nothing) == 1
    assert _insert(migrated, _HOURS, {**row, "basis": "backfill"}, do_nothing) == 0
    assert _insert(migrated, _HOURS, {**row, "register": "gates"}, do_nothing) == 1


_ACCEPTED: dict[str, dict[str, object]] = {
    "live": {},
    "backfilled": {
        "open_end": None,
        "residual": None,
        "not_reobserved_24h": None,
        "blind": None,
        "oldest_open_age_seconds": None,
    },
    "stock-without-flow": {
        "arrivals": 0,
        "departures": 0,
        "departures_by_exit": "{}",
    },
    # A deleted open row.
    "negative-residual": {"residual": -1},
    "other-register": {
        "register": "gates",
        "class": "pr_merged",
        "not_reobserved_24h": None,
        "blind": None,
    },
}


@_needs_postgres
@pytest.mark.parametrize(
    ("table", "row"),
    [
        *(
            pytest.param(table, _flow(table, **overrides), id=f"{table}-{name}")
            for table in (_HOURLY, _DAILY)
            for name, overrides in _ACCEPTED.items()
        ),
        pytest.param(_DAILY, _flow(_DAILY, complete=False), id="incomplete-day"),
        # The last hour was backfilled, an earlier live one lost an open row.
        pytest.param(
            _DAILY,
            _flow(_DAILY, open_end=None, residual=-1, complete=False),
            id="day-residual-without-closing-stock",
        ),
        pytest.param(
            _HOURS,
            _coverage(
                hour="2026-11-03T00:00:00Z",
                status="incomplete",
                reason="source rows deleted",
                basis="backfill",
            ),
            id="incomplete-hour",
        ),
    ],
)
def test_a_row_the_writer_needs_is_accepted(
    migrated: Engine, table: str, row: dict[str, object]
) -> None:
    assert _insert(migrated, table, row) == 1


# (constraint suffix, overrides), for both flow tables.
_REFUSED: list[tuple[str, dict[str, object]]] = [
    ("register", {"register": "other", "not_reobserved_24h": None, "blind": None}),
    ("non_negative", {"arrivals": -1}),
    ("non_negative", {"departures": -1}),
    ("non_negative", {"open_end": -1}),
    ("non_negative", {"not_reobserved_24h": -1}),
    ("non_negative", {"blind": -1}),
    ("non_negative", {"oldest_open_age_seconds": -1}),
    ("exits_object", {"departures_by_exit": "[3]"}),
    # JSON null is not SQL NULL.
    ("exits_object", {"departures_by_exit": "null"}),
    ("exits_present", {"departures": 0}),
    ("exits_present", {"departures_by_exit": "{}"}),
    ("alerts_only", {"register": "gates", "blind": None}),
    ("alerts_only", {"register": "gates", "not_reobserved_24h": None}),
]


@_needs_postgres
@pytest.mark.parametrize(
    ("table", "row", "constraint"),
    [
        *(
            (table, _flow(table, **overrides), f"ck_{table}_{suffix}")
            for table in (_HOURLY, _DAILY)
            for suffix, overrides in _REFUSED
        ),
        (
            _HOURLY,
            _flow(_HOURLY, hour="2026-12-24T06:05:00Z"),
            f"ck_{_HOURLY}_on_the_hour",
        ),
        (
            _HOURLY,
            _flow(_HOURLY, open_end=None),
            f"ck_{_HOURLY}_residual_needs_stock",
        ),
        (
            _HOURS,
            _coverage(hour="2026-12-24T06:00:01Z"),
            f"ck_{_HOURS}_on_the_hour",
        ),
        (_HOURS, _coverage(register="other"), f"ck_{_HOURS}_register"),
        (_HOURS, _coverage(status="gap"), f"ck_{_HOURS}_status"),
        (_HOURS, _coverage(basis="guess"), f"ck_{_HOURS}_basis"),
        (
            _HOURS,
            _coverage(status="incomplete"),
            f"ck_{_HOURS}_incomplete_says_why",
        ),
        (
            _HOURS,
            _coverage(status="incomplete", reason="  "),
            f"ck_{_HOURS}_incomplete_says_why",
        ),
    ],
)
def test_a_violating_row_is_refused_by_its_constraint(
    migrated: Engine, table: str, row: dict[str, object], constraint: str
) -> None:
    with pytest.raises(IntegrityError) as refused:
        _insert(migrated, table, row)
    assert f'"{constraint}"' in str(refused.value.orig)


@_needs_postgres
def test_downgrade_drops_the_tables_and_a_second_upgrade_succeeds() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "regflow01_down") as (engine, url):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert all(table_exists(engine, "coord", t) for t in _COLUMNS)

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not any(table_exists(engine, "coord", t) for t in _COLUMNS)
        assert not index_exists(engine, _HOUR_INDEX)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert all(table_exists(engine, "coord", t) for t in _COLUMNS)
        assert index_exists(engine, _HOUR_INDEX)
