"""Schema + round-trip test for the ``coord_test_coverage_maps_01`` revision.

Phase 2 of plan ``2026-11-07-coord-shadow-test-selector-and-its-assessment``
(plan D) creates ``coord.test_coverage_maps`` and adds ``recording_valid`` /
``producer_outcome`` / ``map_id`` (with a CHECK, a foreign key and the partial
UNIQUE ``uq_test_coverage_map_map_test``) to coord's live
``coord.test_coverage_map``. The contract a passing ``upgrade`` does not show:

1. **Nothing at the parent**, and names, types and nullability after it -- a
   cross-repo interface coord's Phase 4 writer degrades on (42703).
2. **The CHECK refuses an off-vocabulary outcome** at the named constraint.
3. **No rewrite of the 15 GB table**: its ``relfilenode`` is unchanged across
   the upgrade, the CHECK and the FK are ADDED ``NOT VALID`` (a relfilenode
   compare cannot see that, since a validating CHECK scans without
   rewriting), and both end ``convalidated``.
4. **The partial UNIQUE** refuses a second (``map_id``, ``test_id``) and leaves a
   legacy (NULL ``map_id``) row upserting on coord's live conflict target
   ``(repo, head_sha, test_id)``; deleting a map takes its rows.
5. **A killed CONCURRENTLY build is refused**, never skipped.
6. **Up -> down -> up** removes exactly what upgrade added, and re-applies.

Substrate comes from ``_alembic_harness``; a skip proves nothing -- point
``DATABASE_URL`` (which ``_alembic_harness.admin_database_url`` reads) at a live
pgvector instance.
"""

from __future__ import annotations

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
    collapsed_upper,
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

_REVISION_ID = "coord_test_coverage_maps_01"
_PARENT_REVISION_ID = "coord_test_results_autovac_01"
_REVISION_FILENAME = "coord_test_coverage_maps_01_map_header_and_row_validity.py"
_MAPS = "test_coverage_maps"
_ROWS = "test_coverage_map"

# (column, information_schema.data_type, is_nullable, has_default)
_EXPECTED_MAPS: tuple[tuple[str, str, str, bool], ...] = (
    ("id", "bigint", "NO", False),
    ("repo", "text", "NO", False),
    ("head_sha", "text", "NO", False),
    ("env_class", "text", "NO", False),
    ("resolution", "text", "NO", False),
    ("producer_run", "text", "NO", False),
    ("expected_rows", "integer", "NO", False),
    ("producer_digest", "text", "NO", False),
    ("persisted_rows", "integer", "YES", False),
    ("sealed_at", "timestamp with time zone", "YES", False),
    ("seal_failure", "text", "YES", False),
    ("file_universe", "ARRAY", "NO", True),
    ("tenant_id", "uuid", "NO", False),
    ("created_at", "timestamp with time zone", "NO", True),
    ("updated_at", "timestamp with time zone", "NO", True),
)

_NEW_ROW_COLUMNS: tuple[tuple[str, str], ...] = (
    ("recording_valid", "boolean"),
    ("producer_outcome", "text"),
    ("map_id", "bigint"),
)

_CHECK = "ck_test_coverage_map_producer_outcome"
_FK = "fk_test_coverage_map_map_id"
_MAP_TEST_INDEX = "uq_test_coverage_map_map_test"
_SEALED_INDEX = "idx_test_coverage_maps_repo_sealed"
_LEGACY_UNIQUE = "uq_test_coverage_map_repo_head_test"

_SHA = "a" * 40
_DIGEST = "b" * 64
_TENANT = "c231d9da-0ca8-4fe4-bd81-0e3d6c20339a"
_REPO = "qontinui/qontinui-web"


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def _revision_source() -> str:
    return _revision_path().read_text(encoding="utf-8")


def _upgrade_sqls() -> list[str]:
    return [c.sql or "" for c in upgrade_execute_calls(_revision_path())]


