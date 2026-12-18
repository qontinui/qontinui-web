"""Schema + round-trip test for the ``coord_test_selection_02`` revision.

Phase 6.0 of plan ``2026-11-07-coord-shadow-test-selector-and-its-assessment``
(plan D) creates ``coord.test_selection_inputs``, ``coord.test_selection_core_sets``
and the partial UNIQUE ``uq_test_selection_decisions_shadow`` on plan C's
``coord.test_selection_decisions``. The contract a passing ``upgrade`` does not
show:

1. **Names, types and nullability are a cross-repo interface** -- coord writes
   these columns and degrades on 42703, so a misspelled column is
   indistinguishable from one that has not shipped.
2. **The shadow UNIQUE is the selector worker's conflict target**: a second
   identical ``coord_selector`` row (NULL ``proposal_id`` included) is refused
   at the named index, while a ``ci_annotation`` row on the same sha is not
   touched by it.
3. **Inputs die with their decision** (``ON DELETE CASCADE``).
4. **The jsonb shape CHECKs** refuse a non-array ``df_paths`` / ``rungs`` and a
   non-object ``members``; the core-set digest and sha CHECKs refuse uppercase.
5. **Every column carries its COMMENT**, read back from the database.
6. **Up -> down -> up** leaves nothing behind.

Substrate comes from ``_alembic_harness``; a skip proves nothing -- point
``DATABASE_URL`` (which ``_alembic_harness.admin_database_url`` reads) at a live
pgvector instance. The row tests share ONE upgraded database; only the round
trip builds its own.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    column_comment,
    comment_body_from_source,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    index_exists,
    index_state,
    invalidate_index,
    is_superuser,
    run_alembic,
    scalar,
    table_exists,
    upgrade_execute_calls,
)

_REVISION_ID = "coord_test_selection_02"
_PARENT_REVISION_ID = "dev_action_03_stats_tenant_key"
_REVISION_FILENAME = "coord_test_selection_02_shadow_inputs.py"
_INPUTS = "test_selection_inputs"
_CORE_SETS = "test_selection_core_sets"
_DECISIONS = "test_selection_decisions"

# (column, information_schema.data_type, is_nullable, has_default)
_EXPECTED_INPUTS: tuple[tuple[str, str, str, bool], ...] = (
    ("decision_id", "bigint", "NO", False),
    ("tenant_id", "uuid", "NO", False),
    ("head_branch", "text", "YES", False),
    ("df_paths", "jsonb", "NO", True),
    ("trigger_hits", "ARRAY", "NO", True),
    ("env_class_job", "text", "YES", False),
    ("env_class_map", "text", "YES", False),
    ("deferred_groups", "ARRAY", "NO", True),
    ("rungs", "jsonb", "NO", True),
    ("scanner_version", "text", "YES", False),
    ("decided_before_outcome", "boolean", "NO", False),
    ("created_at", "timestamp with time zone", "NO", True),
)

_EXPECTED_CORE_SETS: tuple[tuple[str, str, str, bool], ...] = (
    ("tenant_id", "uuid", "NO", False),
    ("pinned_digest", "text", "NO", False),
    ("scanner_version", "text", "NO", False),
    ("tree_sha", "text", "NO", False),
    ("members", "jsonb", "NO", False),
    ("created_at", "timestamp with time zone", "NO", True),
)

_INPUTS_INDEX = "idx_test_selection_inputs_tenant_created"
_SHADOW_INDEX = "uq_test_selection_decisions_shadow"
_INDEXES = (_INPUTS_INDEX, _SHADOW_INDEX)

_CREATE_INDEX = re.compile(r"\bCREATE\s+(UNIQUE\s+)?INDEX\b", re.IGNORECASE)

_SHA = "a" * 40
_DIGEST = "b" * 64
_TENANT = "c231d9da-0ca8-4fe4-bd81-0e3d6c20339a"


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _expected_comment(table: str, column: str) -> str:
    return comment_body_from_source(_revision_source(), f"coord.{table}.{column}")


# ---------------------------------------------------------------------------
# Guards -- no database, so these never skip.
# ---------------------------------------------------------------------------


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    declared = declared_parent_revision_id(_revision_source(), _REVISION_FILENAME)
    assert declared == _PARENT_REVISION_ID, (
        f"{_REVISION_FILENAME} declares down_revision={declared!r} but this test "
        f"pins {_PARENT_REVISION_ID!r}; re-point both together"
    )


def test_every_column_carries_a_comment_in_the_revision() -> None:
    for table, expected in (
        (_INPUTS, _EXPECTED_INPUTS),
        (_CORE_SETS, _EXPECTED_CORE_SETS),
    ):
        for name, *_ in expected:
            assert _expected_comment(table, name), (
                f"coord.{table}.{name} has no COMMENT"
            )


def test_indexes_are_built_concurrently_in_an_autocommit_block() -> None:
    calls = upgrade_execute_calls(_revision_path())
    assert all(c.sql is not None for c in calls), (
        "every upgrade op.execute must be ONE static string literal "
        "(coord's migration classifier cannot read a computed statement)"
    )
    index_calls = [c for c in calls if _CREATE_INDEX.search(c.sql or "")]
    assert len(index_calls) == len(_INDEXES)
    for c in index_calls:
        assert c.in_autocommit_block, c.sql
        assert "CONCURRENTLY" in (c.sql or "").upper(), c.sql
        assert "IF NOT EXISTS" in (c.sql or "").upper(), c.sql


def test_the_downgrade_drops_the_shadow_index_concurrently() -> None:
    """The decisions table is plan C's; its index is dropped without blocking it."""
    source = _revision_source()
    downgrade = source[source.index("def downgrade()") :]
    assert "autocommit_block()" in downgrade
    assert (
        "DROP INDEX CONCURRENTLY IF EXISTS coord.uq_test_selection_decisions_shadow"
        in downgrade
    )


