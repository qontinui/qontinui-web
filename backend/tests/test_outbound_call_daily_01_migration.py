"""Behaviour test for the ``outbound_call_daily_01`` revision.

Pins the contract coord's daily outbound-call fold and its read will rely on
(plan
``2026-12-24-coord-keeps-daily-github-call-counts-per-template-across-replicas``
Phase 1):

1. **Shape**: the exact columns, constraints and indexes of both tables, by
   name and definition, and the table comments. All gone after downgrade.
2. **One row per key and day**: a duplicate key is refused by the constraint
   coord names as its ``ON CONFLICT`` target; every one of the ten key columns
   separates rows and refuses NULL; a zero count is refused.
3. **Coverage**: a process that was present and never folded is a legal row.
4. **The exactly-once guard**: the guarded upsert affects one row for a new
   sequence and none for a repeated or older one.
5. **Re-running is harmless**, and downgrade leaves neighbouring tables alone.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable.
"""

from __future__ import annotations

import pytest
from sqlalchemy import TextClause, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
    table_exists,
)

_REVISION_ID = "outbound_call_daily_01"
_REVISION_FILENAME = "outbound_call_daily_01_daily_counts_and_coverage.py"


def _parent_revision_id() -> str:
    """Parse this revision's own ``down_revision`` at runtime (it gets re-pointed)."""
    source = (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    )
    return declared_parent_revision_id(source, _REVISION_FILENAME)


_PARENT_REVISION_ID = _parent_revision_id()

_DAILY = "outbound_call_daily"
_COVERAGE = "outbound_call_coverage"
_TIMESTAMPTZ = "timestamp with time zone"

# table -> column -> (data_type, is_nullable, column_default)
_EXPECTED_COLUMNS: dict[str, dict[str, tuple[str, str, str | None]]] = {
    _DAILY: {
        "id": ("bigint", "NO", None),
        "dependency": ("text", "NO", None),
        "day": ("date", "NO", None),
        "installation_id": ("text", "NO", None),
        "resource": ("text", "NO", None),
        "template": ("text", "NO", None),
        "method": ("text", "NO", None),
        "class": ("text", "NO", None),
        "outcome": ("text", "NO", None),
        "cache_mode": ("text", "NO", None),
        "caller": ("text", "NO", None),
        "call_count": ("bigint", "NO", None),
        "first_observed_at": (_TIMESTAMPTZ, "NO", None),
        "last_observed_at": (_TIMESTAMPTZ, "NO", None),
    },
    _COVERAGE: {
        "id": ("bigint", "NO", None),
        "dependency": ("text", "NO", None),
        "replica_id": ("uuid", "NO", None),
        "day": ("date", "NO", None),
        "process_started_at": (_TIMESTAMPTZ, "NO", None),
        "present_from": (_TIMESTAMPTZ, "YES", None),
        "present_until": (_TIMESTAMPTZ, "YES", None),
        "first_fold_at": (_TIMESTAMPTZ, "YES", None),
        "last_fold_at": (_TIMESTAMPTZ, "YES", None),
        "carried_from": (_TIMESTAMPTZ, "YES", None),
        "fold_seq": ("bigint", "NO", "0"),
        "fold_count": ("bigint", "NO", "0"),
        "calls_dropped": ("bigint", "NO", "0"),
    },
}

_KEY_COLUMNS = (
    "dependency, day, installation_id, resource, template, "
    "method, class, outcome, cache_mode, caller"
)

_EXPECTED_CONSTRAINTS: dict[str, dict[str, tuple[str, str]]] = {
    _DAILY: {
        "outbound_call_daily_pkey": ("p", "PRIMARY KEY (id)"),
        "outbound_call_daily_key_uq": ("u", f"UNIQUE ({_KEY_COLUMNS})"),
        "ck_outbound_call_daily_call_count_pos": ("c", "CHECK ((call_count > 0))"),
    },
    _COVERAGE: {
        "outbound_call_coverage_pkey": ("p", "PRIMARY KEY (id)"),
        "outbound_call_coverage_replica_day_uq": (
            "u",
            "UNIQUE (dependency, replica_id, day)",
        ),
        "ck_outbound_call_coverage_fold_seq_nonneg": ("c", "CHECK ((fold_seq >= 0))"),
    },
}