# ---------------------------------------------------------------------------
# Guards -- no database, so these never skip.
# ---------------------------------------------------------------------------


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    declared = declared_parent_revision_id(_revision_source(), _REVISION_FILENAME)
    assert declared == _PARENT_REVISION_ID, (
        f"{_REVISION_FILENAME} declares down_revision={declared!r} but this test "
        f"pins {_PARENT_REVISION_ID!r}; re-point both together"
    )


def test_every_upgrade_statement_is_a_static_literal() -> None:
    calls = upgrade_execute_calls(_revision_path())
    assert calls and all(c.sql is not None for c in calls), (
        "every upgrade op.execute must be ONE static string literal "
        "(coord's migration classifier cannot read a computed statement)"
    )


def test_the_check_and_the_fk_are_added_not_valid_then_validated_out_of_transaction() -> (
    None
):
    """The property relfilenode cannot see: no validating scan under ACCESS EXCLUSIVE."""
    calls = upgrade_execute_calls(_revision_path())
    for constraint in (_CHECK, _FK):
        adds = [
            c
            for c in calls
            if f"ADD CONSTRAINT {constraint.upper()}" in collapsed_upper(c.sql or "")
        ]
        assert len(adds) == 1, (constraint, len(adds))
        assert "NOT VALID" in collapsed_upper(adds[0].sql or ""), adds[0].sql
        assert not adds[0].in_autocommit_block, "the add belongs in the locked txn"
        validates = [
            c
            for c in calls
            if f"VALIDATE CONSTRAINT {constraint.upper()}"
            in collapsed_upper(c.sql or "")
        ]
        assert len(validates) == 1, (constraint, len(validates))
        assert validates[0].in_autocommit_block, validates[0].sql


def test_the_partial_index_is_built_concurrently_in_an_autocommit_block() -> None:
    calls = upgrade_execute_calls(_revision_path())
    builds = [
        c for c in calls if _MAP_TEST_INDEX.upper() in collapsed_upper(c.sql or "")
    ]
    assert len(builds) == 1
    sql = collapsed_upper(builds[0].sql or "")
    assert builds[0].in_autocommit_block, builds[0].sql
    assert "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS" in sql, sql
    # The legacy partial index is Phase 4's, built with the constraint drop.
    assert not any(
        "WHERE MAP_ID IS NULL" in collapsed_upper(q) for q in _upgrade_sqls()
    ), "the legacy (map_id IS NULL) index belongs to Phase 4's constraint swap"


def test_the_alters_run_under_a_lock_timeout() -> None:
    """The ACCESS EXCLUSIVE statements sit in the 3 s-bounded transaction; the
    VALIDATEs carry a session bound; the concurrent build carries none."""
    calls = upgrade_execute_calls(_revision_path())
    sqls = [collapsed_upper(c.sql or "") for c in calls]
    assert "LOCK_TIMEOUT = '3S'" in sqls[0] and not calls[0].in_autocommit_block
    for call, sql in zip(calls, sqls, strict=True):
        if "ADD COLUMN" in sql or "ADD CONSTRAINT" in sql:
            assert not call.in_autocommit_block, call.sql
    block = [q for c, q in zip(calls, sqls, strict=True) if c.in_autocommit_block]
    first_validate = next(i for i, q in enumerate(block) if "VALIDATE CONSTRAINT" in q)
    assert "SET LOCK_TIMEOUT = '30S'" in block[:first_validate], block
    build = next(i for i, q in enumerate(block) if "CONCURRENTLY" in q)
    assert block[build - 1] == "RESET LOCK_TIMEOUT", block


def test_the_legacy_unique_constraint_is_not_dropped() -> None:
    """coord's live UPSERT conflicts on it; Phase 4 drops it, not this revision."""
    assert _LEGACY_UNIQUE not in _revision_source().split("def upgrade()")[1]