def test_the_fk_table_is_created_under_a_lock_timeout() -> None:
    sqls = [c.sql or "" for c in upgrade_execute_calls(_revision_path())]
    first_create = next(i for i, q in enumerate(sqls) if "CREATE TABLE" in q)
    assert "lock_timeout = '3s'" in sqls[first_create - 1], sqls[first_create - 1]
    assert "coord.test_selection_inputs" in sqls[first_create]


# ---------------------------------------------------------------------------
# Live-schema walks.
# ---------------------------------------------------------------------------


def _columns(engine: Engine, table: str) -> dict[str, tuple[str, str, object]]:
    sql = text(
        """
        SELECT column_name, data_type, is_nullable, column_default
          FROM information_schema.columns
         WHERE table_schema = 'coord' AND table_name = :t
        """
    )
    with engine.connect() as conn:
        rows = conn.execute(sql, {"t": table}).fetchall()
    return {r[0]: (r[1], r[2], r[3]) for r in rows}


def _decision(**overrides: object) -> dict[str, object]:
    """A ``coord_selector`` shadow decision that satisfies every parent CHECK:
    a mode, no ingest state, no check run, a 40-hex head sha."""
    row: dict[str, object] = {
        "tenant_id": _TENANT,
        "repo": "qontinui/qontinui-claude-config",
        "source": "coord_selector",
        "check_run_id": None,
        "job": "frontmatter (1)",
        "head_sha": _SHA,
        "ref_class": "pr_merge_ref",
        "proposal_id": None,
        "selector_version": "affected-guard-suites@0123456789ab",
        "ingest_state": None,
        "mode": "SELECTED",
        "unit": "suite",
        "decided_at": "2026-12-06T00:00:00Z",
    }
    row.update(overrides)
    return row


