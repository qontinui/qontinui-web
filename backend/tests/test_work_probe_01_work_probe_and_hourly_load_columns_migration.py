"""Schema + round-trip test for the ``work_probe_01`` revision.

Phase 3 of plan
``2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions``
adds six columns to ``coord.device_resource_samples`` and twelve to
``coord.fleet_machine_hourly``, and corrects two comments. What is pinned:

1. **Names and types are an interface**: ``IF NOT EXISTS`` is type-blind, and
   coord reads and writes every column by name.
2. **Nullable with no DEFAULT, and no backfill.** A default would fabricate a
   reading into every row whose publisher or fold said nothing.
3. **Each comment names the plan and says that NULL is not 0**, and the comments
   of the JSON columns name the keys that the plan's Phase 0 reads.
4. **The two corrected comments** say what is true now, and ``downgrade()``
   restores the texts of ``slice_tel_02`` and ``fpl_02b`` byte for byte.
5. **Up -> down -> up leaves no residue and keeps pre-existing rows.**
6. **Both directions bound the lock wait**, and take the table that coord writes
   all the time last.

The live tests skip when no Postgres is reachable, and a skip proves nothing:
point them at one with ``QONTINUI_TEST_PG_DSN`` or ``QONTINUI_TEST_PG``.
"""

from __future__ import annotations

import ast
import json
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
    scalar,
    table_exists,
)

_REVISION_ID = "work_probe_01"
_REVISION_FILENAME = "work_probe_01_work_probe_and_hourly_load_columns.py"
_PLAN = "2026-12-26-nothing-records-how-much-slower-a-loaded-server-runs-its-sessions"

_SAMPLES = "device_resource_samples"
_HOURLY = "fleet_machine_hourly"

# table -> (column, SQL type in the DDL, information_schema.data_type), in DDL
# order; the tables in the order the revision takes their locks.
_COLUMNS: dict[str, tuple[tuple[str, str, str], ...]] = {
    _HOURLY: (
        ("samples_attempted", "INTEGER", "integer"),
        ("samples_missing", "INTEGER", "integer"),
        ("runner_starts", "SMALLINT", "smallint"),
        ("cpu_busy_permille_mean", "REAL", "real"),
        ("cpu_busy_permille_p50", "REAL", "real"),
        ("cpu_busy_permille_p95", "REAL", "real"),
        ("cpu_pressure_mean_pct", "REAL", "real"),
        ("sessions_cpu_pressure_mean_pct", "REAL", "real"),
        ("ci_cores_mean", "REAL", "real"),
        ("ci_limit", "JSONB", "jsonb"),
        ("cpu_reading_support", "JSONB", "jsonb"),
        ("work_probe", "JSONB", "jsonb"),
    ),
    _SAMPLES: (
        ("sample_seq", "BIGINT", "bigint"),
        ("work_probe_version", "SMALLINT", "smallint"),
        ("work_probe_loop_wall_us", "INTEGER", "integer"),
        ("work_probe_loop_wait_us", "INTEGER", "integer"),
        ("work_probe_walk_wall_us", "INTEGER", "integer"),
        ("work_probe_walk_wait_us", "INTEGER", "integer"),
    ),
}

# The comments that stood before, each with the revision that authored it.
_SLICES_AUTHOR = "slice_tel_02_cgroup_slices_comment_names_cpu_keys.py"
_HOURLY_AUTHOR = "fpl_02b_fleet_machine_hourly_tenant_key.py"

_LOCK_BOUND = "SET LOCAL lock_timeout = '3s'"
_LOCK_RESTORE = "SET LOCAL lock_timeout = DEFAULT"


def _versions_dir() -> Path:
    return backend_root() / "alembic" / "versions"


def _revision_path() -> Path:
    return _versions_dir() / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _parent_revision_id() -> str:
    """Read from the revision, never pinned: coord re-points it at land."""
    return declared_parent_revision_id(_revision_source(), _REVISION_FILENAME)