def test_every_column_carries_a_comment_in_the_revision() -> None:
    source = _revision_source()
    for name, *_ in _EXPECTED_MAPS:
        assert comment_body_from_source(source, f"coord.{_MAPS}.{name}")
    for name, _ in _NEW_ROW_COLUMNS:
        assert comment_body_from_source(source, f"coord.{_ROWS}.{name}")
    assert "never row-wise" in comment_body_from_source(source, f"coord.{_ROWS}.map_id")


# ---------------------------------------------------------------------------
# Live-schema walks.
# ---------------------------------------------------------------------------


def _admin_url_or_skip() -> str:
    url = admin_database_url()
    if not can_connect(url):
        pytest.skip(f"no test Postgres reachable at {url}")
    return url


def _columns(engine: Engine, table: str) -> dict[str, tuple[str, str, object]]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                """
                SELECT column_name, data_type, is_nullable, column_default
                  FROM information_schema.columns
                 WHERE table_schema = 'coord' AND table_name = :t
                """
            ),
            {"t": table},
        ).fetchall()
    return {r[0]: (r[1], r[2], r[3]) for r in rows}


def _relfilenode(engine: Engine, table: str) -> int:
    return int(
        str(
            scalar(
                engine,
                f"SELECT relfilenode FROM pg_class WHERE oid = 'coord.{table}'::regclass",
            )
        )
    )


def _convalidated(engine: Engine, name: str) -> bool:
    return bool(
        scalar(
            engine,
            "SELECT convalidated FROM pg_constraint "
            "WHERE conrelid = 'coord.test_coverage_map'::regclass AND conname = :n",
            n=name,
        )
    )


def _seed_legacy_rows(engine: Engine, n: int) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO coord.test_coverage_map
                    (repo, head_sha, test_id, files_touched, provenance, tenant_id)
                SELECT :repo, :sha, 'tests/test_seed.py::t' || g, ARRAY['a.py'],
                       'seed', CAST(:t AS uuid)
                  FROM generate_series(1, :n) AS g
                """
            ),
            {"repo": _REPO, "sha": "f" * 40, "t": _TENANT, "n": n},
        )


def _insert_map(engine: Engine, **overrides: object) -> int:
    row: dict[str, object] = {
        "repo": _REPO,
        "head_sha": _SHA,
        "env_class": "os:linux;services=postgres,redis",
        "resolution": "test:test/code:file",
        "producer_run": "run-1",
        "expected_rows": 2,
        "producer_digest": _DIGEST,
        "tenant_id": _TENANT,
    }
    row.update(overrides)
    cols = ", ".join(row)
    vals = ", ".join(f":{k}" for k in row)
    with engine.begin() as conn:
        return int(
            conn.execute(
                text(
                    f"INSERT INTO coord.{_MAPS} ({cols}) VALUES ({vals}) RETURNING id"
                ),
                row,
            ).scalar_one()
        )


def _insert_row(engine: Engine, test_id: str, **overrides: object) -> None:
    row: dict[str, object] = {
        "repo": _REPO,
        "head_sha": _SHA,
        "test_id": test_id,
        "provenance": "test",
        "tenant_id": _TENANT,
    }
    row.update(overrides)
    cols = ", ".join(row)
    vals = ", ".join(f":{k}" for k in row)
    with engine.begin() as conn:
        conn.execute(text(f"INSERT INTO coord.{_ROWS} ({cols}) VALUES ({vals})"), row)


def _coord_upsert(engine: Engine, test_id: str, provenance: str) -> None:
    """coord's live writer shape (test_run_effects.rs): the legacy conflict target."""
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO coord.test_coverage_map
                    (repo, head_sha, test_id, files_touched, provenance, tenant_id)
                VALUES (:repo, :sha, :test_id, ARRAY['b.py'], :p, CAST(:t AS uuid))
                ON CONFLICT (repo, head_sha, test_id) DO UPDATE SET
                    files_touched = EXCLUDED.files_touched,
                    provenance = EXCLUDED.provenance,
                    observed_at = now()
                """
            ),
            {
                "repo": _REPO,
                "sha": "e" * 40,
                "test_id": test_id,
                "p": provenance,
                "t": _TENANT,
            },
        )


def _refused_at(insert: object, constraint: str) -> None:
    with pytest.raises(IntegrityError) as excinfo:
        insert()  # type: ignore[operator]
    got = getattr(getattr(excinfo.value.orig, "diag", None), "constraint_name", None)
    assert got == constraint, f"refused at {got!r}, expected {constraint!r}"


@pytest.fixture(scope="module")
def maps_db() -> Iterator[tuple[Engine, int, int]]:
    """One database: seeded at the parent, then upgraded. Yields the engine and
    the coverage table's relfilenode before and after the upgrade."""
    url = _admin_url_or_skip()
    with ephemeral_database(url, "coord_test_coverage_maps_01") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "coord", _MAPS)
        cols = _columns(engine, _ROWS)
        for name, _ in _NEW_ROW_COLUMNS:
            assert name not in cols, f"{name} exists at the parent"
        assert not index_exists(engine, _MAP_TEST_INDEX)
        _seed_legacy_rows(engine, 10_000)
        before = _relfilenode(engine, _ROWS)
        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        yield engine, before, _relfilenode(engine, _ROWS)