_EXPECTED_INDEXES: dict[str, dict[str, str]] = {
    _DAILY: {
        "outbound_call_daily_pkey": (
            "CREATE UNIQUE INDEX outbound_call_daily_pkey "
            "ON coord.outbound_call_daily USING btree (id)"
        ),
        "outbound_call_daily_key_uq": (
            "CREATE UNIQUE INDEX outbound_call_daily_key_uq "
            f"ON coord.outbound_call_daily USING btree ({_KEY_COLUMNS})"
        ),
        "idx_outbound_call_daily_day": (
            "CREATE INDEX idx_outbound_call_daily_day "
            "ON coord.outbound_call_daily USING btree (day)"
        ),
    },
    _COVERAGE: {
        "outbound_call_coverage_pkey": (
            "CREATE UNIQUE INDEX outbound_call_coverage_pkey "
            "ON coord.outbound_call_coverage USING btree (id)"
        ),
        "outbound_call_coverage_replica_day_uq": (
            "CREATE UNIQUE INDEX outbound_call_coverage_replica_day_uq "
            "ON coord.outbound_call_coverage USING btree (dependency, replica_id, day)"
        ),
        "idx_outbound_call_coverage_day": (
            "CREATE INDEX idx_outbound_call_coverage_day "
            "ON coord.outbound_call_coverage USING btree (day)"
        ),
    },
}

_INSERT_DAILY = text(
    """
    INSERT INTO coord.outbound_call_daily
        (dependency, day, installation_id, resource, template, method, class,
         outcome, cache_mode, caller, call_count, first_observed_at,
         last_observed_at)
    VALUES (:dependency, :day, :installation_id, :resource, :template, :method,
            :class, :outcome, :cache_mode, :caller, :call_count,
            :first_observed_at, :last_observed_at)
    """
)

# The increment a fold applies, naming the constraint coord names.
_ADD_DAILY = text(
    """
    INSERT INTO coord.outbound_call_daily AS cur
        (dependency, day, installation_id, resource, template, method, class,
         outcome, cache_mode, caller, call_count, first_observed_at,
         last_observed_at)
    VALUES (:dependency, :day, :installation_id, :resource, :template, :method,
            :class, :outcome, :cache_mode, :caller, :call_count,
            :first_observed_at, :last_observed_at)
    ON CONFLICT ON CONSTRAINT outbound_call_daily_key_uq
    DO UPDATE SET call_count = cur.call_count + EXCLUDED.call_count
    """
)

# A roster copy: the process is present and has not folded.
_INSERT_PRESENT = text(
    """
    INSERT INTO coord.outbound_call_coverage
        (dependency, replica_id, day, process_started_at, present_from,
         present_until)
    VALUES (:dependency, :replica_id, :day, :at, :at, :at)
    """
)

# The plan's D1 guard: the first statement of every fold transaction.
_GUARD = text(
    """
    INSERT INTO coord.outbound_call_coverage AS cur
        (dependency, replica_id, day, process_started_at, first_fold_at,
         last_fold_at, fold_seq, fold_count)
    VALUES (:dependency, :replica_id, :day, :at, :at, :at, :fold_seq, 1)
    ON CONFLICT ON CONSTRAINT outbound_call_coverage_replica_day_uq
    DO UPDATE SET
        fold_seq = EXCLUDED.fold_seq,
        fold_count = cur.fold_count + 1,
        first_fold_at = COALESCE(cur.first_fold_at, EXCLUDED.first_fold_at),
        last_fold_at = EXCLUDED.last_fold_at
    WHERE cur.fold_seq < EXCLUDED.fold_seq
    """
)

# Every row this test writes carries this dependency (or the variant the key
# test derives from it), and every read is scoped to it.
_DEP = "github-ocd01-test"
_REPLICA_A = "00000000-0000-4000-8000-00000000000a"
_REPLICA_B = "00000000-0000-4000-8000-00000000000b"


def _call(**overrides: object) -> dict[str, object]:
    params: dict[str, object] = {
        "dependency": _DEP,
        "day": "2026-12-24",
        "installation_id": "134903706",
        "resource": "core",
        "template": "/repos/o/r/pulls/{n}",
        "method": "GET",
        "class": "rest_read",
        "outcome": "ok",
        "cache_mode": "none",
        "caller": "test::caller",
        "call_count": 3,
        "first_observed_at": "2026-12-24T10:00:00+00:00",
        "last_observed_at": "2026-12-24T10:01:00+00:00",
    }
    params.update(overrides)
    return params