def _recorded(monkeypatch: pytest.MonkeyPatch, step: str) -> list[str]:
    """Run ``upgrade`` or ``downgrade`` against a recording ``op`` stub."""
    module = load_revision_module(_revision_path(), f"_rev_{_REVISION_ID}")
    return recorded_sql(module, step, monkeypatch)


def _function_source(filename: str, function: str) -> str:
    """One function of a revision file, as text.

    ``comment_body_from_source`` refuses a source that comments one object
    twice, which every revision that restores a comment does.
    """
    source = (_versions_dir() / filename).read_text(encoding="utf-8")
    for node in ast.parse(source).body:
        if isinstance(node, ast.FunctionDef) and node.name == function:
            segment = ast.get_source_segment(source, node)
            assert segment is not None
            return segment
    raise AssertionError(f"{filename} has no {function}()")


def _comment_in(filename: str, function: str, name: str, kind: str = "COLUMN") -> str:
    return comment_body_from_source(
        _function_source(filename, function), f"coord.{name}", object_kind=kind
    )


def _new_comment(table: str, column: str) -> str:
    return _comment_in(_REVISION_FILENAME, "upgrade", f"{table}.{column}")


# ---------------------------------------------------------------------------
# Source-level guards: no database needed, so they never skip.
# ---------------------------------------------------------------------------


def test_the_revision_and_its_docstring_name_the_same_parent() -> None:
    module = load_revision_module(_revision_path(), f"_rev_{_REVISION_ID}")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _parent_revision_id()
    assert f"Revises: {_parent_revision_id()}\n" in _revision_source()


def _assert_only_a_comment(sql: str, head: str) -> None:
    """``head`` and adjacent string literals, with no second statement behind."""
    assert re.fullmatch(rf"\s*{re.escape(head)}(?:\s+'(?:[^']|'')*')+\s*", sql), sql


