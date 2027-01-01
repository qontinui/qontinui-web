"""Behaviour test for the ``servlag_01_coord_serving_lag_samples`` revision.

Phase 8 of plan
``2026-12-09-propagation-lag-and-fleet-convergence-are-served-reads-with-coverage``.
The revision creates ``coord.serving_lag_samples`` and
``coord.propagation_self_tests``. Their shape is the contract coord's Phase 9
sampler and self-test are built against, so this module pins it.

Without a database: the chain wiring, and that every statement is one static
SQL literal with the only DROPs in ``downgrade()``.

Against a real Postgres (skipped when none is reachable, and a skip proves
nothing; set ``QONTINUI_TEST_PG_DSN`` to an admin URL of a test Postgres): the
declared shape, the CHECKs, the grants, the comments naming the population, and
the up, down, up round trip.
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
    constraint_state,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    load_revision_module,
    run_alembic,
    table_exists,
    upgrade_execute_calls,
)

_REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(_REPO_ROOT / "scripts" / "ci"))

import check_coord_column_drops as guard  # noqa: E402

_REVISION_ID = "servlag_01_coord_serving_lag_samples"
_PARENT_REVISION_ID = "coord_ci_runs_head_sha_idx_02"
_REVISION_FILENAME = f"{_REVISION_ID}.py"

_SAMPLES = "serving_lag_samples"
_SELF_TESTS = "propagation_self_tests"
_TABLES = (_SAMPLES, _SELF_TESTS)
_POPULATION = "all commits in serving..main (git rev-list --count)"
_TIMESTAMPTZ = "timestamp with time zone"

# (name, information_schema data_type, nullable, default substring or None),
# in declaration order.
_COLUMNS: dict[str, tuple[tuple[str, str, bool, str | None], ...]] = {
    _SAMPLES: (
        ("id", "bigint", False, "nextval("),
        ("observed_at", _TIMESTAMPTZ, False, "now()"),
        ("service", "text", False, None),
        ("outcome", "text", False, None),
        ("unavailable_reason", "text", True, None),
        ("serving_sha", "text", True, None),
        ("main_sha", "text", True, None),
        ("lag_commits", "integer", True, None),
        ("lag_age_secs", "bigint", True, None),
        ("serving_age_secs", "bigint", True, None),
        ("build_id", "text", True, None),
    ),
    _SELF_TESTS: (
        ("id", "bigint", False, "nextval("),
        ("check_name", "text", False, None),
        ("window_start", _TIMESTAMPTZ, False, None),
        ("window_end", _TIMESTAMPTZ, False, None),
        ("verdict", "text", False, None),
        ("lhs", "double precision", True, None),
        ("rhs", "double precision", True, None),
        ("ratio", "double precision", True, None),
        ("preconditions", "jsonb", False, None),
        ("computed_at", _TIMESTAMPTZ, False, "now()"),
    ),
}

_INSERT_SAMPLE = (
    "INSERT INTO coord.serving_lag_samples (service, outcome) "
    "VALUES ('coord', :value) RETURNING id, lag_commits, observed_at = now() AS fresh"
)
_INSERT_SELF_TEST = (
    "INSERT INTO coord.propagation_self_tests "
    "(check_name, window_start, window_end, verdict, preconditions) "
    "VALUES ('little', now() - interval '14 days', now(), :value, '{}'::jsonb) "
    "RETURNING id, ratio, computed_at = now() AS fresh"
)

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


def _statements(function: str) -> list[str]:
    calls = upgrade_execute_calls(_revision_path(), function=function)
    statements = []
    for call in calls:
        assert call.sql is not None, "every op.execute takes ONE static literal"
        assert call.in_autocommit_block is False
        statements.append(collapsed(call.sql))
    return statements


# ---------------------------------------------------------------------------
# no database
# ---------------------------------------------------------------------------


def test_revision_ids_are_wired_and_the_parent_is_a_real_revision() -> None:
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")
    source = _revision_source()
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID, (
        "a re-point moves down_revision, the docstring's `Revises:` line AND "
        "_PARENT_REVISION_ID in this test together"
    )
    assert module.branch_labels is None
    assert module.depends_on is None
    assert (
        declared_parent_revision_id(source, _REVISION_FILENAME) == _PARENT_REVISION_ID
    ), "the head gate's own parser must read the same parent"
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)

    declares_parent = re.compile(
        rf'^revision(?:: str)?\s*=\s*["\']{re.escape(_PARENT_REVISION_ID)}["\']', re.M
    )
    parents = [
        f.name
        for f in _revision_path().parent.glob("*.py")
        if declares_parent.search(f.read_text(encoding="utf-8"))
    ]
    assert len(parents) == 1, parents


def test_every_statement_is_static_sql_and_drops_live_in_downgrade() -> None:
    upgrade = _statements("upgrade")
    for table in _TABLES:
        assert any(
            s.startswith(f"CREATE TABLE IF NOT EXISTS coord.{table} (") for s in upgrade
        ), table
    for sql in upgrade:
        assert "DROP" not in sql.upper(), sql
        assert "%" not in sql, sql
    assert _statements("downgrade") == [
        "DROP TABLE IF EXISTS coord.propagation_self_tests",
        "DROP TABLE IF EXISTS coord.serving_lag_samples",
    ]

    scan = guard.scan_source(_revision_source(), _revision_path())
    assert not scan.drops, [(d.table, d.column) for d in scan.drops]
    assert not scan.unresolved, scan.unresolved
    assert not scan.violations, scan.violations

    attrs = {
        n.attr
        for n in ast.walk(ast.parse(_revision_source()))
        if isinstance(n, ast.Attribute)
    }
    assert "get_bind" not in attrs, (
        "no bind: coord's migration classifier cannot inspect SQL run through one"
    )


# ---------------------------------------------------------------------------
# real Postgres
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def servlag_db() -> Iterator[Engine]:
    """One ephemeral DB upgraded through this revision."""
    with ephemeral_database(admin_url_or_skip(), "coord_servlag01") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine


def _columns(engine: Engine, table: str) -> list[Any]:
    with engine.connect() as conn:
        return list(
            conn.execute(
                text(
                    """
                    SELECT column_name, data_type, is_nullable, column_default
                      FROM information_schema.columns
                     WHERE table_schema = 'coord' AND table_name = :t
                     ORDER BY ordinal_position
                    """
                ),
                {"t": table},
            ).all()
        )


@_needs_pg
@pytest.mark.parametrize("table", _TABLES)
def test_the_table_has_the_declared_shape(servlag_db: Engine, table: str) -> None:
    rows = _columns(servlag_db, table)
    expected = _COLUMNS[table]
    assert [r.column_name for r in rows] == [c[0] for c in expected]
    for row, (name, data_type, nullable, default) in zip(rows, expected, strict=True):
        assert row.data_type == data_type, (name, row)
        assert (row.is_nullable == "YES") is nullable, (name, row)
        if default is None:
            assert row.column_default is None, (name, row)
        else:
            assert default in (row.column_default or ""), (name, row)
    with servlag_db.connect() as conn:
        primary_key = conn.execute(
            text(
                "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                "WHERE conrelid = to_regclass(:t) AND contype = 'p'"
            ),
            {"t": f"coord.{table}"},
        ).scalar_one()
    assert primary_key == "PRIMARY KEY (id)"


@_needs_pg
def test_the_window_reads_have_their_indexes(servlag_db: Engine) -> None:
    assert index_definition(servlag_db, "ix_serving_lag_samples_service_observed") == (
        "CREATE INDEX ix_serving_lag_samples_service_observed ON "
        "coord.serving_lag_samples USING btree (service, observed_at DESC)"
    )
    assert index_definition(servlag_db, "ix_propagation_self_tests_check_window") == (
        "CREATE INDEX ix_propagation_self_tests_check_window ON "
        "coord.propagation_self_tests USING btree (check_name, window_end DESC)"
    )


@_needs_pg
@pytest.mark.parametrize(
    ("insert", "value"),
    [
        (_INSERT_SAMPLE, "measured"),
        (_INSERT_SAMPLE, "unavailable"),
        (_INSERT_SELF_TEST, "holds"),
        (_INSERT_SELF_TEST, "violated"),
        (_INSERT_SELF_TEST, "partial"),
    ],
)
def test_every_declared_value_inserts_and_unset_numbers_read_null(
    servlag_db: Engine, insert: str, value: str
) -> None:
    with servlag_db.begin() as conn:
        row = conn.execute(text(insert), {"value": value}).one()
    assert row[0] >= 1
    assert row[1] is None, "an absent number is UNKNOWN, never zero"
    assert row.fresh is True


@_needs_pg
@pytest.mark.parametrize(
    ("table", "constraint", "values"),
    [
        (
            _SAMPLES,
            "serving_lag_samples_outcome_check",
            {"measured", "unavailable"},
        ),
        (
            _SELF_TESTS,
            "propagation_self_tests_verdict_check",
            {"holds", "violated", "partial"},
        ),
    ],
)
def test_the_check_admits_exactly_the_declared_values(
    servlag_db: Engine, table: str, constraint: str, values: set[str]
) -> None:
    state = constraint_state(servlag_db, table, constraint)
    assert state is not None
    assert set(re.findall(r"'([^']*)'", state.definition)) == values


@_needs_pg
@pytest.mark.parametrize(
    ("insert", "constraint"),
    [
        (_INSERT_SAMPLE, "serving_lag_samples_outcome_check"),
        (_INSERT_SELF_TEST, "propagation_self_tests_verdict_check"),
    ],
)
def test_a_value_outside_the_set_is_refused(
    servlag_db: Engine, insert: str, constraint: str
) -> None:
    with pytest.raises(IntegrityError, match=constraint):
        with servlag_db.begin() as conn:
            conn.execute(text(insert), {"value": "unknown"})


@_needs_pg
@pytest.mark.parametrize("role", ["coord_tenant", "coord_tenant_preflight"])
@pytest.mark.parametrize("table", _TABLES)
def test_the_tenant_roles_can_use_the_new_tables(
    servlag_db: Engine, table: str, role: str
) -> None:
    """``coordrls_01``'s default privileges must reach the table and its
    sequence, or the first coord write under that role is a ``42501``."""
    with servlag_db.connect() as conn:
        for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
            assert conn.execute(
                text("SELECT has_table_privilege(:r, :t, :p)"),
                {"r": role, "t": f"coord.{table}", "p": privilege},
            ).scalar_one(), privilege
        assert conn.execute(
            text(
                "SELECT has_sequence_privilege("
                ":r, pg_get_serial_sequence(:t, 'id'), 'USAGE')"
            ),
            {"r": role, "t": f"coord.{table}"},
        ).scalar_one()


@_needs_pg
def test_the_comments_name_the_population(servlag_db: Engine) -> None:
    with servlag_db.connect() as conn:
        for table in _TABLES:
            comment = conn.execute(
                text("SELECT obj_description(to_regclass(:t), 'pg_class')"),
                {"t": f"coord.{table}"},
            ).scalar_one()
            assert comment and _POPULATION in comment, (table, comment)
    lag_comment = column_comment(servlag_db, _SAMPLES, "lag_commits")
    assert lag_comment and "never zero lag" in lag_comment


@_needs_pg
def test_up_down_up_round_trip() -> None:
    root = backend_root()
    with ephemeral_database(admin_url_or_skip(), "coord_servlag01d") as (engine, url):
        for action, target, present in (
            ("upgrade", _PARENT_REVISION_ID, False),
            ("upgrade", _REVISION_ID, True),
            ("downgrade", _PARENT_REVISION_ID, False),
            ("upgrade", _REVISION_ID, True),
        ):
            run_alembic(root, url, action, target)
            for table in _TABLES:
                assert table_exists(engine, "coord", table) is present, (
                    action,
                    target,
                    table,
                )
        assert table_exists(engine, "coord", "ci_runs"), "siblings stay"
