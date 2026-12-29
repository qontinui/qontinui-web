"""Behaviour test for the ``propagation_lag_ledger_01_create`` revision.

Phase 2 of plan
``2026-12-09-propagation-the-price-of-lag-sets-coord-deploy-spacing-and-lag-alerts``.
The revision creates ``coord.propagation_lag_ledger``. Its shape is the contract
coord's Phase 6 ledger worker and Phase 7 price read are built against, so this
module pins it.

Without a database (always runs):

1. **Chain wiring** against the pinned parent, which names one real revision.
2. **Every statement is one static literal, and the only DROP is in
   ``downgrade()``.**

Against a real Postgres (skipped when none is reachable, and a skip proves
nothing; set ``QONTINUI_TEST_PG_DSN``):

3. **The declared shape**: columns in order with type, nullability and default;
   the primary key; the exact set of CHECKs, so a vocabulary CHECK would fail.
4. **UNKNOWN is storable, a negative is not**: a row with every nullable column
   NULL inserts and reads back NULL, each count, hour and price column refuses
   a negative through its own CHECK, and a double also refuses NaN and Infinity.
5. **The tenant roles can use the table** through default privileges alone.
6. **Every comment is present**, and each nullable column's says NULL is
   UNKNOWN, never zero.
7. **Downgrade then re-upgrade** restores the same shape.
"""

from __future__ import annotations

import ast
import re
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    admin_url_or_skip,
    backend_root,
    can_connect,
    collapsed,
    column_comment,
    declared_parent_revision_id,
    ephemeral_database,
    load_revision_module,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_REPO_ROOT / "scripts" / "ci"))

import check_coord_column_drops as guard  # noqa: E402

_REVISION_ID = "propagation_lag_ledger_01_create"
_PARENT_REVISION_ID = "claims_audit_nonhb_01_partial_idx"
_REVISION_FILENAME = "propagation_lag_ledger_01_create.py"

_TABLE = "propagation_lag_ledger"
_QUALIFIED = f"coord.{_TABLE}"
_DOUBLE = "double precision"

# (name, information_schema data_type, nullable, exact default or None), in
# declaration order.
_COLUMNS: tuple[tuple[str, str, bool, str | None], ...] = (
    ("week_start", "date", False, None),
    ("surface_class", "text", False, None),
    ("surface", "text", False, None),
    ("gates_registered", "integer", False, None),
    ("gates_cleared", "integer", False, None),
    ("wait_hours_anchored", _DOUBLE, False, None),
    ("wait_hours_misanchored", _DOUBLE, False, None),
    ("wait_hours_dark", _DOUBLE, False, None),
    ("wait_hours_unknown", _DOUBLE, False, None),
    ("commits_landed", "integer", True, None),
    ("surface_count", _DOUBLE, True, None),
    ("price_bound", _DOUBLE, True, None),
    ("debt_hours", _DOUBLE, True, None),
    ("price_avg", _DOUBLE, True, None),
    ("skew_incidents", "bigint", True, None),
    ("rework_incidents", "bigint", True, None),
    ("detail", "jsonb", False, "'{}'::jsonb"),
    ("computed_at", "timestamp with time zone", False, "now()"),
)

_NULLABLE = tuple(name for name, _, nullable, _ in _COLUMNS if nullable)

# Every count, hour and price column refuses a negative through its own CHECK.
_COUNTS = (
    "gates_registered",
    "gates_cleared",
    "commits_landed",
    "skew_incidents",
    "rework_incidents",
)
# A double precision column also refuses NaN and Infinity.
_DOUBLES = tuple(name for name, data_type, _, _ in _COLUMNS if data_type == _DOUBLE)
_RANGE_CHECKS = {
    **{c: f"{_TABLE}_{c}_nonneg" for c in _COUNTS},
    **{c: f"{_TABLE}_{c}_finite_nonneg" for c in _DOUBLES},
}
_MONDAY_CHECK = f"{_TABLE}_week_start_monday"

# Columns that carry a comment besides the nullable ones, with a substring of it.
_OTHER_COMMENTS = {
    "week_start": "Monday",
    "surface_class": "no CHECK",
    "surface": "no CHECK",
    "gates_registered": "measured zero",
    "gates_cleared": "measured zero",
    "wait_hours_anchored": "only bucket that is priced",
    "wait_hours_misanchored": "never priced",
    "wait_hours_dark": "never priced",
    "wait_hours_unknown": "never priced",
    "detail": "reason for each NULL",
    "computed_at": "upsert must set it",
}

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a postgres "
        "service; locally, set QONTINUI_TEST_PG_DSN."
    ),
)


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# 1-2. no database
# ---------------------------------------------------------------------------


