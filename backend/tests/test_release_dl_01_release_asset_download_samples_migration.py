"""Behaviour test for the ``release_dl_01`` revision.

Pins ``coord.release_asset_download_samples``, the table coord's
``release_observer`` writes one row per release asset per UTC day into (plan
``2026-12-09-propagation-the-published-runner-releases-on-a-regular-cadence-and-its-adoption-is-measured``,
Phase 1).

Without a database (always runs):

1. **Chain wiring** — the module's identifiers, its docstring header, and a
   parent that names exactly one existing revision.
2. **Statement shape** — one static SQL literal per ``op.execute``, the index
   built CONCURRENTLY in an autocommit block, and the only DROP is
   ``downgrade()``'s, of exactly this table.

Against a real Postgres (skipped when none is reachable — a skip proves nothing;
set ``QONTINUI_TEST_PG_DSN`` to an admin URL of a test Postgres):

3. **The declared shape** — columns, types, nullability, defaults, key, CHECK,
   comment, and a valid index.
4. **The CHECK refuses a negative count**, and zero is accepted.
5. **The writer's upsert** lands on the primary key: a second read of the same
   day updates the row, the next day's read is a new one.
6. **Reversal** — downgrade drops exactly this table, a re-upgrade restores it.
"""

from __future__ import annotations

import datetime as dt
import re

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    collapsed,
    constraint_state,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    index_state,
    load_revision_module,
    run_alembic,
    scalar,
    upgrade_execute_calls,
)

_REVISION_ID = "release_dl_01"
_REVISION_FILENAME = "release_dl_01_release_asset_download_samples.py"
_REVISION_PATH = backend_root() / "alembic" / "versions" / _REVISION_FILENAME
_REVISION_SOURCE = _REVISION_PATH.read_text(encoding="utf-8")
# Parsed, not pinned: coord re-points the revision at land time and does not
# rewrite this test.
_PARENT_REVISION_ID = declared_parent_revision_id(_REVISION_SOURCE, _REVISION_FILENAME)

_TABLE = "release_asset_download_samples"
_INDEX = "release_asset_download_samples_repo_observed_at_idx"
_TIMESTAMPTZ = "timestamp with time zone"

# (name, information_schema data_type, is_nullable, column_default), in order.
_EXPECTED_COLUMNS: list[tuple[str, str, str, str | None]] = [
    ("repo", "text", "NO", None),
    ("tag", "text", "NO", None),
    ("asset_name", "text", "NO", None),
    ("sample_date", "date", "NO", None),
    ("download_count", "bigint", "NO", None),
    ("release_published_at", _TIMESTAMPTZ, "YES", None),
    ("observed_at", _TIMESTAMPTZ, "NO", "now()"),
]

_DAY = dt.date(2026, 12, 27)

# The statement shape Phase 2 of the plan gives coord's writer.
_UPSERT = text(
    """
    INSERT INTO coord.release_asset_download_samples
        (repo, tag, asset_name, sample_date, download_count, observed_at)
    VALUES
        ('qontinui/qontinui-runner', 'v1.0.14', 'setup.exe', :day, :count, :seen)
    ON CONFLICT (repo, tag, asset_name, sample_date) DO UPDATE
        SET download_count = EXCLUDED.download_count,
            observed_at = EXCLUDED.observed_at
    """
)


def _seen(day: dt.date, hour: int) -> dt.datetime:
    return dt.datetime(day.year, day.month, day.day, hour, tzinfo=dt.UTC)


def _upsert(engine: Engine, day: dt.date, count: int, hour: int = 1) -> None:
    with engine.begin() as conn:
        conn.execute(_UPSERT, {"day": day, "count": count, "seen": _seen(day, hour)})


def _coord_tables(engine: Engine) -> set[str]:
    with engine.connect() as conn:
        return set(
            conn.execute(
                text("SELECT tablename FROM pg_tables WHERE schemaname = 'coord'")
            ).scalars()
        )