def test_the_column_contract_and_comments(maps_db: tuple[Engine, int, int]) -> None:
    engine, _, _ = maps_db
    source = _revision_source()
    cols = _columns(engine, _MAPS)
    expected_names = {name for name, *_ in _EXPECTED_MAPS}
    assert set(cols) == expected_names, set(cols) ^ expected_names
    for name, data_type, nullable, has_default in _EXPECTED_MAPS:
        got_type, got_nullable, got_default = cols[name]
        assert (got_type, got_nullable) == (data_type, nullable), (name, cols[name])
        if name != "id":
            assert (got_default is not None) == has_default, (name, got_default)
        assert column_comment(engine, _MAPS, name) == comment_body_from_source(
            source, f"coord.{_MAPS}.{name}"
        ), name
    rows = _columns(engine, _ROWS)
    for name, data_type in _NEW_ROW_COLUMNS:
        assert rows[name][:2] == (data_type, "YES"), (name, rows[name])
        assert rows[name][2] is None, f"{name} carries a default"
        assert column_comment(engine, _ROWS, name) == comment_body_from_source(
            source, f"coord.{_ROWS}.{name}"
        ), name
    # Seeded rows keep NULL: UNKNOWN, never backfilled.
    assert (
        int(
            str(
                scalar(
                    engine,
                    "SELECT count(*) FROM coord.test_coverage_map "
                    "WHERE provenance = 'seed' AND (recording_valid IS NOT NULL "
                    "OR producer_outcome IS NOT NULL OR map_id IS NOT NULL)",
                )
            )
        )
        == 0
    )


def test_no_rewrite_and_both_constraints_end_validated(
    maps_db: tuple[Engine, int, int],
) -> None:
    engine, before, after = maps_db
    assert before == after, "the upgrade rewrote coord.test_coverage_map"
    assert _convalidated(engine, _CHECK)
    assert _convalidated(engine, _FK)
    fk = str(
        scalar(
            engine,
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conrelid = 'coord.test_coverage_map'::regclass AND conname = :n",
            n=_FK,
        )
    )
    assert fk.startswith("FOREIGN KEY (map_id, repo, head_sha) "), fk
    assert (
        "REFERENCES coord.test_coverage_maps(id, repo, head_sha) ON DELETE CASCADE"
        in fk
    ), fk