def _annotation(**overrides: object) -> dict[str, object]:
    """A ``ci_annotation`` row: an ingest state, a check run."""
    return _decision(
        **{
            "source": "ci_annotation",
            "check_run_id": 128171737943,
            "ingest_state": "ingested",
            "mode": "FULL",
        }
        | overrides
    )


def _insert(
    engine: Engine, table: str, row: dict[str, object], returning: str = ""
) -> object:
    cols = ", ".join(row)
    vals = ", ".join(f":{k}" for k in row)
    sql = f"INSERT INTO coord.{table} ({cols}) VALUES ({vals})"
    if returning:
        sql += f" RETURNING {returning}"
    with engine.begin() as conn:
        result = conn.execute(text(sql), row)
        return result.scalar_one() if returning else None


def _insert_decision(engine: Engine, row: dict[str, object]) -> int:
    return int(str(_insert(engine, _DECISIONS, row, returning="id")))


def _inputs(decision_id: int, **overrides: object) -> dict[str, object]:
    row: dict[str, object] = {
        "decision_id": decision_id,
        "tenant_id": _TENANT,
        "decided_before_outcome": True,
    }
    row.update(overrides)
    return row


def _insert_inputs(engine: Engine, row: dict[str, object]) -> None:
    """Insert an inputs row, casting the jsonb columns explicitly."""
    cols = ", ".join(row)
    vals = ", ".join(
        f"CAST(:{k} AS jsonb)" if k in ("df_paths", "rungs") else f":{k}" for k in row
    )
    with engine.begin() as conn:
        conn.execute(text(f"INSERT INTO coord.{_INPUTS} ({cols}) VALUES ({vals})"), row)


def _core_set(**overrides: object) -> dict[str, object]:
    row: dict[str, object] = {
        "tenant_id": _TENANT,
        "pinned_digest": _DIGEST,
        "scanner_version": "scanner@1",
        "tree_sha": _SHA,
        "members": json.dumps({"tests/test_a.py::test_x": "core"}),
    }
    row.update(overrides)
    return row


def _insert_core_set(engine: Engine, row: dict[str, object]) -> None:
    cols = ", ".join(row)
    vals = ", ".join(f"CAST(:{k} AS jsonb)" if k == "members" else f":{k}" for k in row)
    with engine.begin() as conn:
        conn.execute(
            text(f"INSERT INTO coord.{_CORE_SETS} ({cols}) VALUES ({vals})"), row
        )


def _refused_at(insert: object, constraint: str) -> None:
    """Run ``insert``, require an IntegrityError at EXACTLY ``constraint``."""
    with pytest.raises(IntegrityError) as excinfo:
        insert()  # type: ignore[operator]
    diag = getattr(excinfo.value.orig, "diag", None)
    got = getattr(diag, "constraint_name", None)
    assert got == constraint, f"refused at {got!r}, expected {constraint!r}"


def _admin_url_or_skip() -> str:
    url = admin_database_url()
    if not can_connect(url):
        pytest.skip(f"no test Postgres reachable at {url}")
    return url


@pytest.fixture(scope="module")
def shadow_db() -> Iterator[Engine]:
    """One ephemeral database upgraded to the revision, shared by the row tests.

    Each test uses its own ``job`` name, so shadow rows never collide across tests.
    """
    url = _admin_url_or_skip()
    with ephemeral_database(url, "coord_test_selection_02") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        yield engine


