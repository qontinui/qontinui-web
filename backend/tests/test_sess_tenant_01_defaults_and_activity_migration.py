"""Tests for alembic ``sess_tenant_01_defaults_and_activity``.

Plan ``2026-11-29-a-session-acts-in-the-tenant-each-operation-belongs-to``
Phase 1. Two layers:

* structural (no database): chain wiring, idempotent DDL, an upgrade that drops
  nothing, and a downgrade that removes exactly the two new tables;
* a real-database roundtrip (skips when no Postgres is reachable; CI provisions
  one): upgrade -> downgrade to the parent -> upgrade, asserting the column
  shapes, both primary keys, both ``ON DELETE CASCADE`` FKs to
  ``coord.agent_sessions(id)`` and the ``(tenant_id, last_at DESC)`` index.
"""

from __future__ import annotations

import re

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    index_exists,
    run_alembic,
    table_exists,
)

_REVISION_ID = "sess_tenant_01_defaults_and_activity"
_PARENT_REVISION_ID = "pressure_stops_01_resource_pressure_stop_events"
_REVISION_FILENAME = "sess_tenant_01_defaults_and_activity.py"

_SCHEMA = "coord"
_DEFAULTS = "session_tenant_defaults"
_ACTIVITY = "session_tenant_activity"
_INDEX = "idx_session_tenant_activity_tenant_last"
_TIMESTAMPTZ = "timestamp with time zone"

# (name, information_schema data_type, nullable, default substring or None),
# in declaration order.
_DEFAULTS_COLUMNS: tuple[tuple[str, str, bool, str | None], ...] = (
    ("agent_session_id", "uuid", False, None),
    ("device_id", "uuid", False, None),
    ("tenant_id", "uuid", False, None),
    ("set_at", _TIMESTAMPTZ, False, "now()"),
)
_ACTIVITY_COLUMNS: tuple[tuple[str, str, bool, str | None], ...] = (
    ("agent_session_id", "uuid", False, None),
    ("device_id", "uuid", False, None),
    ("tenant_id", "uuid", False, None),
    ("first_at", _TIMESTAMPTZ, False, "now()"),
    ("last_at", _TIMESTAMPTZ, False, "now()"),
    ("read_calls", "bigint", False, "0"),
    ("write_calls", "bigint", False, "0"),
    ("last_tool", "text", True, None),
)
_PRIMARY_KEYS = {
    _DEFAULTS: ["agent_session_id", "device_id"],
    _ACTIVITY: ["agent_session_id", "tenant_id"],
}


def _src() -> str:
    return (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    )


def _section(src: str, name: str) -> str:
    m = re.search(rf"def {name}\(\).*?(?=\ndef |\Z)", src, re.S)
    assert m, name
    return m.group(0)


# --------------------------------------------------------------------------
# Structural (no database)
# --------------------------------------------------------------------------
def test_chain_wiring() -> None:
    src = _src()
    assert f'revision: str = "{_REVISION_ID}"' in src
    assert declared_parent_revision_id(src, _REVISION_FILENAME) == _PARENT_REVISION_ID
    assert f"Revises: {_PARENT_REVISION_ID}" in src


def test_upgrade_idempotent_and_drops_nothing() -> None:
    up = _section(_src(), "upgrade")
    assert "DROP" not in up.upper()
    creates = re.findall(r"CREATE (?:UNIQUE )?(?:TABLE|INDEX|SCHEMA)[^\n]*", up)
    assert len(creates) == 4, creates
    for stmt in creates:
        assert "IF NOT EXISTS" in stmt, stmt


def test_both_tables_cascade_from_agent_sessions() -> None:
    up = _section(_src(), "upgrade")
    assert up.count("REFERENCES coord.agent_sessions(id) ON DELETE CASCADE") == 2


def test_downgrade_removes_only_the_two_tables() -> None:
    down = _section(_src(), "downgrade")
    assert down.count("DROP") == 2
    assert f"DROP TABLE IF EXISTS {_SCHEMA}.{_ACTIVITY}" in down
    assert f"DROP TABLE IF EXISTS {_SCHEMA}.{_DEFAULTS}" in down


# --------------------------------------------------------------------------
# Real database roundtrip
# --------------------------------------------------------------------------
def _columns(engine: Engine, table: str) -> list[tuple[str, str, bool, str | None]]:
    sql = text(
        """
        SELECT column_name, data_type, is_nullable = 'YES', column_default
          FROM information_schema.columns
         WHERE table_schema = :schema AND table_name = :table
         ORDER BY ordinal_position
        """
    )
    with engine.connect() as conn:
        return [
            (r[0], r[1], bool(r[2]), r[3])
            for r in conn.execute(sql, {"schema": _SCHEMA, "table": table})
        ]


def _primary_key(engine: Engine, table: str) -> list[str]:
    sql = text(
        """
        SELECT a.attname
          FROM pg_constraint c
          JOIN LATERAL unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
          JOIN pg_attribute a
            ON a.attrelid = c.conrelid AND a.attnum = k.attnum
         WHERE c.contype = 'p'
           AND c.conrelid = to_regclass(:qualified)
         ORDER BY k.ord
        """
    )
    with engine.connect() as conn:
        return [r[0] for r in conn.execute(sql, {"qualified": f"{_SCHEMA}.{table}"})]


def _cascade_fks(engine: Engine, table: str) -> list[tuple[bool, str]]:
    """(references coord.agent_sessions?, delete action) for each FK on ``table``.

    Compared by OID, not by ``regclass::text``, whose rendering drops the
    schema when ``coord`` is on the connection's search_path.
    """
    sql = text(
        """
        SELECT c.confrelid = to_regclass('coord.agent_sessions'), c.confdeltype
          FROM pg_constraint c
         WHERE c.contype = 'f'
           AND c.conrelid = to_regclass(:qualified)
        """
    )
    with engine.connect() as conn:
        return [
            (r[0], r[1]) for r in conn.execute(sql, {"qualified": f"{_SCHEMA}.{table}"})
        ]


def _assert_shape(engine: Engine, label: str) -> None:
    for table, expected in (
        (_DEFAULTS, _DEFAULTS_COLUMNS),
        (_ACTIVITY, _ACTIVITY_COLUMNS),
    ):
        assert table_exists(engine, _SCHEMA, table), f"{label}: {table} missing"
        actual = _columns(engine, table)
        assert [c[:3] for c in actual] == [c[:3] for c in expected], (label, table)
        for (name, _, _, default), (_, _, _, got) in zip(expected, actual, strict=True):
            if default is None:
                assert got is None, (label, table, name, got)
            else:
                assert got is not None and default in got, (label, table, name, got)
        assert _primary_key(engine, table) == _PRIMARY_KEYS[table], (label, table)
        # 'c' = ON DELETE CASCADE.
        assert _cascade_fks(engine, table) == [(True, "c")], (
            label,
            table,
        )
    assert index_exists(engine, _INDEX), f"{label}: {_INDEX} missing"
    definition = index_definition(engine, _INDEX)
    assert "(tenant_id, last_at DESC)" in definition, definition


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason="Postgres not reachable at the conftest URL; CI provisions one.",
)
def test_roundtrip_upgrade_downgrade_upgrade() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "sess_tenant_01_test") as (
        engine,
        url,
    ):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_shape(engine, "first upgrade")

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        for table in (_DEFAULTS, _ACTIVITY):
            assert not table_exists(engine, _SCHEMA, table), table
        assert not index_exists(engine, _INDEX)
        # The parent the FKs point at survives the downgrade.
        assert table_exists(engine, _SCHEMA, "agent_sessions")

        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_shape(engine, "second upgrade")