def test_the_indexes(maps_db: tuple[Engine, int, int]) -> None:
    engine, _, _ = maps_db
    valid, unique, pred = index_state(engine, _MAP_TEST_INDEX)
    assert valid and unique, (valid, unique)
    assert pred == "(map_id IS NOT NULL)", pred
    assert "(map_id, test_id)" in index_definition(engine, _MAP_TEST_INDEX)
    assert "(repo, sealed_at DESC)" in index_definition(engine, _SEALED_INDEX)
    assert index_exists(engine, _LEGACY_UNIQUE), "the legacy conflict target is gone"


def test_the_check_refuses_an_off_vocabulary_outcome(
    maps_db: tuple[Engine, int, int],
) -> None:
    engine, _, _ = maps_db
    for outcome in (
        "pass",
        "flaky_pass",
        "timeout",
        "fail",
        "skip",
        "env_skip_path",
        "not_run",
        "unknown",
    ):
        _insert_row(engine, f"tests/test_vocab.py::{outcome}", producer_outcome=outcome)
    _refused_at(
        lambda: _insert_row(
            engine, "tests/test_vocab.py::bad", producer_outcome="passed"
        ),
        _CHECK,
    )


def test_the_map_header_checks(maps_db: tuple[Engine, int, int]) -> None:
    engine, _, _ = maps_db
    _insert_map(engine, producer_run="hdr-ok", env_class="os:linux;services=")
    cases = {
        "ck_test_coverage_maps_env_class": {"env_class": "linux"},
        "ck_test_coverage_maps_resolution": {"resolution": "file/file"},
        "ck_test_coverage_maps_producer_digest": {"producer_digest": "B" * 64},
        "ck_test_coverage_maps_row_counts": {"expected_rows": -1},
    }
    for i, (constraint, bad) in enumerate(cases.items()):
        _refused_at(
            lambda bad=bad, i=i: _insert_map(
                engine, producer_run=f"hdr-bad-{i}", **bad
            ),
            constraint,
        )
    _refused_at(
        lambda: _insert_map(
            engine, producer_run="hdr-ok", env_class="os:linux;services="
        ),
        "uq_test_coverage_maps_repo_head_env_run",
    )


def _writer_insert(engine: Engine, map_id: int, test_id: str) -> list[object]:
    """Phase 4's writer shape: the partial index is the ON CONFLICT arbiter."""
    with engine.begin() as conn:
        return list(
            conn.execute(
                text(
                    """
                    INSERT INTO coord.test_coverage_map
                        (repo, head_sha, test_id, provenance, tenant_id, map_id)
                    VALUES (:repo, :sha, :test_id, 'test', CAST(:t AS uuid), :m)
                    ON CONFLICT (map_id, test_id) WHERE map_id IS NOT NULL
                    DO NOTHING
                    RETURNING id
                    """
                ),
                {
                    "repo": _REPO,
                    "sha": _SHA,
                    "test_id": test_id,
                    "t": _TENANT,
                    "m": map_id,
                },
            ).fetchall()
        )


def test_a_duplicate_map_test_is_refused_and_a_map_delete_takes_its_rows(
    maps_db: tuple[Engine, int, int],
) -> None:
    engine, _, _ = maps_db
    map_id = _insert_map(engine, producer_run="dupe")
    # The partial index is what an ON CONFLICT (map_id, test_id) infers.
    assert len(_writer_insert(engine, map_id, "tests/test_dupe.py::x")) == 1
    assert _writer_insert(engine, map_id, "tests/test_dupe.py::x") == []
    # A plain duplicate is refused (the legacy constraint covers the same
    # columns until Phase 4 drops it, so either may report it first).
    with pytest.raises(IntegrityError) as excinfo:
        _insert_row(engine, "tests/test_dupe.py::x", map_id=map_id)
    got = getattr(getattr(excinfo.value.orig, "diag", None), "constraint_name", None)
    assert got in {_MAP_TEST_INDEX, _LEGACY_UNIQUE}, got
    # A row attaches only to a map of its own repo and commit.
    _refused_at(
        lambda: _insert_row(
            engine, "tests/test_dupe.py::y", head_sha="2" * 40, map_id=map_id
        ),
        _FK,
    )
    _refused_at(
        lambda: _insert_row(engine, "tests/test_dupe.py::z", map_id=999_999_999), _FK
    )
    _insert_row(engine, "tests/test_dupe.py::w", map_id=map_id)
    with engine.begin() as conn:
        conn.execute(text(f"DELETE FROM coord.{_MAPS} WHERE id = :id"), {"id": map_id})
    left = scalar(
        engine,
        "SELECT count(*) FROM coord.test_coverage_map WHERE map_id = :id",
        id=map_id,
    )
    assert int(str(left)) == 0


