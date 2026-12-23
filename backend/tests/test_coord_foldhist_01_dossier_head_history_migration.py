"""Behaviour test for the ``coord_foldhist_01_dossier_head_history`` revision.

Pins the contract coord's fold-history writers, backfill and read door rely on
(plan ``2026-12-11-coord-keeps-no-dossier-fold-history`` Phase 1):

1. **Classifier shape** (static, no database) — static literals only, and every
   index built ``CONCURRENTLY IF NOT EXISTS`` inside an ``autocommit_block``.
2. **Shape** — both tables' exact columns, keys, constraints, "never swept"
   comments, absence of foreign keys, and valid indexes.
3. **Constraints** — each CHECK and each primary key refuses a violating row,
   by name, and the rows the writers must be able to store are accepted.
4. **Reversal** — the downgrade drops both tables and a second upgrade works.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. The chain is walked once per
module; each database test writes rows under its own tenant.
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

_REVISION_ID = "coord_foldhist_01_dossier_head_history"
_REVISION_PATH = backend_root() / "alembic" / "versions" / f"{_REVISION_ID}.py"
# Parsed at runtime: coord re-points down_revision when the head moves.
_PARENT_REVISION_ID = declared_parent_revision_id(
    _REVISION_PATH.read_text(encoding="utf-8"), _REVISION_PATH.name
)

_HISTORY = "dossier_head_history"
_CYCLES = "findings_steward_cycles"
_PLAN = "2026-12-11-coord-keeps-no-dossier-fold-history"

_TS = "timestamp with time zone"

# The column contract shared with coord: name -> (data_type, nullable).
_COLUMNS: dict[str, dict[str, tuple[str, str]]] = {
    _HISTORY: {
        "tenant_id": ("uuid", "NO"),
        "finding_id": ("uuid", "NO"),
        "role": ("text", "NO"),
        "scope": ("text", "NO"),
        "topic": ("text", "YES"),
        "resource_keys": ("ARRAY", "NO"),
        "slug": ("text", "YES"),
        "supersedes": ("uuid", "YES"),
        "supersedes_slug": ("text", "YES"),
        "prior_found": ("boolean", "YES"),
        "occurred_at": (_TS, "NO"),
        "recorded_at": (_TS, "NO"),
        "written_by": ("text", "NO"),
        "recurrence_count": ("integer", "YES"),
        "prior_recurrence_count": ("integer", "YES"),
        "count_delta": ("integer", "YES"),
        "readiness": ("text", "YES"),
        "first_seen": ("date", "YES"),
        "last_seen": ("date", "YES"),
        "evidence_n": ("integer", "YES"),
        "adjacent_n": ("integer", "YES"),
        "evidence_added": ("ARRAY", "YES"),
        "evidence_removed": ("ARRAY", "YES"),
        "adjacent_added": ("ARRAY", "YES"),
        "archives_added": ("ARRAY", "YES"),
        "body_bytes": ("integer", "YES"),
        "folded_by": ("text", "YES"),
        "folded_by_changed": ("boolean", "YES"),
        "posting_session": ("uuid", "YES"),
        "posting_device": ("uuid", "YES"),
    },
    _CYCLES: {
        "tenant_id": ("uuid", "NO"),
        "journal_finding_id": ("uuid", "NO"),
        "prior_journal_finding_id": ("uuid", "YES"),
        "occurred_at": (_TS, "NO"),
        "recorded_at": (_TS, "NO"),
        "written_by": ("text", "NO"),
        "cycle_number": ("integer", "YES"),
        "mode": ("text", "YES"),
        "read_mode": ("text", "YES"),
        "converged": ("boolean", "YES"),
        "converged_by": ("text", "YES"),
        "population": ("bigint", "YES"),
        "passes": ("bigint", "YES"),
        "pulls": ("bigint", "YES"),
        "cycle_seconds": ("bigint", "YES"),
        "counts": ("jsonb", "YES"),
        "counts_dropped_keys": ("ARRAY", "YES"),
        "held": ("jsonb", "YES"),
        "fold_heads": ("jsonb", "YES"),
        "opened": ("jsonb", "YES"),
        "rolled": ("jsonb", "YES"),
        "steward_session": ("text", "YES"),
        "steward_device": ("text", "YES"),
        "posting_session": ("uuid", "YES"),
        "parse_problems": ("ARRAY", "NO"),
    },
}

# name -> contype. Exact equality, so an added foreign key fails here.
_CONSTRAINTS: dict[str, dict[str, str]] = {
    _HISTORY: {
        "dossier_head_history_pkey": "p",
        "ck_dossier_head_history_role": "c",
        "ck_dossier_head_history_written_by": "c",
        "ck_dossier_head_history_open_supersedes_nothing": "c",
        "ck_dossier_head_history_fold_supersedes": "c",
        "ck_dossier_head_history_count_delta_sides": "c",
        "ck_dossier_head_history_non_negative": "c",
        "ck_dossier_head_history_folded_by_size": "c",
    },
    _CYCLES: {
        "findings_steward_cycles_pkey": "p",
        "ck_findings_steward_cycles_written_by": "c",
        "ck_findings_steward_cycles_cycle_number": "c",
        "ck_findings_steward_cycles_counts_object": "c",
        "ck_findings_steward_cycles_held_array": "c",
    },
}

_PRIMARY_KEYS = {
    _HISTORY: "PRIMARY KEY (tenant_id, finding_id)",
    _CYCLES: "PRIMARY KEY (tenant_id, journal_finding_id)",
}

_INDEXES = {
    "idx_dossier_head_history_slug_occurred": (
        "(tenant_id, slug, occurred_at DESC, finding_id DESC)"
    ),
    "idx_dossier_head_history_tenant_occurred": "(tenant_id, occurred_at)",
    "idx_findings_steward_cycles_tenant_occurred": (
        "(tenant_id, occurred_at DESC, journal_finding_id DESC)"
    ),
}

_needs_postgres = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, point QONTINUI_TEST_PG_DSN at a "
        "throwaway Postgres before running this test."
    ),
)


def _insert(engine: Engine, table: str, row: dict[str, object]) -> None:
    """Insert one row, casting the two JSON columns the rows here use."""
    casts = {"counts": "jsonb", "held": "jsonb"}
    values = ", ".join(
        f"CAST(:{c} AS {casts[c]})" if c in casts else f":{c}" for c in row
    )
    with engine.begin() as conn:
        conn.execute(
            text(f"INSERT INTO coord.{table} ({', '.join(row)}) VALUES ({values})"),
            row,
        )


def _head(**overrides: object) -> dict[str, object]:
    """A well-formed ``fold`` row, as coord's writer would post it."""
    row: dict[str, object] = {
        "tenant_id": uuid.uuid4(),
        "finding_id": uuid.uuid4(),
        "role": "fold",
        "scope": "tenant",
        "slug": "merge-engine",
        "supersedes": uuid.uuid4(),
        "prior_found": True,
        "occurred_at": "2026-12-18T02:23:21Z",
        "written_by": "post",
        "recurrence_count": 3,
        "prior_recurrence_count": 2,
        "count_delta": 1,
        "evidence_n": 3,
        "adjacent_n": 0,
        "evidence_added": ["cab62341"],
        "evidence_removed": [],
        "body_bytes": 2048,
        "folded_by": "findings-steward:9fc0cc55:cycle74",
    }
    row.update(overrides)
    return row