def test_upgrade_is_one_nullable_add_per_table_then_its_comments(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The whole statement list is pinned, in order, so no DEFAULT, backfill,
    index or second ALTER can be added without failing here."""
    first, *middle, last = _recorded(monkeypatch, "upgrade")
    assert (first, last) == (_LOCK_BOUND, _LOCK_RESTORE)

    corrected = {
        _HOURLY: f"COMMENT ON TABLE coord.{_HOURLY} IS",
        _SAMPLES: f"COMMENT ON COLUMN coord.{_SAMPLES}.cgroup_slices IS",
    }
    statements = iter(middle)
    for table, columns in _COLUMNS.items():
        adds = r",\s*".join(
            rf"ADD COLUMN IF NOT EXISTS {name} {ddl}" for name, ddl, _ in columns
        )
        add = next(statements)
        assert re.fullmatch(rf"\s*ALTER TABLE coord\.{table}\s+{adds}\s*", add), add
        for name, _, _ in columns:
            _assert_only_a_comment(
                next(statements), f"COMMENT ON COLUMN coord.{table}.{name} IS"
            )
        _assert_only_a_comment(next(statements), corrected[table])
    assert list(statements) == []


def test_downgrade_drops_exactly_the_added_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, *middle, last = _recorded(monkeypatch, "downgrade")
    assert (first, last) == (_LOCK_BOUND, _LOCK_RESTORE)
    comments = [s for s in middle if s.lstrip().startswith("COMMENT ON")]
    drops = [s for s in middle if s not in comments]
    assert len(comments) == 2
    for comment, head in zip(
        comments,
        (
            f"COMMENT ON TABLE coord.{_HOURLY} IS",
            f"COMMENT ON COLUMN coord.{_SAMPLES}.cgroup_slices IS",
        ),
        strict=True,
    ):
        _assert_only_a_comment(comment, head)
    assert len(drops) == len(_COLUMNS)
    for drop, (table, columns) in zip(drops, _COLUMNS.items(), strict=True):
        body = r",\s*".join(
            rf"DROP COLUMN IF EXISTS {name}" for name, _, _ in reversed(columns)
        )
        assert re.fullmatch(rf"\s*ALTER TABLE coord\.{table}\s+{body}\s*", drop), drop


def test_no_statement_carries_a_bind_parameter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``op.execute(str)`` goes through ``text()``, which binds any ``:word``."""
    for step in ("upgrade", "downgrade"):
        for sql in _recorded(monkeypatch, step):
            assert text(sql).compile().params == {}, (step, sql)


def test_every_op_execute_takes_a_static_string_literal() -> None:
    """coord's migration classifier refuses an ``op.execute`` with no literal."""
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


@pytest.mark.parametrize(
    ("table", "column"),
    [(table, name) for table, cols in _COLUMNS.items() for name, _, _ in cols],
)
def test_each_comment_names_the_plan_and_says_null_is_not_zero(
    table: str, column: str
) -> None:
    body = _new_comment(table, column)
    assert _PLAN in body
    assert "NULL = NOT KNOWN" in body
    assert "NEVER be read as 0" in body


@pytest.mark.parametrize(
    ("table", "column", "unit"),
    [
        (_SAMPLES, "work_probe_loop_wall_us", "microseconds"),
        (_SAMPLES, "work_probe_loop_wait_us", "microseconds"),
        (_SAMPLES, "work_probe_walk_wall_us", "microseconds"),
        (_SAMPLES, "work_probe_walk_wait_us", "microseconds"),
        (_HOURLY, "cpu_busy_permille_mean", "thousandths"),
        (_HOURLY, "cpu_busy_permille_p50", "thousandths"),
        (_HOURLY, "cpu_busy_permille_p95", "thousandths"),
        (_HOURLY, "cpu_pressure_mean_pct", "percent"),
        (_HOURLY, "sessions_cpu_pressure_mean_pct", "percent"),
        (_HOURLY, "ci_cores_mean", "hardware threads"),
    ],
)
def test_each_comment_of_a_measure_names_its_unit(
    table: str, column: str, unit: str
) -> None:
    assert unit in _new_comment(table, column)


# The forms fixed in plan Phase 3, with its example values.
_CI_LIMIT = {
    "min_cores": 32.0,
    "max_cores": 48.0,
    "readings_limited": 96,
    "readings_unlimited": 18,
    "held_back_secs": 118432.5,
    "covered_secs": 3574,
}
_SUPPORT = {
    "below_threshold": 13,
    "forced_by_limit": 3,
    "marked_by_limit": 96,
    "open": 1,
    "unread": 1,
}
_LOOP = {
    "n": 108,
    "wall_sum_us": 7015000,
    "wait_n": 108,
    "wait_sum_us": 640000,
    "core_hist": {"546": 3, "547": 9},
}
_WALK = {
    **_LOOP,
    "wall_sum_us": 9120000,
    "wait_sum_us": 610000,
    "core_hist": {"552": 1, "561": 4},
}
_WORK_PROBE = {"1": {"loop": _LOOP, "walk": _WALK}}


@pytest.mark.parametrize(
    ("column", "keys"),
    [
        ("ci_limit", tuple(_CI_LIMIT)),
        ("cpu_reading_support", tuple(_SUPPORT)),
        ("work_probe", ("work_probe_version", "loop", "walk", *_LOOP, "1.02^k")),
    ],
)
def test_the_json_comments_name_every_key(column: str, keys: tuple[str, ...]) -> None:
    body = _new_comment(_HOURLY, column)
    for key in keys:
        assert re.search(rf"(?<!\w){re.escape(key)}(?!\w)", body), (column, key)


def test_the_slices_comment_names_all_four_keys_that_are_not_slices() -> None:
    body = _new_comment(_SAMPLES, "cgroup_slices")
    assert "FOUR top-level keys are NOT slices" in body
    assert "ONE top-level key" not in body
    for key in (
        "cpu_attribution",
        "memory_attribution",
        "swap_attribution",
        "cpu_caps",
    ):
        assert f"{key}, when present" in body
    assert _PLAN in body
    for fact in (
        "linux_cgroup_v2 is a MEASUREMENT",
        "holding only keys that are not slices",
        "memory_swap_current, swapcached",
        "null, not absent",
        "summed over CPUs, so it can exceed interval_usec",
    ):
        assert fact in body, fact


def _sentences(body: str) -> list[str]:
    return re.split(r"(?<=\.) (?=[A-Za-z])", body)


@pytest.mark.parametrize(
    ("author", "name", "kind", "replaced"),
    [
        (
            _SLICES_AUTHOR,
            f"{_SAMPLES}.cgroup_slices",
            "COLUMN",
            (
                "Each top-level key ending in .slice is a watched slice",
                "ONE top-level key is NOT a slice",
                "A map that names no slice (empty, or holding only cpu_attribution)",
            ),
        ),
        (_HOURLY_AUTHOR, _HOURLY, "TABLE", ("Folded and pruned by",)),
    ],
)
def test_a_corrected_comment_loses_no_other_sentence(
    author: str, name: str, kind: str, replaced: tuple[str, ...]
) -> None:
    """Every sentence of the old text stands, but for the ones corrected."""
    old = _sentences(_comment_in(author, "upgrade", name, kind))
    new = _comment_in(_REVISION_FILENAME, "upgrade", name, kind)
    gone = [sentence for sentence in old if sentence not in new]
    assert len(gone) == len(replaced), gone
    for sentence, start in zip(gone, replaced, strict=True):
        assert sentence.startswith(start), sentence


def test_the_table_comment_names_the_sweep_that_deletes() -> None:
    body = _comment_in(_REVISION_FILENAME, "upgrade", _HOURLY, "TABLE")
    assert "table_retention deletes the rows past 400 days" in body
    assert "pruned by" not in body
    assert "Folded by the coord module fleet_machine_hourly" in body
    assert _PLAN in body


def test_downgrade_restores_both_comments_verbatim() -> None:
    slices = f"{_SAMPLES}.cgroup_slices"
    assert _comment_in(_REVISION_FILENAME, "downgrade", slices) == _comment_in(
        _SLICES_AUTHOR, "upgrade", slices
    )
    assert _comment_in(_REVISION_FILENAME, "downgrade", _HOURLY, "TABLE") == (
        _comment_in(_HOURLY_AUTHOR, "upgrade", _HOURLY, "TABLE")
    )


# ---------------------------------------------------------------------------
# Live-schema walks. These skip without a reachable Postgres.
# ---------------------------------------------------------------------------


def _table_comment(engine: Engine) -> object:
    return scalar(
        engine,
        "SELECT obj_description(CAST(:t AS regclass), 'pg_class')",
        t=f"coord.{_HOURLY}",
    )


def _assert_upgraded(engine: Engine) -> None:
    for table, columns in _COLUMNS.items():
        for name, _, data_type in columns:
            assert column_info(engine, table, name) == (data_type, "YES", None), (
                f"{table}.{name} must be a NULLABLE {data_type} with no default"
            )
            assert column_comment(engine, table, name) == _new_comment(table, name)
    assert column_comment(engine, _SAMPLES, "cgroup_slices") == _new_comment(
        _SAMPLES, "cgroup_slices"
    )
    assert _table_comment(engine) == _comment_in(
        _REVISION_FILENAME, "upgrade", _HOURLY, "TABLE"
    )


def _assert_at_parent(engine: Engine) -> None:
    for table, columns in _COLUMNS.items():
        assert table_exists(engine, "coord", table)
        for name, _, _ in columns:
            assert column_info(engine, table, name) is None, f"{table}.{name}"
    assert column_comment(engine, _SAMPLES, "cgroup_slices") == _comment_in(
        _SLICES_AUTHOR, "upgrade", f"{_SAMPLES}.cgroup_slices"
    )
    assert _table_comment(engine) == _comment_in(
        _HOURLY_AUTHOR, "upgrade", _HOURLY, "TABLE"
    )


def _insert_old_rows(engine: Engine) -> str:
    """One row per table, written as a coord before this plan writes it."""
    ident = str(uuid.uuid4())
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO coord.device_resource_samples
                    (device_id, lane, sampled_at, source)
                VALUES (:id, 'host', now(), 'test')
                """
            ),
            {"id": ident},
        )
        conn.execute(
            text(
                """
                INSERT INTO coord.fleet_machine_hourly
                    (machine_key, hour, tenant_id, coverage_pct, sample_count)
                VALUES (:key, date_trunc('hour', now()), :id, 0, 0)
                """
            ),
            {"key": f"{ident}/", "id": ident},
        )
    return ident


def _new_values(engine: Engine, table: str, ident: str) -> dict[str, object]:
    key = "device_id" if table == _SAMPLES else "tenant_id"
    with engine.connect() as conn:
        row = conn.execute(
            text(f"SELECT * FROM coord.{table} WHERE {key} = :id"), {"id": ident}
        ).one()
    return {name: row._mapping[name] for name, _, _ in _COLUMNS[table]}


def _assert_all_null(engine: Engine, ident: str) -> None:
    for table in _COLUMNS:
        values = _new_values(engine, table, ident)
        assert set(values.values()) == {None}, (table, values)


def test_old_rows_read_null_and_new_values_round_trip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Also re-runs the revision's own ADDs, which must be no-ops."""
    recorded = _recorded(monkeypatch, "upgrade")
    adds = [alter_statement(recorded, "coord", table, "ADD") for table in _COLUMNS]
    written: dict[str, dict[str, object]] = {
        _SAMPLES: {
            "sample_seq": 2**40,
            "work_probe_version": 1,
            "work_probe_loop_wall_us": 64954,
            # 0 is a real reading here and stays distinct from NULL.
            "work_probe_loop_wait_us": 0,
            "work_probe_walk_wall_us": 84444,
            "work_probe_walk_wait_us": None,
        },
        _HOURLY: {
            "samples_attempted": 116,
            "samples_missing": 0,
            "runner_starts": 1,
            "cpu_busy_permille_mean": 612.5,
            "cpu_busy_permille_p50": 600.0,
            "cpu_busy_permille_p95": 901.0,
            "cpu_pressure_mean_pct": 31.25,
            "sessions_cpu_pressure_mean_pct": 14.5,
            "ci_cores_mean": 31.75,
            "ci_limit": _CI_LIMIT,
            "cpu_reading_support": _SUPPORT,
            "work_probe": _WORK_PROBE,
        },
    }
    with ephemeral_database(admin_url_or_skip(), "workprobe01") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        with engine.begin() as conn:
            for add in adds:
                conn.execute(text(add))
        _assert_upgraded(engine)

        ident = _insert_old_rows(engine)
        _assert_all_null(engine, ident)

        for table, values in written.items():
            assert set(values) == {name for name, _, _ in _COLUMNS[table]}
            sets = ", ".join(
                f"{name} = CAST(:{name} AS {ddl})" for name, ddl, _ in _COLUMNS[table]
            )
            key = "device_id" if table == _SAMPLES else "tenant_id"
            params = {
                name: json.dumps(value) if isinstance(value, dict) else value
                for name, value in values.items()
            }
            with engine.begin() as conn:
                conn.execute(
                    text(f"UPDATE coord.{table} SET {sets} WHERE {key} = :id"),
                    {**params, "id": ident},
                )
            assert _new_values(engine, table, ident) == values


def test_up_down_up_leaves_no_residue_and_keeps_the_rows() -> None:
    with ephemeral_database(admin_url_or_skip(), "workprobe01r") as (engine, db_url):
        parent = _parent_revision_id()
        run_alembic(backend_root(), db_url, "upgrade", parent)
        _assert_at_parent(engine)
        ident = _insert_old_rows(engine)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_upgraded(engine)
        _assert_all_null(engine, ident)

        run_alembic(backend_root(), db_url, "downgrade", parent)
        _assert_at_parent(engine)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        _assert_upgraded(engine)
        _assert_all_null(engine, ident)