def test_a_legacy_row_still_upserts_on_coords_live_conflict_target(
    maps_db: tuple[Engine, int, int],
) -> None:
    engine, _, _ = maps_db
    _coord_upsert(engine, "tests/test_legacy.py::x", "first")
    _coord_upsert(engine, "tests/test_legacy.py::x", "second")
    rows = scalar(
        engine,
        "SELECT string_agg(provenance, ',') FROM coord.test_coverage_map "
        "WHERE test_id = 'tests/test_legacy.py::x'",
    )
    assert rows == "second", rows


def test_downgrade_then_reupgrade() -> None:
    url = _admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(url, "coord_test_coverage_maps_01_rt") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", _PARENT_REVISION_ID)
        parent_cols = set(_columns(engine, _ROWS))
        parent_constraints = scalar(
            engine,
            "SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint "
            "WHERE conrelid = 'coord.test_coverage_map'::regclass",
        )
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        run_alembic(root, db_url, "downgrade", _PARENT_REVISION_ID)
        assert not table_exists(engine, "coord", _MAPS)
        assert set(_columns(engine, _ROWS)) == parent_cols
        assert (
            scalar(
                engine,
                "SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint "
                "WHERE conrelid = 'coord.test_coverage_map'::regclass",
            )
            == parent_constraints
        )
        assert not index_exists(engine, _MAP_TEST_INDEX)
        assert index_exists(engine, _LEGACY_UNIQUE)
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        # Re-run upgrade() over objects that already exist: every step is guarded.
        run_alembic(root, db_url, "stamp", _PARENT_REVISION_ID)
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert index_state(engine, _MAP_TEST_INDEX)[0]
        assert _convalidated(engine, _CHECK) and _convalidated(engine, _FK)


def test_an_invalid_leftover_index_is_refused_with_a_non_blocking_recovery() -> None:
    url = _admin_url_or_skip()
    root = backend_root()
    with ephemeral_database(url, "coord_test_coverage_maps_01_inv") as (engine, db_url):
        if not is_superuser(engine):
            pytest.skip("marking an index INVALID writes pg_index: needs superuser")
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        invalidate_index(engine, _MAP_TEST_INDEX)
        run_alembic(root, db_url, "stamp", _PARENT_REVISION_ID)
        proc = run_alembic(root, db_url, "upgrade", _REVISION_ID, expect_success=False)
        assert (
            f"coord.{_MAP_TEST_INDEX} is INVALID after CREATE INDEX CONCURRENTLY"
            in (proc.stderr)
        ), proc.stderr
        assert f"DROP INDEX CONCURRENTLY coord.{_MAP_TEST_INDEX}" in proc.stderr
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            conn.execute(text(f"DROP INDEX CONCURRENTLY coord.{_MAP_TEST_INDEX}"))
        run_alembic(root, db_url, "upgrade", _REVISION_ID)
        assert index_state(engine, _MAP_TEST_INDEX)[0]


def test_regex_guard_module_constants_are_used() -> None:
    """_CHECK names the constraint the revision really adds (catches a rename)."""
    assert re.search(rf"ADD CONSTRAINT {_CHECK}\b", _revision_source())
    assert re.search(rf"ADD CONSTRAINT {_FK}\b", _revision_source())