def test_revision_ids_are_wired_and_the_parent_is_a_real_revision() -> None:
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")
    source = _revision_source()
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "a re-point moves down_revision, the docstring's `Revises:` line AND "
        "_PARENT_REVISION_ID in this test together"
    )
    assert (
        declared_parent_revision_id(source, _REVISION_FILENAME) == _PARENT_REVISION_ID
    ), "the head gate's own parser must read the same parent"
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)
    assert module.branch_labels is None
    assert module.depends_on is None

    pattern = re.compile(
        rf'^revision(?:: str)?\s*=\s*["\']{re.escape(_PARENT_REVISION_ID)}["\']', re.M
    )
    parents = [
        f.name
        for f in _revision_path().parent.glob("*.py")
        if pattern.search(f.read_text(encoding="utf-8"))
    ]
    assert len(parents) == 1, parents


def test_every_statement_is_static_sql_and_the_drop_lives_in_downgrade() -> None:
    calls = upgrade_execute_calls(_revision_path())
    statements: list[str] = []
    for call in calls:
        assert call.sql is not None, "every op.execute takes ONE static string literal"
        assert call.in_autocommit_block is False
        statements.append(collapsed(call.sql))

    assert statements[0].startswith(f"CREATE TABLE IF NOT EXISTS {_QUALIFIED} (")
    for sql in statements[1:]:
        assert sql.startswith(
            (f"COMMENT ON TABLE {_QUALIFIED} IS", f"COMMENT ON COLUMN {_QUALIFIED}.")
        ), sql
    for sql in statements:
        assert "DROP" not in sql.upper(), sql
        assert "%" not in sql, sql
        assert not re.search(r"(?<!:):[A-Za-z_]\w*", sql), ("bind-looking :word", sql)

    downgrade = upgrade_execute_calls(_revision_path(), function="downgrade")
    assert [collapsed(c.sql or "") for c in downgrade] == [
        f"DROP TABLE IF EXISTS {_QUALIFIED}"
    ]

    scan = guard.scan_source(_revision_source(), _revision_path())
    assert not scan.drops, scan.drops
    assert not scan.unresolved, scan.unresolved
    assert not scan.violations, scan.violations

    attrs = {
        n.attr
        for n in ast.walk(ast.parse(_revision_source()))
        if isinstance(n, ast.Attribute)
    }
    assert attrs == {"execute"}, "op.execute is the only door to the database"


# ---------------------------------------------------------------------------
# 3-7. real Postgres
# ---------------------------------------------------------------------------


def _shape(engine: Engine) -> list[tuple[str, str, bool, str | None]]:
    with engine.connect() as conn:
        return [
            (r.column_name, r.data_type, r.is_nullable == "YES", r.column_default)
            for r in conn.execute(
                text(
                    """
                    SELECT column_name, data_type, is_nullable, column_default
                      FROM information_schema.columns
                     WHERE table_schema = 'coord' AND table_name = :t
                     ORDER BY ordinal_position
                    """
                ),
                {"t": _TABLE},
            )
        ]


def _constraints(engine: Engine) -> dict[str, str]:
    """Every PRIMARY KEY, UNIQUE, FOREIGN KEY and CHECK constraint, by name.

    NOT NULL is excluded: PostgreSQL 18 records it here too, and ``_shape``
    already reads it.
    """
    with engine.connect() as conn:
        return {
            r.conname: r.def_
            for r in conn.execute(
                text(
                    "SELECT conname, pg_get_constraintdef(oid) AS def_ "
                    "FROM pg_constraint "
                    "WHERE conrelid = to_regclass(:t) AND contype <> 'n'"
                ),
                {"t": _QUALIFIED},
            )
        }


def _insert(engine: Engine, surface: str, **overrides: Any) -> Any:
    """Insert one row naming only the required columns plus ``overrides``."""
    values: dict[str, Any] = {
        "week_start": "2026-12-21",
        "surface_class": "service_deploy",
        "surface": surface,
        "gates_registered": 0,
        "gates_cleared": 0,
        "wait_hours_anchored": 0.0,
        "wait_hours_misanchored": 0.0,
        "wait_hours_dark": 0.0,
        "wait_hours_unknown": 0.0,
        **overrides,
    }
    columns = ", ".join(values)
    binds = ", ".join(f":{name}" for name in values)
    with engine.begin() as conn:
        return conn.execute(
            text(
                f"INSERT INTO {_QUALIFIED} ({columns}) VALUES ({binds}) "
                "RETURNING *, computed_at = now() AS computed_now"
            ),
            values,
        ).one()


@pytest.fixture(scope="module")
def _ledger() -> Iterator[tuple[Engine, str]]:
    """One ephemeral DB upgraded through this revision, and its URL."""
    with ephemeral_database(admin_url_or_skip(), "coord_plag01") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine, url


@pytest.fixture(scope="module")
def ledger_db(_ledger: tuple[Engine, str]) -> Engine:
    return _ledger[0]


@pytest.fixture(scope="module")
def ledger_url(_ledger: tuple[Engine, str]) -> str:
    return _ledger[1]