def _assert_shape(engine: Engine) -> None:
    with engine.connect() as conn:
        columns = [
            tuple(row)
            for row in conn.execute(
                text(
                    """
                    SELECT column_name, data_type, is_nullable, column_default
                      FROM information_schema.columns
                     WHERE table_schema = 'coord' AND table_name = :table
                     ORDER BY ordinal_position
                    """
                ),
                {"table": _TABLE},
            )
        ]
    assert columns == _EXPECTED_COLUMNS

    primary = constraint_state(engine, _TABLE, f"{_TABLE}_pkey")
    assert primary is not None and primary.kind == "p"
    assert primary.columns == ("repo", "tag", "asset_name", "sample_date")
    check = constraint_state(engine, _TABLE, f"{_TABLE}_download_count_check")
    assert check is not None and check.validated
    assert check.definition == "CHECK ((download_count >= 0))"

    assert index_state(engine, _INDEX) == (True, False, ""), (
        "expected a valid, non-unique, unpartial index"
    )
    assert index_definition(engine, _INDEX).endswith("(repo, observed_at DESC)")
    comment = scalar(
        engine, "SELECT obj_description(to_regclass(:name))", name=f"coord.{_TABLE}"
    )
    assert "2026-12-09-propagation-the-published-runner" in str(comment)


def test_release_dl_01_is_wired_onto_one_existing_parent() -> None:
    module = load_revision_module(_REVISION_PATH, "_test_release_dl_01")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID
    assert module.branch_labels is None
    assert module.depends_on is None
    assert re.search(rf"^Revision ID: {_REVISION_ID}$", _REVISION_SOURCE, re.M)
    assert re.search(
        rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", _REVISION_SOURCE, re.M
    ), "a re-point moves down_revision and the docstring's `Revises:` line together"

    pattern = re.compile(
        rf'^revision(?:: str)?\s*=\s*\(?\s*["\']{re.escape(_PARENT_REVISION_ID)}["\']',
        re.M,
    )
    parents = [
        path.name
        for path in _REVISION_PATH.parent.glob("*.py")
        if pattern.search(path.read_text(encoding="utf-8"))
    ]
    assert len(parents) == 1, (_PARENT_REVISION_ID, parents)


def test_release_dl_01_runs_one_static_literal_per_statement() -> None:
    calls = upgrade_execute_calls(_REVISION_PATH)
    dynamic = [i for i, call in enumerate(calls) if call.sql is None]
    assert not dynamic, f"op.execute call(s) {dynamic} take no single static literal"

    statements = [(collapsed(c.sql), c.in_autocommit_block) for c in calls if c.sql]
    expected = [
        ("CREATE SCHEMA IF NOT EXISTS coord", False),
        (f"CREATE TABLE IF NOT EXISTS coord.{_TABLE} (", False),
        (f"COMMENT ON TABLE coord.{_TABLE} IS ", False),
        (f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {_INDEX} ON coord.{_TABLE} ", True),
    ]
    assert len(statements) == len(expected), statements
    for (sql, in_block), (prefix, wants_block) in zip(
        statements, expected, strict=True
    ):
        assert sql.startswith(prefix), sql
        assert in_block is wants_block, sql

    down = upgrade_execute_calls(_REVISION_PATH, function="downgrade")
    assert [c.sql for c in down] == [f"DROP TABLE IF EXISTS coord.{_TABLE}"]


def test_release_dl_01_creates_the_table_and_reverses_exactly_it() -> None:
    admin_url = admin_url_or_skip(fail_in_ci=True)
    root = backend_root()
    with ephemeral_database(admin_url, "releasedl01_test") as (engine, url):
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        before = _coord_tables(engine)
        assert _TABLE not in before, "an earlier revision already creates the table"

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _coord_tables(engine) == before | {_TABLE}
        _assert_shape(engine)

        # The CHECK refuses a negative count; zero is a real reading.
        with pytest.raises(IntegrityError, match="download_count_check"):
            _upsert(engine, _DAY, -1)
        _upsert(engine, _DAY, 0)

        # Same day: the row is updated in place. Next day: a new row.
        next_day = _DAY + dt.timedelta(days=1)
        _upsert(engine, _DAY, 7, hour=2)
        _upsert(engine, next_day, 9)
        with engine.connect() as conn:
            rows = [
                tuple(row)
                for row in conn.execute(
                    text(
                        """
                        SELECT sample_date, download_count, observed_at
                          FROM coord.release_asset_download_samples
                         ORDER BY sample_date
                        """
                    )
                )
            ]
        assert rows == [(_DAY, 7, _seen(_DAY, 2)), (next_day, 9, _seen(next_day, 1))]

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert _coord_tables(engine) == before, "downgrade drops exactly this table"

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _coord_tables(engine) == before | {_TABLE}
        _assert_shape(engine)