def test_the_column_contract_comments_and_indexes(shadow_db: Engine) -> None:
    engine = shadow_db
    for table, expected in (
        (_INPUTS, _EXPECTED_INPUTS),
        (_CORE_SETS, _EXPECTED_CORE_SETS),
    ):
        cols = _columns(engine, table)
        expected_names = {name for name, *_ in expected}
        assert set(cols) == expected_names, (
            f"{table} column set drifted: extra {set(cols) - expected_names}, "
            f"missing {expected_names - set(cols)}"
        )
        for name, data_type, nullable, has_default in expected:
            got_type, got_nullable, got_default = cols[name]
            assert got_type == data_type, f"{table}.{name} is {got_type}"
            assert got_nullable == nullable, f"{table}.{name} nullable={got_nullable}"
            assert (got_default is not None) == has_default, (table, name, got_default)
            assert column_comment(engine, table, name) == _expected_comment(
                table, name
            ), (
                table,
                name,
            )
        table_comment = scalar(
            engine, f"SELECT obj_description(to_regclass('coord.{table}'))"
        )
        assert table_comment == comment_body_from_source(
            _revision_source(), f"coord.{table}", object_kind="TABLE"
        )

    inputs = _columns(engine, _INPUTS)
    assert "'[]'::jsonb" in str(inputs["df_paths"][2]), inputs["df_paths"]
    assert "'[]'::jsonb" in str(inputs["rungs"][2]), inputs["rungs"]
    assert "'{}'::text[]" in str(inputs["trigger_hits"][2]), inputs["trigger_hits"]
    assert "'{}'::text[]" in str(inputs["deferred_groups"][2])

    pk_inputs = scalar(
        engine,
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
        "WHERE conrelid = to_regclass('coord.test_selection_inputs') AND contype = 'p'",
    )
    assert pk_inputs == "PRIMARY KEY (decision_id)", pk_inputs
    fk = scalar(
        engine,
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
        "WHERE conrelid = to_regclass('coord.test_selection_inputs') AND contype = 'f'",
    )
    assert "REFERENCES coord.test_selection_decisions(id) ON DELETE CASCADE" in str(
        fk
    ), fk
    pk_core = scalar(
        engine,
        "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
        "WHERE conrelid = to_regclass('coord.test_selection_core_sets') AND contype = 'p'",
    )
    assert pk_core == "PRIMARY KEY (tenant_id, pinned_digest)", pk_core

    for index in _INDEXES:
        assert index_exists(engine, index), f"missing index {index}"
    valid, unique, pred = index_state(engine, _INPUTS_INDEX)
    assert valid and not unique and pred == ""
    assert "(tenant_id, created_at DESC)" in index_definition(engine, _INPUTS_INDEX)

    valid, unique, pred = index_state(engine, _SHADOW_INDEX)
    assert valid and unique, (valid, unique)
    assert pred == "(source = 'coord_selector'::text)", pred
    shadow_def = index_definition(engine, _SHADOW_INDEX)
    assert "ON coord.test_selection_decisions" in shadow_def, shadow_def
    assert (
        "(repo, job, ref_class, head_sha, proposal_id, selector_version) "
        "NULLS NOT DISTINCT" in shadow_def
    ), shadow_def
    assert shadow_def.rstrip().endswith("WHERE (source = 'coord_selector'::text)"), (
        shadow_def
    )


def test_a_second_identical_shadow_row_is_refused(shadow_db: Engine) -> None:
    engine = shadow_db
    job = "shadow-dupe (1)"
    _insert_decision(engine, _decision(job=job))
    _refused_at(lambda: _insert_decision(engine, _decision(job=job)), _SHADOW_INDEX)
    # A different selector_version, or a proposal id, is a different decision.
    _insert_decision(
        engine, _decision(job=job, selector_version="affected-guard-suites@ffff")
    )
    proposal = "0b6c1a7e-6f40-4b8b-9b0e-0f6a2f3b8c11"
    _insert_decision(engine, _decision(job=job, proposal_id=proposal))
    _refused_at(
        lambda: _insert_decision(engine, _decision(job=job, proposal_id=proposal)),
        _SHADOW_INDEX,
    )


def test_a_duplicate_with_null_ref_class_and_selector_version_is_refused(
    shadow_db: Engine,
) -> None:
    """NULLS NOT DISTINCT: a NULL key column must not make every row unique."""
    engine = shadow_db
    row = {"job": "null-keys (1)", "ref_class": None, "selector_version": None}
    _insert_decision(engine, _decision(**row))
    _refused_at(lambda: _insert_decision(engine, _decision(**row)), _SHADOW_INDEX)