@_needs_pg
def test_the_table_has_the_declared_shape(ledger_db: Engine) -> None:
    assert _shape(ledger_db) == list(_COLUMNS)
    constraints = _constraints(ledger_db)
    assert constraints.pop(f"{_TABLE}_pkey") == (
        "PRIMARY KEY (week_start, surface_class, surface)"
    )
    # Exact, so a CHECK on the class or surface vocabulary would fail here.
    assert set(constraints) == {*_RANGE_CHECKS.values(), _MONDAY_CHECK}
    for column, name in _RANGE_CHECKS.items():
        definition = constraints[name]
        assert definition.startswith("CHECK (") and f"{column} >= " in definition


@_needs_pg
def test_a_row_with_every_nullable_column_null_inserts(ledger_db: Engine) -> None:
    row = _insert(ledger_db, "all_null")._mapping
    assert {name: row[name] for name in _NULLABLE} == dict.fromkeys(_NULLABLE)
    assert row["detail"] == {}
    assert row["computed_now"] is True


@_needs_pg
def test_one_row_per_week_class_and_surface(ledger_db: Engine) -> None:
    _insert(ledger_db, "keyed")
    _insert(ledger_db, "keyed", week_start="2026-12-14")
    _insert(ledger_db, "keyed", surface_class="runner_host")
    with pytest.raises(IntegrityError) as excinfo:
        _insert(ledger_db, "keyed")
    assert excinfo.value.orig.diag.constraint_name == f"{_TABLE}_pkey"  # type: ignore[union-attr]


@_needs_pg
@pytest.mark.parametrize("week_start", ["2026-12-22", "infinity", "-infinity"])
def test_a_week_that_does_not_start_on_monday_is_refused(
    ledger_db: Engine, week_start: str
) -> None:
    """An infinite date has no weekday: the bare ISODOW test reads NULL for it,
    and a CHECK admits NULL."""
    with pytest.raises(IntegrityError) as excinfo:
        _insert(ledger_db, "not_monday", week_start=week_start)
    assert excinfo.value.orig.diag.constraint_name == _MONDAY_CHECK  # type: ignore[union-attr]


@_needs_pg
@pytest.mark.parametrize(
    ("column", "value"),
    [(c, -1) for c in _RANGE_CHECKS]
    + [(c, float(v)) for c in _DOUBLES for v in ("nan", "inf")],
)
def test_a_value_out_of_range_is_refused(
    ledger_db: Engine, column: str, value: float
) -> None:
    _insert(ledger_db, f"zero_{column}_{value}", **{column: 0})
    with pytest.raises(IntegrityError) as excinfo:
        _insert(ledger_db, f"bad_{column}_{value}", **{column: value})
    assert excinfo.value.orig.diag.constraint_name == _RANGE_CHECKS[column]  # type: ignore[union-attr]


@_needs_pg
@pytest.mark.parametrize("role", ("coord_tenant", "coord_tenant_preflight"))
def test_the_tenant_roles_can_use_the_table(ledger_db: Engine, role: str) -> None:
    """``coordrls_01``'s default privileges must reach the new table, or the
    first tenant-scoped coord read is a ``42501``."""
    with ledger_db.connect() as conn:
        for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
            granted = conn.execute(
                text("SELECT has_table_privilege(:r, :t, :p)"),
                {"r": role, "t": _QUALIFIED, "p": privilege},
            ).scalar_one()
            assert granted is True, privilege


@_needs_pg
def test_every_comment_is_present(ledger_db: Engine) -> None:
    with ledger_db.connect() as conn:
        table_comment = conn.execute(
            text("SELECT obj_description(to_regclass(:t), 'pg_class')"),
            {"t": _QUALIFIED},
        ).scalar_one()
    for needle in (
        "fleet aggregates",
        "no tenant column",
        "no host or device identifier",
        "no retention sweep",
    ):
        assert needle in table_comment, needle
    for column in _NULLABLE:
        comment = column_comment(ledger_db, _TABLE, column)
        assert comment and "NULL is UNKNOWN, never zero" in comment, column
    for column, needle in _OTHER_COMMENTS.items():
        comment = column_comment(ledger_db, _TABLE, column)
        assert comment and needle in comment, column


@_needs_pg
def test_downgrade_removes_the_table_and_a_re_upgrade_restores_it(
    ledger_db: Engine, ledger_url: str
) -> None:
    """Leaves the shared database upgraded, so test order does not matter."""
    root = backend_root()
    before = (_shape(ledger_db), _constraints(ledger_db))
    assert before[0] == list(_COLUMNS)
    try:
        run_alembic(root, ledger_url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(ledger_db, "coord", _TABLE)
        assert table_exists(ledger_db, "coord", "dossier_head_history"), "siblings stay"
    finally:
        run_alembic(root, ledger_url, "upgrade", _REVISION_ID)
    assert (_shape(ledger_db), _constraints(ledger_db)) == before