def _cycle(**overrides: object) -> dict[str, object]:
    """A well-formed journal row."""
    row: dict[str, object] = {
        "tenant_id": uuid.uuid4(),
        "journal_finding_id": uuid.uuid4(),
        "occurred_at": "2026-12-18T02:23:21Z",
        "written_by": "post",
        "cycle_number": 74,
        "cycle_seconds": 594,
        "counts": '{"folded": 49, "held": 60}',
        "held": '[{"id": "63d66213", "slug": "s", "class": "at_cap"}]',
    }
    row.update(overrides)
    return row


@pytest.fixture(scope="module")
def migrated() -> Iterator[Engine]:
    """A database at this revision, reached from its parent."""
    with ephemeral_database(admin_database_url(), "foldhist01_test") as (engine, url):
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
    tables = [s for s, _ in statements if s.startswith("CREATE TABLE")]
    assert [s.split(" (")[0] for s in tables] == [
        f"CREATE TABLE IF NOT EXISTS coord.{_HISTORY}",
        f"CREATE TABLE IF NOT EXISTS coord.{_CYCLES}",
    ]
    indexes = [(s, c) for s, c in statements if "INDEX" in s.split("(")[0]]
    assert len(indexes) == len(_INDEXES)
    for statement, call in indexes:
        assert statement.startswith("CREATE INDEX CONCURRENTLY IF NOT EXISTS ")
        assert call.in_autocommit_block, statement
    assert all(s.startswith(("CREATE ", "COMMENT ON TABLE ")) for s, _ in statements)