def _worker_insert(engine: Engine, job: str) -> list[object]:
    """The coming writer's shape: ON CONFLICT on the shadow index, DO NOTHING."""
    with engine.begin() as conn:
        return list(
            conn.execute(
                text(
                    f"""
                    INSERT INTO coord.{_DECISIONS}
                        (tenant_id, repo, source, job, head_sha, ref_class,
                         selector_version, mode, decided_at)
                    VALUES (:t, 'qontinui/qontinui-claude-config', 'coord_selector',
                            :job, :sha, 'pr_merge_ref',
                            'affected-guard-suites@0123456789ab', 'SELECTED', now())
                    ON CONFLICT (repo, job, ref_class, head_sha, proposal_id,
                                 selector_version)
                        WHERE source = 'coord_selector'
                    DO NOTHING
                    RETURNING id
                    """
                ),
                {"t": _TENANT, "job": job, "sha": _SHA},
            ).fetchall()
        )


def test_the_worker_shaped_on_conflict_inserts_nothing_on_a_duplicate(
    shadow_db: Engine,
) -> None:
    engine = shadow_db
    job = "worker-shape (1)"
    assert len(_worker_insert(engine, job)) == 1
    assert _worker_insert(engine, job) == []
    count = scalar(
        engine, f"SELECT count(*) FROM coord.{_DECISIONS} WHERE job = :job", job=job
    )
    assert int(str(count)) == 1


def test_a_ci_annotation_row_on_the_same_sha_is_unaffected(shadow_db: Engine) -> None:
    engine = shadow_db
    job = "annotation-coexists (1)"
    _insert_decision(engine, _decision(job=job))
    _insert_decision(engine, _annotation(job=job, check_run_id=900001))
    _insert_decision(engine, _annotation(job=job, check_run_id=900002))
    count = scalar(
        engine,
        f"SELECT count(*) FROM coord.{_DECISIONS} WHERE job = :job AND head_sha = :sha",
        job=job,
        sha=_SHA,
    )
    assert int(str(count)) == 3


def test_inputs_cascade_with_their_decision(shadow_db: Engine) -> None:
    engine = shadow_db
    decision_id = _insert_decision(engine, _decision(job="cascade (1)"))
    _insert_inputs(
        engine,
        _inputs(
            decision_id,
            head_branch=None,
            df_paths=json.dumps([{"path": "a.py", "status": "M", "dir_slot": 0}]),
            trigger_hits=["python"],
            deferred_groups=["slow"],
            rungs=json.dumps([{"mode": "SELECTED", "size": 10, "duration_share": 0.2}]),
            scanner_version="scanner@1",
        ),
    )
    with engine.begin() as conn:
        conn.execute(
            text(f"DELETE FROM coord.{_DECISIONS} WHERE id = :id"), {"id": decision_id}
        )
    left = scalar(
        engine,
        f"SELECT count(*) FROM coord.{_INPUTS} WHERE decision_id = :id",
        id=decision_id,
    )
    assert int(str(left)) == 0


def test_inputs_defaults_and_shape_checks(shadow_db: Engine) -> None:
    engine = shadow_db
    decision_id = _insert_decision(engine, _decision(job="defaults (1)"))
    _insert_inputs(engine, _inputs(decision_id))
    with engine.connect() as conn:
        row = conn.execute(
            text(
                f"SELECT df_paths, trigger_hits, deferred_groups, rungs "
                f"FROM coord.{_INPUTS} WHERE decision_id = :id"
            ),
            {"id": decision_id},
        ).one()
    assert tuple(row) == ([], [], [], [])

    other = _insert_decision(engine, _decision(job="shape (1)"))
    _refused_at(
        lambda: _insert_inputs(
            engine, _inputs(other, df_paths=json.dumps({"path": "a"}))
        ),
        "ck_test_selection_inputs_df_paths_array",
    )
    _refused_at(
        lambda: _insert_inputs(engine, _inputs(other, rungs=json.dumps("x"))),
        "ck_test_selection_inputs_rungs_array",
    )
    _refused_at(
        lambda: _insert_inputs(engine, _inputs(999_999_999)),
        "test_selection_inputs_decision_id_fkey",
    )