def _fold(**overrides: object) -> dict[str, object]:
    params: dict[str, object] = {
        "dependency": _DEP,
        "replica_id": _REPLICA_A,
        "day": "2026-12-24",
        "at": "2026-12-24T10:01:00+00:00",
        "fold_seq": 1,
    }
    params.update(overrides)
    return params


def _columns(engine: Engine, table: str) -> dict[str, tuple[str, str, str | None]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :table
                """
            ),
            {"table": table},
        ).all()
    return {name: (dtype, nullable, default) for name, dtype, nullable, default in rows}


def _constraints(engine: Engine, table: str) -> dict[str, tuple[str, str]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT conname, contype::text, pg_get_constraintdef(oid)
                  FROM pg_constraint
                 WHERE conrelid = to_regclass('coord.' || :table)
                   AND contype <> 'n'
                """
            ),
            {"table": table},
        ).all()
    return {name: (contype, definition) for name, contype, definition in rows}


def _indexes(engine: Engine, table: str) -> dict[str, str]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT indexname, indexdef
                  FROM pg_indexes
                 WHERE schemaname = 'coord' AND tablename = :table
                """
            ),
            {"table": table},
        ).all()
    return {str(name): str(definition) for name, definition in rows}


def _assert_shape(engine: Engine) -> None:
    for table in (_DAILY, _COVERAGE):
        assert _columns(engine, table) == _EXPECTED_COLUMNS[table]
        assert _constraints(engine, table) == _EXPECTED_CONSTRAINTS[table]
        assert _indexes(engine, table) == _EXPECTED_INDEXES[table]
        with engine.connect() as conn:
            comment = conn.execute(
                text("SELECT obj_description(to_regclass('coord.' || :t), 'pg_class')"),
                {"t": table},
            ).scalar_one()
            identity = conn.execute(
                text(
                    "SELECT is_identity, identity_generation "
                    "FROM information_schema.columns WHERE table_schema = 'coord' "
                    "AND table_name = :t AND column_name = 'id'"
                ),
                {"t": table},
            ).one()
        assert comment, f"coord.{table} has no comment"
        assert "increments summed over" in comment
        assert "UNKNOWN, not zero" in comment
        assert tuple(identity) == ("YES", "ALWAYS")


def _assert_absent(engine: Engine) -> None:
    for table in (_DAILY, _COVERAGE):
        assert not table_exists(engine, "coord", table), f"coord.{table} is present"
        assert _indexes(engine, table) == {}, f"coord.{table} left indexes behind"


def _coord_tables(engine: Engine) -> set[str]:
    with engine.connect() as conn:
        rows = conn.execute(
            text("SELECT tablename FROM pg_tables WHERE schemaname = 'coord'")
        ).all()
    return {str(name) for (name,) in rows}


def _exec(engine: Engine, statement: TextClause, params: dict[str, object]) -> int:
    """Run one statement in its own transaction; the rows it affected."""
    with engine.begin() as conn:
        return conn.execute(statement, params).rowcount


def _refused(
    engine: Engine,
    statement: TextClause,
    params: dict[str, object],
    constraint: str | None,
) -> None:
    """The insert is refused, and by the named constraint (None = a NOT NULL)."""
    with pytest.raises(IntegrityError) as refusal, engine.begin() as conn:
        conn.execute(statement, params)
    diag = getattr(refusal.value.orig, "diag", None)
    if constraint is None:
        assert getattr(diag, "sqlstate", None) == "23502", "expected a NOT NULL refusal"
        return
    refused_by = getattr(diag, "constraint_name", None)
    assert refused_by == constraint, (
        f"refused by {refused_by!r}, expected {constraint!r}"
    )


def _daily_counts(engine: Engine) -> list[int]:
    """``call_count`` of every row this test wrote, ascending."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT call_count FROM coord.outbound_call_daily "
                "WHERE dependency LIKE :dep || '%' ORDER BY call_count"
            ),
            {"dep": _DEP},
        ).all()
    return [int(count) for (count,) in rows]