@_needs_postgres
@pytest.mark.parametrize("table", [_HISTORY, _CYCLES])
def test_table_has_its_columns_constraints_and_comment(
    migrated: Engine, table: str
) -> None:
    with migrated.connect() as conn:
        columns = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :table
                """
            ),
            {"table": table},
        ).all()
        array_types = conn.execute(
            text(
                """
                SELECT DISTINCT udt_name
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :table
                   AND data_type = 'ARRAY'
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

    assert {name: (dtype, null) for name, dtype, null in columns} == _COLUMNS[table]
    assert [udt for (udt,) in array_types] == ["_text"]
    assert {name: kind for name, kind, _ in constraints} == _CONSTRAINTS[table]
    assert [d for _, kind, d in constraints if kind == "p"] == [_PRIMARY_KEYS[table]]
    assert "NEVER SWEPT" in comment and _PLAN in comment


@_needs_postgres
@pytest.mark.parametrize("name", sorted(_INDEXES))
def test_index_has_its_shape_and_is_valid(migrated: Engine, name: str) -> None:
    with migrated.connect() as conn:
        definition, valid = conn.execute(
            text(
                """
                SELECT pg_get_indexdef(indexrelid), indisvalid
                  FROM pg_index
                 WHERE indexrelid = CAST(:name AS regclass)
                """
            ),
            {"name": f"coord.{name}"},
        ).one()
    assert definition.endswith(_INDEXES[name]), definition
    assert valid is True, "the CONCURRENTLY build left an INVALID index"


@_needs_postgres
@pytest.mark.parametrize(
    ("table", "row"),
    [
        pytest.param(_HISTORY, _head(), id="fold"),
        pytest.param(
            _HISTORY,
            _head(
                role="open",
                supersedes=None,
                prior_found=None,
                prior_recurrence_count=None,
                count_delta=None,
            ),
            id="open",
        ),
        pytest.param(_HISTORY, _head(role="retraction"), id="retraction"),
        pytest.param(
            _HISTORY,
            _head(role="retraction", supersedes=None),
            id="retraction-superseding-nothing",
        ),
        pytest.param(
            _HISTORY,
            _head(recurrence_count=2, prior_recurrence_count=5, count_delta=-3),
            id="negative-delta",
        ),
        pytest.param(
            _HISTORY,
            _head(
                slug=None,
                prior_found=False,
                recurrence_count=None,
                prior_recurrence_count=None,
                count_delta=None,
                evidence_n=None,
                adjacent_n=None,
                evidence_added=None,
                evidence_removed=None,
                body_bytes=None,
                folded_by=None,
            ),
            id="nothing-parsed",
        ),
        pytest.param(_HISTORY, _head(folded_by="x" * 128), id="128-byte-stamp"),
        pytest.param(_HISTORY, _head(written_by="backfill"), id="head-backfill"),
        pytest.param(_CYCLES, _cycle(), id="cycle"),
        pytest.param(_CYCLES, _cycle(written_by="backfill"), id="cycle-backfill"),
        pytest.param(
            _CYCLES,
            _cycle(cycle_number=None, counts=None, held=None, cycle_seconds=None),
            id="malformed-journal-still-gets-a-row",
        ),
        # Finding c0a28b3f (2026-12-18) is a real journal of this shape.
        pytest.param(_CYCLES, _cycle(cycle_seconds=-594), id="negative-seconds"),
    ],
)
def test_a_row_the_writers_need_is_accepted(
    migrated: Engine, table: str, row: dict[str, object]
) -> None:
    _insert(migrated, table, row)


