"""Schema + round-trip test for the ``mem_temp_01`` revision.

Phase 4 of plan
``2026-12-24-finish-temperature-driven-ci-load-control-on-nawa-and-nilan`` adds
``mem_temp_c REAL`` and ``ci_cpu_cap_cores INTEGER`` to
``coord.device_resource_samples``. What is pinned:

1. **Names and types are an interface**: ``IF NOT EXISTS`` is type-blind, and
   coord reads both columns by name.
2. **Nullable with no DEFAULT.** A default of 0 would fabricate "0 degrees" and
   "read and uncapped" into every row whose publisher said nothing.
3. **NULL and 0 stay distinct**, and each comment says what they mean.
4. **Up -> down -> up leaves no residue and keeps pre-existing rows.**
5. **Both directions bound the lock wait**: coord writes this table constantly.

The live tests skip when no Postgres is reachable, and a skip proves nothing:
point them at one with ``QONTINUI_TEST_PG=host:port``.
"""

from __future__ import annotations

import ast
import re
import uuid
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_url_or_skip,
    alter_statement,
    backend_root,
    column_comment,
    column_info,
    comment_body_from_source,
    declared_parent_revision_id,
    ephemeral_database,
    load_revision_module,
    recorded_sql,
    run_alembic,
    table_exists,
)

_REVISION_ID = "mem_temp_01"
_REVISION_FILENAME = "mem_temp_01_mem_temp_on_resource_sample.py"
_TABLE = "device_resource_samples"
_QUALIFIED = f"coord.{_TABLE}"

# (column, SQL type in the DDL, information_schema.data_type), in DDL order.
_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("mem_temp_c", "REAL", "real"),
    ("ci_cpu_cap_cores", "INTEGER", "integer"),
)

_LOCK_BOUND = "SET LOCAL lock_timeout = '3s'"
_LOCK_RESTORE = "SET LOCAL lock_timeout = DEFAULT"


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _parent_revision_id() -> str:
    """Read from the revision, never pinned: coord re-points it at land."""
    return declared_parent_revision_id(_revision_source(), _REVISION_FILENAME)


def _expected_comment(column: str) -> str:
    """The comment body the REVISION emits, read out of its own source."""
    return comment_body_from_source(_revision_source(), f"{_QUALIFIED}.{column}")


def _recorded(monkeypatch: pytest.MonkeyPatch, step: str) -> list[str]:
    """Run ``upgrade`` or ``downgrade`` against a recording ``op`` stub."""
    module = load_revision_module(_revision_path(), f"_rev_{_REVISION_ID}")
    return recorded_sql(module, step, monkeypatch)


# ---------------------------------------------------------------------------
# Source-level guards: no database needed, so they never skip.
# ---------------------------------------------------------------------------


def test_the_revision_and_its_docstring_name_the_same_parent() -> None:
    module = load_revision_module(_revision_path(), f"_rev_{_REVISION_ID}")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _parent_revision_id()
    assert f"Revises: {_parent_revision_id()}\n" in _revision_source()


