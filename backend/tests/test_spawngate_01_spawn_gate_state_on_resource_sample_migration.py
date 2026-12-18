"""Schema test for the ``spawngate_01`` revision.

Phase 3 of plan
``2026-12-03-coord-admission-reads-runner-load-and-the-tenant-in-flight-cap-stops-starving-repair-lanes``
adds five nullable columns to ``coord.device_resource_samples`` — the runner's
spawn-gate state (with a NOT VALID CHECK on its vocabulary), its since/cause,
the deferred-autonomous count and the live dispatch census.

Source-level guards never skip. The live walk uses ``_alembic_harness`` and
skips without a reachable Postgres (``QONTINUI_TEST_PG=host:port``, or a full
``QONTINUI_TEST_PG_DSN`` — the form ``ephemeral-db.sh`` prints); a skip proves
nothing.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path
from types import ModuleType

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    alter_statement,
    backend_root,
    can_connect,
    column_comment,
    column_info,
    drop_statements,
    ephemeral_database,
    forbidden_add_clauses,
    load_revision_module,
    recorded_sql,
    run_alembic,
)

_REVISION_ID = "spawngate_01"
# MUST equal the revision's own down_revision (first test enforces it). If the
# alembic head moves before landing, re-point BOTH together.
_PARENT_REVISION_ID = "coord_pr_holds_03_idle_parked"
_REVISION_FILENAME = "spawngate_01_spawn_gate_state_on_resource_sample.py"
_CONSTRAINT = "ck_device_resource_samples_spawn_gate_state"

_TABLE = "device_resource_samples"

# (column, DDL type, information_schema.data_type) — the interface coord reads.
_EXPECTED: tuple[tuple[str, str, str], ...] = (
    ("spawn_gate_state", "TEXT", "text"),
    ("spawn_gate_since", "TIMESTAMPTZ", "timestamp with time zone"),
    ("spawn_gate_cause", "TEXT", "text"),
    ("deferred_autonomous_count", "INTEGER", "integer"),
    ("live_dispatched_sessions", "JSONB", "jsonb"),
)

_COLUMN_NAMES = {name for name, _, _ in _EXPECTED}

_STATES = ("clear", "drained", "unknown", "role_closed", "not_enrolled")


def _path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _module() -> ModuleType:
    return load_revision_module(_path(), f"_rev_{_REVISION_ID}")


def _statements(monkeypatch: pytest.MonkeyPatch, step: str) -> list[str]:
    return recorded_sql(_module(), step, monkeypatch)


def test_pinned_parent_matches_down_revision() -> None:
    module = _module()
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID


def test_column_list_is_the_interface() -> None:
    module = _module()
    assert tuple(module._SPAWN_GATE_COLUMNS) == tuple(
        (name, ddl) for name, ddl, _ in _EXPECTED
    )
    assert tuple(module._SPAWN_GATE_STATES) == _STATES


def test_upgrade_adds_nullable_columns_and_a_not_valid_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    statements = _statements(monkeypatch, "upgrade")
    up = "\n".join(statements)
    for name, ddl, _ in _EXPECTED:
        assert f"ADD COLUMN IF NOT EXISTS {name} {ddl} NULL" in up
        assert f"COMMENT ON COLUMN coord.device_resource_samples.{name} IS" in up
    add = alter_statement(statements, "coord", _TABLE, "ADD")
    assert not forbidden_add_clauses(add, ("DEFAULT", "NOT NULL"))
    # Exactly the interface columns: an extra ADD that downgrade() never drops
    # would pass the live up/down/up walk (IF NOT EXISTS hides it).
    assert set(re.findall(r"ADD COLUMN IF NOT EXISTS (\w+)", add)) == _COLUMN_NAMES

    checks = [sql for sql in statements if f"ADD CONSTRAINT {_CONSTRAINT}" in sql]
    assert len(checks) == 1
    check = checks[0]
    # A BARE add, so coord's migration classifier (which rejects any DO $$
    # block fail-closed) admits it; NOT VALID as its final tokens.
    assert check.lstrip().startswith("ALTER TABLE coord.device_resource_samples")
    assert "$$" not in check
    assert check.rstrip().endswith(") NOT VALID")
    for state in _STATES:
        assert f"'{state}'" in check
    assert not drop_statements(statements), drop_statements(statements)


def test_downgrade_drops_the_check_and_every_column(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    statements = _statements(monkeypatch, "downgrade")
    down = "\n".join(statements)
    assert f"DROP CONSTRAINT IF EXISTS {_CONSTRAINT}" in down
    assert set(re.findall(r"DROP COLUMN IF EXISTS (\w+)", down)) == _COLUMN_NAMES


def test_every_op_execute_takes_a_static_string_literal() -> None:
    tree = ast.parse(_path().read_text(encoding="utf-8"))
    calls = [
        n
        for n in ast.walk(tree)
        if isinstance(n, ast.Call)
        and isinstance(n.func, ast.Attribute)
        and n.func.attr == "execute"
        and isinstance(n.func.value, ast.Name)
        and n.func.value.id == "op"
    ]
    assert calls
    for call in calls:
        assert len(call.args) == 1 and not call.keywords
        assert isinstance(call.args[0], ast.Constant)
        assert isinstance(call.args[0].value, str)


def _admin_url_or_skip() -> str:
    url = admin_database_url()
    if not can_connect(url):
        pytest.skip(
            f"no reachable Postgres at {url}; set QONTINUI_TEST_PG or QONTINUI_TEST_PG_DSN"
        )
    return url


def _constraint_rows(engine: Engine) -> list[tuple[str, bool]]:
    """``(contype, convalidated)`` for the spawn-gate CHECK, from the catalogue."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT contype::text, convalidated FROM pg_constraint "
                "WHERE conname = :name"
            ),
            {"name": _CONSTRAINT},
        ).all()
    return [(r[0], r[1]) for r in rows]


_INSERT = (
    "INSERT INTO coord.device_resource_samples "
    "(device_id, lane, sampled_at, source, spawn_gate_state) "
    "VALUES (gen_random_uuid(), 'host', now(), 'test', :state)"
)


def test_live_walk_checks_types_check_and_up_down_up() -> None:
    admin_url = _admin_url_or_skip()
    with ephemeral_database(admin_url, "spawngate01") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        for name, _, pg_type in _EXPECTED:
            info = column_info(engine, _TABLE, name)
            assert info is not None, f"{_TABLE}.{name} missing"
            assert info[0] == pg_type
            assert info[1] == "YES" and info[2] is None
            assert column_comment(engine, _TABLE, name)

        for state in (*_STATES, None):
            with engine.begin() as conn:
                conn.execute(text(_INSERT), {"state": state})
        with pytest.raises(IntegrityError, match=_CONSTRAINT):
            with engine.begin() as conn:
                conn.execute(text(_INSERT), {"state": "paused"})

        assert _constraint_rows(engine) == [("c", False)]

        # The documented caveat: after a stamp back to the parent, re-running
        # the revision fails on the existing constraint (the bare add is
        # deliberately unguarded so the classifier admits it), and the failed
        # run rolls back whole, leaving the CHECK as it was.
        run_alembic(backend_root(), db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(
            backend_root(), db_url, "upgrade", _REVISION_ID, expect_success=False
        )
        assert _constraint_rows(engine) == [("c", False)]
        run_alembic(backend_root(), db_url, "stamp", _REVISION_ID)

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        for name, _, _ in _EXPECTED:
            assert column_info(engine, _TABLE, name) is None
        assert _constraint_rows(engine) == []
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        for name, _, _ in _EXPECTED:
            assert column_info(engine, _TABLE, name) is not None