@_needs_postgres
@pytest.mark.parametrize(
    ("table", "row", "constraint"),
    [
        (_HISTORY, _head(role="other"), "ck_dossier_head_history_role"),
        (_HISTORY, _head(written_by="hand"), "ck_dossier_head_history_written_by"),
        (
            _HISTORY,
            _head(role="open"),
            "ck_dossier_head_history_open_supersedes_nothing",
        ),
        (
            _HISTORY,
            _head(supersedes=None),
            "ck_dossier_head_history_fold_supersedes",
        ),
        (
            _HISTORY,
            _head(recurrence_count=None),
            "ck_dossier_head_history_count_delta_sides",
        ),
        (
            _HISTORY,
            _head(prior_recurrence_count=None),
            "ck_dossier_head_history_count_delta_sides",
        ),
        *(
            (_HISTORY, _head(**{column: -1}), "ck_dossier_head_history_non_negative")
            for column in (
                "recurrence_count",
                "prior_recurrence_count",
                "evidence_n",
                "adjacent_n",
                "body_bytes",
            )
        ),
        (
            _HISTORY,
            _head(folded_by="x" * 129),
            "ck_dossier_head_history_folded_by_size",
        ),
        # Bytes, not characters: 65 two-byte characters are 130 bytes.
        (
            _HISTORY,
            _head(folded_by="é" * 65),
            "ck_dossier_head_history_folded_by_size",
        ),
        (_CYCLES, _cycle(written_by="hand"), "ck_findings_steward_cycles_written_by"),
        (_CYCLES, _cycle(cycle_number=-1), "ck_findings_steward_cycles_cycle_number"),
        (_CYCLES, _cycle(counts="[1]"), "ck_findings_steward_cycles_counts_object"),
        # JSON null is not SQL NULL.
        (_CYCLES, _cycle(counts="null"), "ck_findings_steward_cycles_counts_object"),
        (_CYCLES, _cycle(held="{}"), "ck_findings_steward_cycles_held_array"),
    ],
)
def test_a_violating_row_is_refused_by_its_constraint(
    migrated: Engine, table: str, row: dict[str, object], constraint: str
) -> None:
    with pytest.raises(IntegrityError) as refused:
        _insert(migrated, table, row)
    assert f'"{constraint}"' in str(refused.value.orig)


@_needs_postgres
@pytest.mark.parametrize(
    ("table", "row", "id_column"),
    [(_HISTORY, _head(), "finding_id"), (_CYCLES, _cycle(), "journal_finding_id")],
)
def test_primary_key_and_defaults(
    migrated: Engine, table: str, row: dict[str, object], id_column: str
) -> None:
    _insert(migrated, table, row)
    with pytest.raises(IntegrityError) as refused:
        _insert(migrated, table, row)
    assert f'"{table}_pkey"' in str(refused.value.orig)
    # Tenant-qualified: the same finding id under another tenant is a new row.
    _insert(migrated, table, {**row, "tenant_id": uuid.uuid4()})

    empty = "resource_keys" if table == _HISTORY else "parse_problems"
    with migrated.connect() as conn:
        recorded, default_array = conn.execute(
            text(
                f"SELECT recorded_at IS NOT NULL, {empty} FROM coord.{table} "
                f"WHERE tenant_id = :tid AND {id_column} = :fid"
            ),
            {"tid": row["tenant_id"], "fid": row[id_column]},
        ).one()
    assert recorded is True
    assert default_array == []


@_needs_postgres
def test_downgrade_drops_both_tables_and_a_second_upgrade_succeeds() -> None:
    root = backend_root()
    with ephemeral_database(admin_database_url(), "foldhist01_down") as (engine, url):
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert all(table_exists(engine, "coord", t) for t in _COLUMNS)

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not any(table_exists(engine, "coord", t) for t in _COLUMNS)
        assert not any(index_exists(engine, i) for i in _INDEXES)

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert all(table_exists(engine, "coord", t) for t in _COLUMNS)
        assert all(index_exists(engine, i) for i in _INDEXES)
