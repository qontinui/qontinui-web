"""Behaviour test for the ``coord_acctwin_01`` revision.

Phase 1 of plan
``2026-12-24-the-twin-cannot-say-when-an-account-window-will-refuse-work``.
coord's cycle fold, usage ingest and launch booking are built against these
objects, so this module pins the columns, the key, the vocabularies and the
refusals.

Each refusal case names ONE constraint and proves it is the only one in the
way: the insert fails under that constraint, and the same insert succeeds once
that constraint alone is dropped (inside a transaction that is rolled back).
``test_every_constraint_has_a_refusal_case`` compares the cases with the
catalog, so a constraint added without a case fails here.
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
    index_definition,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "coord_acctwin_01"
_PATH = (
    backend_root() / "alembic" / "versions" / f"{_REVISION_ID}_account_window_cycles.py"
)
#: Read from the revision itself, because a land re-points it.
_PARENT_REVISION_ID = declared_parent_revision_id(
    _PATH.read_text(encoding="utf-8"), _PATH.name
)

_CYCLES = "account_window_cycles"
_SAMPLES = "account_usage_samples"
_LEDGER = "launch_ledger"
_CK = f"ck_{_CYCLES}_"
_CENSUS_CHECK = "ck_account_usage_samples_census_sessions_nonneg"
_ADMITTED_CHECK = "ck_launch_ledger_admitted_under_object"

_DIGEST = "0123456789abcdef" * 4
_TENANT = "11111111-2222-4333-8444-555555555555"
_TIMESTAMPTZ = "timestamp with time zone"
_DOUBLE = "double precision"
_UNOBSERVED = "status_not_observed_for_this_window"

# (name, data type, NOT NULL, default) in declaration order.
_CYCLE_COLUMNS: tuple[tuple[str, str, bool, str | None], ...] = (
    ("tenant_id", "uuid", True, None),
    ("account_key", "text", True, None),
    ("account_key_kind", "text", True, None),
    ("window_kind", "text", True, None),
    ("model_name", "text", True, None),
    ("cycle_start", _TIMESTAMPTZ, False, None),
    ("start_seen", "boolean", True, None),
    ("cycle_end", _TIMESTAMPTZ, True, None),
    ("declared_reset_at", _TIMESTAMPTZ, False, None),
    ("closed_by", "text", True, None),
    ("ended_early", "boolean", False, None),
    ("last_sample_at", _TIMESTAMPTZ, True, None),
    ("last_value_pct", _DOUBLE, False, None),
    ("last_status", "text", False, None),
    ("last_sample_age_secs", "bigint", True, None),
    ("first_after_at", _TIMESTAMPTZ, True, None),
    ("first_after_value_pct", _DOUBLE, False, None),
    ("expired_fraction", _DOUBLE, False, None),
    ("refusal_basis", "text", True, None),
    ("first_refused_at", _TIMESTAMPTZ, False, None),
    ("refused_samples", "integer", False, None),
    ("refused_seconds", "bigint", False, None),
    ("dark_seconds", "bigint", False, None),
    ("refused_below_limit_samples", "integer", False, None),
    ("refused_by_another_window_samples", "integer", False, None),
    ("sample_count", "integer", True, None),
    ("largest_gap_secs", "bigint", False, None),
    ("reporting_devices", "integer", True, None),
    ("unread_zero_samples", "integer", True, None),
    ("stale_samples", "integer", True, None),
    ("session_seconds", "bigint", False, None),
    ("session_seconds_coverage", _DOUBLE, False, None),
    ("fold_version", "integer", True, None),
    ("folded_at", _TIMESTAMPTZ, True, "now()"),
)

_KEY_COLUMNS = ("tenant_id", "account_key", "window_kind", "model_name", "cycle_end")

_VOCABULARIES: dict[str, set[str]] = {
    "account_key_kind": {"hash", "device_key"},
    "window_kind": {"weekly", "weekly_model", "five_hour"},
    "closed_by": {"declared_reset_moved", "figure_fell", "both"},
}

# What each window kind adds to the smallest accepted row. A weekly row was
# observed, so it states its refused counts; the other two cannot.
_WINDOWS: dict[str, dict[str, Any]] = {
    "weekly": {
        "refusal_basis": "weekly_status",
        "refused_samples": 0,
        "refused_seconds": 0,
        "refused_below_limit_samples": 0,
        "refused_by_another_window_samples": 0,
    },
    "weekly_model": {"model_name": "opus", "refusal_basis": _UNOBSERVED},
    "five_hour": {"refusal_basis": _UNOBSERVED},
}

_REFUSED_AT = "2026-12-20T00:00:00Z"
# A weekly cycle in which one sample was refused.
_ONE_REFUSED = {"refused_samples": 1, "first_refused_at": _REFUSED_AT}

# (constraint without its prefix, window kind, columns). Each row is refused by
# that constraint and by no other.
_REFUSALS: list[tuple[str, str, dict[str, Any]]] = [
    *(
        ("account_key", "weekly", {"account_key": bad})
        for bad in (
            "C:/claude/.claude-someone",
            _DIGEST.upper(),
            _DIGEST[:-1],
            _DIGEST + "0",
        )
    ),
    ("account_key_kind", "weekly", {"account_key_kind": "label"}),
    ("window_kind", "seven_day", {"refusal_basis": _UNOBSERVED}),
    ("model_name", "weekly_model", {"model_name": ""}),
    ("model_name", "weekly_model", {"model_name": " "}),
    ("model_name", "weekly", {"model_name": "opus"}),
    ("model_name", "five_hour", {"model_name": "opus"}),
    ("cycle_end_derived", "weekly", {"cycle_end": "2026-12-26T07:02:00Z"}),
    # Truncated: a reset declared a second early is still the one at 07:00.
    (
        "cycle_end_derived",
        "five_hour",
        {
            "declared_reset_at": "2026-12-26T06:59:59Z",
            "cycle_end": "2026-12-26T06:50:00Z",
        },
    ),
    # Reset days early, but filed under the declared reset the next cycle has.
    (
        "cycle_end_derived",
        "weekly",
        {
            "first_after_at": "2026-12-23T10:01:00Z",
            "declared_reset_at": "2026-12-26T07:00:00Z",
        },
    ),
    ("seen_start_is_dated", "weekly", {"start_seen": True}),
    ("closed_by", "weekly", {"closed_by": "guess"}),
    *(
        (column, "weekly", {"expired_fraction": 0.0, "last_value_pct": 1.0, column: v})
        for column in ("last_value_pct", "first_after_value_pct")
        for v in (-1.0, float("inf"), float("nan"))
    ),
    *(
        ("expired_fraction", "weekly", {"last_value_pct": 50.0, "expired_fraction": v})
        for v in (-0.1, 1.1, float("nan"))
    ),
    ("expired_needs_last_value", "weekly", {"last_value_pct": 50.0}),
    ("expired_needs_last_value", "weekly", {"expired_fraction": 0.5}),
    ("refusal_basis", "five_hour", {**_WINDOWS["weekly"]}),
    ("refusal_basis", "weekly_model", {"refusal_basis": "guess"}),
    *(
        ("refused_unobserved", kind, columns)
        for kind in ("five_hour", "weekly_model")
        for columns in (
            {"refused_samples": 0},
            {"first_refused_at": _REFUSED_AT},
            {"refused_seconds": 0},
            {"dark_seconds": 0},
            {"refused_below_limit_samples": 0},
            {"refused_by_another_window_samples": 0},
        )
    ),
    *(
        ("refused_observed", "weekly", {column: None})
        for column in (
            "refused_samples",
            "refused_seconds",
            "refused_below_limit_samples",
            "refused_by_another_window_samples",
        )
    ),
    ("first_refused_at", "weekly", {"refused_samples": 1}),
    ("first_refused_at", "weekly", {"first_refused_at": _REFUSED_AT}),
    ("nothing_refused", "weekly", {"refused_seconds": 600}),
    ("nothing_refused", "weekly", {"dark_seconds": 0}),
    (
        "below_limit_is_refused",
        "weekly",
        {**_ONE_REFUSED, "refused_below_limit_samples": 2},
    ),
    (
        "non_negative",
        "weekly",
        {**_ONE_REFUSED, "refused_samples": -1, "refused_below_limit_samples": -1},
    ),
    *(
        ("non_negative", "weekly", {**_ONE_REFUSED, column: -1})
        for column in ("refused_seconds", "dark_seconds", "refused_below_limit_samples")
    ),
    *(
        ("non_negative", "weekly", {column: -1})
        for column in (
            "refused_by_another_window_samples",
            "sample_count",
            "largest_gap_secs",
            "reporting_devices",
            "unread_zero_samples",
            "stale_samples",
        )
    ),
    (
        "non_negative",
        "weekly",
        {"session_seconds": -1, "session_seconds_coverage": 1.0},
    ),
    *(
        (
            "session_seconds_coverage",
            "weekly",
            {"session_seconds": 1, "session_seconds_coverage": v},
        )
        for v in (-0.1, 1.1, float("nan"))
    ),
    ("session_seconds_paired", "weekly", {"session_seconds": 1}),
    ("session_seconds_paired", "weekly", {"session_seconds_coverage": 0.0}),
    ("fold_version", "weekly", {"fold_version": 0}),
]


def _insert(conn: Connection, table: str, row: dict[str, Any]) -> None:
    # Names come from this module's own literals, never from input.
    columns = ", ".join(row)
    values = ", ".join(f":{c}" for c in row)
    conn.execute(text(f"INSERT INTO coord.{table} ({columns}) VALUES ({values})"), row)


def _cycle(window_kind: str, **columns: Any) -> dict[str, Any]:
    """The smallest accepted row: a cycle whose last sample carried no figure."""
    return {
        "tenant_id": _TENANT,
        "account_key": _DIGEST,
        "account_key_kind": "hash",
        "window_kind": window_kind,
        "model_name": "",
        "start_seen": False,
        "cycle_end": "2026-12-26T07:00:00Z",
        "first_after_at": "2026-12-26T07:02:00Z",
        "closed_by": "both",
        "last_sample_at": "2026-12-26T06:55:00Z",
        "last_sample_age_secs": 300,
        "sample_count": 1,
        "reporting_devices": 1,
        "unread_zero_samples": 0,
        "stale_samples": 0,
        "fold_version": 1,
        **_WINDOWS.get(window_kind, {}),
        **columns,
    }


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
    with ephemeral_database(admin_url, "coordacctwin01") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


@pytest.fixture
def conn(db: Engine) -> Iterator[Connection]:
    with db.connect() as connection:
        transaction = connection.begin()
        yield connection
        transaction.rollback()


def test_the_cycle_columns_are_the_contract(conn: Connection) -> None:
    assert _columns(conn, _CYCLES) == list(_CYCLE_COLUMNS)


def test_the_key_and_the_prune_index(db: Engine) -> None:
    primary = constraint_state(db, _CYCLES, f"{_CYCLES}_pkey")
    assert primary is not None
    assert primary.kind == "p"
    assert primary.columns == _KEY_COLUMNS
    definition = index_definition(db, f"ix_{_CYCLES}_cycle_end")
    assert definition.endswith("USING btree (cycle_end)")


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


def test_every_constraint_has_a_refusal_case(conn: Connection) -> None:
    names = conn.execute(
        text(
            "SELECT conname FROM pg_constraint"
            " WHERE conrelid = to_regclass('coord.' || :t) AND contype <> 'n'"
        ),
        {"t": _CYCLES},
    ).scalars()
    assert set(names) == {
        f"{_CYCLES}_pkey",
        *(f"{_CK}{name}" for name, _, _ in _REFUSALS),
    }


@pytest.mark.parametrize(("name", "window_kind", "columns"), _REFUSALS)
def test_a_cycle_is_refused_by_that_constraint_alone(
    conn: Connection, name: str, window_kind: str, columns: dict[str, Any]
) -> None:
    _assert_only_refusal(conn, _CYCLES, f"{_CK}{name}", _cycle(window_kind, **columns))


def test_the_vocabularies_are_exactly_the_contract(db: Engine) -> None:
    for column, tokens in _VOCABULARIES.items():
        state = constraint_state(db, _CYCLES, _CK + column)
        assert state is not None
        assert set(re.findall(r"'([^']*)'::text", state.definition)) == tokens


def test_every_token_is_accepted(conn: Connection) -> None:
    for n, closed_by in enumerate(sorted(_VOCABULARIES["closed_by"])):
        for kind in _VOCABULARIES["account_key_kind"]:
            _insert(
                conn,
                _CYCLES,
                _cycle(
                    "weekly",
                    account_key=uuid.uuid4().hex * 2,
                    account_key_kind=kind,
                    closed_by=closed_by,
                    cycle_end=f"2026-12-26T0{n}:10:00Z",
                    first_after_at=f"2026-12-26T0{n}:10:00Z",
                ),
            )


@pytest.mark.parametrize("window_kind", list(_WINDOWS))
def test_what_a_row_does_not_say_stays_null(conn: Connection, window_kind: str) -> None:
    row = _cycle(window_kind)
    _insert(conn, _CYCLES, row)
    stored = conn.execute(text(f"SELECT * FROM coord.{_CYCLES}")).mappings().one()
    assert {c for c, v in stored.items() if v is not None} == {*row, "folded_at"}


def test_full_rows_at_the_edges(conn: Connection) -> None:
    full = {
        "cycle_start": "2026-12-19T07:00:00Z",
        "start_seen": True,
        "declared_reset_at": "2026-12-26T06:59:59Z",
        "ended_early": False,
        "first_after_at": "2026-12-26T07:05:00Z",
        "first_after_value_pct": 0.0,
        "last_status": "rejected",
        "largest_gap_secs": 0,
        "session_seconds": 0,
        "session_seconds_coverage": 1.0,
        # cycle_end is rounded, so the last sample can be later than it.
        "last_sample_age_secs": -299,
    }
    refused = {
        "first_refused_at": _REFUSED_AT,
        "refused_samples": 3,
        "refused_seconds": 1800,
        "dark_seconds": 1800,
        "refused_below_limit_samples": 1,
    }
    # A meter past its limit expires nothing; an unused one expires everything.
    _insert(
        conn,
        _CYCLES,
        _cycle("weekly", **full, **refused, last_value_pct=104.0, expired_fraction=0.0),
    )
    _insert(
        conn,
        _CYCLES,
        _cycle("five_hour", **full, last_value_pct=0.0, expired_fraction=1.0),
    )


def test_one_cycle_is_one_row(conn: Connection) -> None:
    first = _cycle("weekly_model")
    _insert(conn, _CYCLES, first)
    # Each key column on its own makes another cycle.
    for other in (
        {"tenant_id": str(uuid.uuid4())},
        {"account_key": _DIGEST[::-1]},
        {"model_name": "sonnet"},
        {
            "cycle_end": "2026-12-26T07:10:00Z",
            "first_after_at": "2026-12-26T07:05:00Z",
        },
    ):
        _insert(conn, _CYCLES, {**first, **other})
    _insert(conn, _CYCLES, _cycle("weekly"))
    _insert(conn, _CYCLES, _cycle("five_hour"))
    # The kind of the key is not part of it: a re-fold inserts nothing.
    again = {**first, "account_key_kind": "device_key", "fold_version": 2}
    names = ", ".join(again)
    values = ", ".join(f":{c}" for c in again)
    result = conn.execute(
        text(
            f"INSERT INTO coord.{_CYCLES} ({names}) VALUES ({values})"
            f" ON CONFLICT ({', '.join(_KEY_COLUMNS)}) DO NOTHING"
        ),
        again,
    )
    assert result.rowcount == 0
    _assert_only_refusal(conn, _CYCLES, f"{_CYCLES}_pkey", again)


def test_an_early_reset_does_not_take_the_key_of_the_next_cycle(
    conn: Connection,
) -> None:
    declared = "2026-12-26T07:00:00Z"
    early = _cycle(
        "weekly",
        declared_reset_at=declared,
        first_after_at="2026-12-23T10:01:00Z",
        cycle_end="2026-12-23T10:00:00Z",
        closed_by="figure_fell",
        ended_early=True,
    )
    _insert(conn, _CYCLES, early)
    _insert(conn, _CYCLES, _cycle("weekly", declared_reset_at=declared))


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
    with ephemeral_database(admin_url, "coordacctwin01d") as (engine, url):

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
        assert not table_exists(engine, "coord", _CYCLES)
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
            _insert(conn, _CYCLES, _cycle("weekly"))

        # Alembic skips an applied revision, so stamp back to run the SQL again.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        with engine.connect() as conn:
            kept = conn.execute(
                text(f"SELECT count(*) FROM coord.{_CYCLES} WHERE tenant_id = :t"),
                {"t": _TENANT},
            )
            assert kept.scalar_one() == 1

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "coord", _CYCLES)
        assert shape() == before
        for table, check in ((_SAMPLES, _CENSUS_CHECK), (_LEDGER, _ADMITTED_CHECK)):
            assert constraint_state(engine, table, check) is None
        assert stored() == (1, 1)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert table_exists(engine, "coord", _CYCLES)