def test_upgrade_is_one_nullable_add_then_the_comments(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The whole statement list is pinned, so no DEFAULT, backfill or second
    ALTER can be added without failing here."""
    first, add, *comments, last = _recorded(monkeypatch, "upgrade")
    assert (first, last) == (_LOCK_BOUND, _LOCK_RESTORE)
    adds = r",\s*".join(
        rf"ADD COLUMN IF NOT EXISTS {name} {ddl}" for name, ddl, _ in _COLUMNS
    )
    assert re.fullmatch(rf"\s*ALTER TABLE {re.escape(_QUALIFIED)}\s+{adds}\s*", add), (
        add
    )
    assert len(comments) == len(_COLUMNS), comments
    for comment, (name, _, _) in zip(comments, _COLUMNS, strict=True):
        assert comment.lstrip().startswith(f"COMMENT ON COLUMN {_QUALIFIED}.{name} IS")


def test_downgrade_drops_exactly_the_two_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, drop, last = _recorded(monkeypatch, "downgrade")
    assert (first, last) == (_LOCK_BOUND, _LOCK_RESTORE)
    drops = r",\s*".join(
        rf"DROP COLUMN IF EXISTS {name}" for name, _, _ in reversed(_COLUMNS)
    )
    assert re.fullmatch(
        rf"\s*ALTER TABLE {re.escape(_QUALIFIED)}\s+{drops}\s*", drop
    ), drop


def test_no_statement_carries_a_bind_parameter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``op.execute(str)`` goes through ``text()``, which binds any ``:word``."""
    for step in ("upgrade", "downgrade"):
        for sql in _recorded(monkeypatch, step):
            assert text(sql).compile().params == {}, (step, sql)


def test_every_op_execute_takes_a_static_string_literal() -> None:
    """coord's migration classifier refuses an ``op.execute`` with no literal.

    The recorded SQL above is the same for a literal and for a variable, so only
    the source can show the difference.
    """
    calls = [
        node
        for node in ast.walk(ast.parse(_revision_source()))
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "execute"
    ]
    assert calls, "the revision makes no op.execute calls at all"
    for call in calls:
        assert len(call.args) == 1 and not call.keywords
        arg = call.args[0]
        assert isinstance(arg, ast.Constant) and isinstance(arg.value, str), (
            f"op.execute at line {call.lineno} is not a static string literal"
        )


def test_the_comments_say_what_null_and_zero_mean() -> None:
    temperature = _expected_comment("mem_temp_c")
    assert "Celsius" in temperature
    assert "NULL = NOT MEASURED" in temperature
    assert "NEVER be read as 0" in temperature

    cap = _expected_comment("ci_cpu_cap_cores")
    assert "0 = read and UNCAPPED" in cap
    assert "NULL = NOT KNOWN" in cap
    assert "NEVER be read as uncapped" in cap


# ---------------------------------------------------------------------------
# Live-schema walks. These skip without a reachable Postgres.
# ---------------------------------------------------------------------------


def _assert_columns_present(engine: Engine) -> None:
    for name, _, data_type in _COLUMNS:
        assert column_info(engine, _TABLE, name) == (data_type, "YES", None), (
            f"{name} must be a NULLABLE {data_type} with no default"
        )
        assert column_comment(engine, _TABLE, name) == _expected_comment(name)


def _assert_columns_absent(engine: Engine) -> None:
    for name, _, _ in _COLUMNS:
        assert column_info(engine, _TABLE, name) is None, f"{name} is present"


def _insert_bare_sample(engine: Engine) -> str:
    """A row from a publisher that sends neither field."""
    device_id = str(uuid.uuid4())
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO coord.device_resource_samples
                    (device_id, lane, sampled_at, source)
                VALUES (:device_id, 'host', now(), 'test')
                """
            ),
            {"device_id": device_id},
        )
    return device_id


def _reading(engine: Engine, device_id: str) -> tuple[float | None, int | None]:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                """
                SELECT mem_temp_c, ci_cpu_cap_cores
                  FROM coord.device_resource_samples
                 WHERE device_id = :device_id
                """
            ),
            {"device_id": device_id},
        ).one()
    return (row[0], row[1])


def test_null_and_zero_round_trip_as_different_facts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Also re-runs the revision's own ADD, which must be a no-op."""
    add = alter_statement(_recorded(monkeypatch, "upgrade"), "coord", _TABLE, "ADD")
    admin_url = admin_url_or_skip()
    with ephemeral_database(admin_url, "memtemp01") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        with engine.begin() as conn:
            conn.execute(text(add))
        _assert_columns_present(engine)

        assert _reading(engine, _insert_bare_sample(engine)) == (None, None), (
            "a publisher that sends neither field must read NULL, never 0"
        )

        for reading in ((0.0, 0), (87.5, 32), (71.0, None)):
            device_id = _insert_bare_sample(engine)
            with engine.begin() as conn:
                conn.execute(
                    text(
                        """
                        UPDATE coord.device_resource_samples
                           SET mem_temp_c = :temp, ci_cpu_cap_cores = :cap
                         WHERE device_id = :device_id
                        """
                    ),
                    {"temp": reading[0], "cap": reading[1], "device_id": device_id},
                )
            assert _reading(engine, device_id) == reading


def test_up_down_up_leaves_no_residue_and_keeps_the_sample_row() -> None:
    admin_url = admin_url_or_skip()
    with ephemeral_database(admin_url, "memtemp01r") as (engine, db_url):
        parent = _parent_revision_id()
        run_alembic(backend_root(), db_url, "upgrade", parent)
        _assert_columns_absent(engine)
        device_id = _insert_bare_sample(engine)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_columns_present(engine)
        assert _reading(engine, device_id) == (None, None), "the upgrade backfilled"

        run_alembic(backend_root(), db_url, "downgrade", parent)
        _assert_columns_absent(engine)
        assert table_exists(engine, "coord", _TABLE), "downgrade dropped the table"

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_columns_present(engine)
        assert _reading(engine, device_id) == (None, None), "the row did not survive"