def _coverage(engine: Engine, replica_id: str, day: str) -> tuple[object, ...]:
    with engine.connect() as conn:
        row = conn.execute(
            text(
                "SELECT fold_seq, fold_count, calls_dropped, "
                "first_fold_at IS NULL, last_fold_at IS NULL "
                "FROM coord.outbound_call_coverage WHERE dependency = :dep "
                "AND replica_id = CAST(:replica AS uuid) AND day = CAST(:day AS date)"
            ),
            {"dep": _DEP, "replica": replica_id, "day": day},
        ).one()
    return tuple(row)


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, point DATABASE_URL at a dev Postgres "
        "before running this test."
    ),
)
def test_outbound_call_daily_01_creates_both_tables_and_enforces_their_contract() -> (
    None
):
    """Shape, key, refusals, the fold guard, re-run, reversal."""
    root = backend_root()

    with ephemeral_database(admin_database_url(), "ocdaily01_test") as (engine, url):
        # 1. Parent revision: neither table exists yet.
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        _assert_absent(engine)
        tables_before = _coord_tables(engine)

        # 2. Apply: exact columns, constraints, indexes, comments, identity.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_shape(engine)
        assert _coord_tables(engine) - tables_before == {_DAILY, _COVERAGE}

        # 3. One key on one day is one row, and increments sum into it.
        _exec(engine, _INSERT_DAILY, _call())
        _refused(engine, _INSERT_DAILY, _call(), "outbound_call_daily_key_uq")
        _exec(engine, _ADD_DAILY, _call(call_count=4))
        assert _daily_counts(engine) == [7]

        # 4. Each of the ten key columns separates rows, and none may be NULL.
        variants: dict[str, object] = {
            "dependency": f"{_DEP}-other",
            "day": "2026-12-25",
            "installation_id": "1",
            "resource": "graphql",
            "template": "/repos/o/r/issues/{n}",
            "method": "POST",
            "class": "rest_write",
            "outcome": "not_modified",
            "cache_mode": "etag",
            "caller": "test::other",
        }
        assert ", ".join(variants) == _KEY_COLUMNS
        for column, value in variants.items():
            _exec(engine, _INSERT_DAILY, _call(call_count=1, **{column: value}))
            _refused(engine, _INSERT_DAILY, _call(**{column: None}), None)
        assert _daily_counts(engine) == [1] * 10 + [7]

        # 5. No increment is no row: zero and negative counts are refused.
        for count in (0, -1):
            _refused(
                engine,
                _INSERT_DAILY,
                _call(caller="test::zero", call_count=count),
                "ck_outbound_call_daily_call_count_pos",
            )

        # 6. A process that was present and never folded is a legal row.
        present = {k: v for k, v in _fold().items() if k != "fold_seq"}
        _exec(engine, _INSERT_PRESENT, present)
        assert _coverage(engine, _REPLICA_A, "2026-12-24") == (0, 0, 0, True, True)
        _refused(
            engine,
            _INSERT_PRESENT,
            present,
            "outbound_call_coverage_replica_day_uq",
        )
        _refused(
            engine,
            _GUARD,
            _fold(day="2026-12-23", fold_seq=-1),
            "ck_outbound_call_coverage_fold_seq_nonneg",
        )

        # 7. The guard: one row for a new sequence (over the roster row, on a
        #    fresh day, for another process), none for a repeated or older one.
        assert _exec(engine, _GUARD, _fold(fold_seq=1)) == 1
        assert _exec(engine, _GUARD, _fold(fold_seq=1)) == 0
        assert _exec(engine, _GUARD, _fold(fold_seq=3)) == 1
        assert _exec(engine, _GUARD, _fold(fold_seq=2)) == 0
        assert _coverage(engine, _REPLICA_A, "2026-12-24") == (3, 2, 0, False, False)
        assert _exec(engine, _GUARD, _fold(day="2026-12-25", fold_seq=4)) == 1
        assert _exec(engine, _GUARD, _fold(day="2026-12-25", fold_seq=4)) == 0
        assert _exec(engine, _GUARD, _fold(replica_id=_REPLICA_B, fold_seq=1)) == 1

        # 8. Re-running is harmless: rewind the stamp and apply again.
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_shape(engine)
        assert _daily_counts(engine) == [1] * 10 + [7]
        assert _coverage(engine, _REPLICA_A, "2026-12-24") == (3, 2, 0, False, False)

        # 9. Downgrade drops exactly what upgrade made.
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        _assert_absent(engine)
        assert _coord_tables(engine) == tables_before

        # 10. Re-apply: the downgrade left no residue.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_shape(engine)
        assert _daily_counts(engine) == []