def test_core_sets_are_content_addressed_and_checked(shadow_db: Engine) -> None:
    engine = shadow_db
    _insert_core_set(engine, _core_set())
    _refused_at(
        lambda: _insert_core_set(engine, _core_set()), "pk_test_selection_core_sets"
    )
    _refused_at(
        lambda: _insert_core_set(engine, _core_set(pinned_digest="B" * 64)),
        "ck_test_selection_core_sets_pinned_digest",
    )
    _refused_at(
        lambda: _insert_core_set(
            engine, _core_set(pinned_digest="c" * 64, tree_sha="A" * 40)
        ),
        "ck_test_selection_core_sets_tree_sha",
    )
    _refused_at(
        lambda: _insert_core_set(
            engine, _core_set(pinned_digest="d" * 64, members=json.dumps(["x"]))
        ),
        "ck_test_selection_core_sets_members_object",
    )


def test_downgrade_then_reupgrade() -> None:
    url = _admin_url_or_skip()
    with ephemeral_database(url, "coord_test_selection_02_rt") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert table_exists(engine, "coord", _INPUTS)
        assert table_exists(engine, "coord", _CORE_SETS)
        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "coord", _INPUTS)
        assert not table_exists(engine, "coord", _CORE_SETS)
        assert table_exists(engine, "coord", _DECISIONS)
        for index in _INDEXES:
            assert not index_exists(engine, index), f"{index} survived the downgrade"
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        for index in _INDEXES:
            assert index_exists(engine, index), f"{index} missing after re-upgrade"
        # Re-run upgrade() over objects that already exist: stamp back to the
        # parent so alembic actually executes the body. IF NOT EXISTS makes it
        # a no-op rather than a DuplicateTable / DuplicateObject.
        run_alembic(backend_root(), db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        for index in _INDEXES:
            assert index_state(engine, index)[0], f"{index} invalid after re-run"
        decision_id = _insert_decision(engine, _decision(job="roundtrip (1)"))
        _insert_inputs(engine, _inputs(decision_id))
        _insert_core_set(engine, _core_set())


@pytest.mark.parametrize(
    ("index", "table"),
    [(_SHADOW_INDEX, _DECISIONS), (_INPUTS_INDEX, _INPUTS)],
)
def test_an_invalid_leftover_index_is_refused_with_a_non_blocking_recovery(
    index: str, table: str
) -> None:
    """A killed CONCURRENTLY build's INVALID index is refused, never skipped."""
    url = _admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(url, "coord_test_selection_02_inv") as (engine, db_url):
        if not is_superuser(engine):
            pytest.skip("marking an index INVALID writes pg_index: needs superuser")
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        invalidate_index(engine, index)
        assert index_state(engine, index)[0] is False
        run_alembic(root, db_url, "stamp", _PARENT_REVISION_ID)
        proc = run_alembic(root, db_url, "upgrade", _REVISION_ID, expect_success=False)
        assert proc.returncode != 0
        assert f"coord.{index} is INVALID after CREATE INDEX CONCURRENTLY" in (
            proc.stderr
        ), proc.stderr
        assert f"coord.{table}" in proc.stderr, proc.stderr
        assert f"DROP INDEX CONCURRENTLY coord.{index}" in proc.stderr, proc.stderr
        # The recovery the message names works.
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            conn.execute(text(f"DROP INDEX CONCURRENTLY coord.{index}"))
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert index_state(engine, index)[0] is True
