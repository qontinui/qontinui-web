"""Behaviour test for the ``warm_swept_01_sessions_warm_swept_at`` revision.

Phase 5 of plan
``2026-11-08-coord-warm-retention-prune-seq-scans-session-output-every-five-minutes``.
The revision adds ``coord.sessions.warm_swept_at TIMESTAMPTZ NULL`` and::

    CREATE INDEX CONCURRENTLY idx_sessions_closed_warm_unswept
    ON coord.sessions (closed_at)
    WHERE state = 'closed'
      AND (warm_swept_at IS NULL OR warm_swept_at < closed_at)

What is asserted
================

1. Neither object exists at the parent revision; pre-existing sessions survive
   the upgrade with a NULL mark (no backfill: NULL is "not yet swept").
2. The column is a nullable ``timestamp with time zone`` with no default.
3. The index is VALID, non-unique, keyed on ``closed_at``, and carries both
   predicate terms.
4. **coord's capped candidate read rides it** — the exact predicate shape of
   the retention prune's unswept batch (``... ORDER BY closed_at LIMIT n``).
5. **The predicate means what coord relies on:** a swept session leaves the
   candidate set, and a session re-closed after its sweep (``closed_at`` newer
   than the mark) re-enters it.
6. Downgrade removes the index and the column and keeps every session; a
   second upgrade re-applies cleanly.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. A skip proves nothing.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    column_info,
    ephemeral_database,
    index_definition,
    index_exists,
    index_state,
    invalidate_index,
    is_superuser,
    run_alembic,
    scalar,
    upgrade_execute_calls,
)

_REVISION_ID = "warm_swept_01_sessions_warm_swept_at"
_PARENT_REVISION_ID = "lifecycle_02_session_message_leases_tenant_fk"
_INDEX_NAME = "idx_sessions_closed_warm_unswept"

_NOW = datetime(2026, 11, 30, 12, 0, tzinfo=UTC)
_CUTOFF = _NOW - timedelta(days=7)

# coord's unswept-batch predicate, spelled as coord spells it.
_CANDIDATES = """
    SELECT s.id FROM coord.sessions s
     WHERE s.state = 'closed'
       AND s.closed_at IS NOT NULL
       AND s.closed_at < :cutoff
       AND (s.warm_swept_at IS NULL OR s.warm_swept_at < s.closed_at)
     ORDER BY s.closed_at
     LIMIT 2000
"""


def _exec(engine: Engine, sql: str, params: dict[str, object] | None = None) -> None:
    with engine.begin() as conn:
        conn.execute(text(sql), params or {})


def _seed(engine: Engine, sessions: int) -> uuid.UUID:
    """A tenant + device + ``sessions`` aged closed sessions + some active ones."""
    tenant, device = uuid.uuid4(), uuid.uuid4()
    _exec(
        engine,
        "INSERT INTO coord.tenants (tenant_id, slug, display_name) "
        "VALUES (:t, :slug, 'warm_swept_01 test tenant')",
        {"t": tenant, "slug": f"warmswept01-{tenant.hex[:8]}"},
    )
    _exec(
        engine,
        "INSERT INTO coord.devices (device_id, name, hostname, tenant_id) "
        "VALUES (:d, 'warmswept01', 'warmswept01.test', :t)",
        {"d": device, "t": tenant},
    )
    _exec(
        engine,
        """
        INSERT INTO coord.sessions
            (id, tenant_id, device_id, session_kind, intent, state, closed_at)
        SELECT gen_random_uuid(), :t, :d, 'terminal_claude', '{}'::jsonb,
               'closed', CAST(:cutoff AS timestamptz) - g * interval '1 minute'
          FROM generate_series(1, :n) AS g
        """,
        {"t": tenant, "d": device, "cutoff": _CUTOFF, "n": sessions},
    )
    _exec(
        engine,
        """
        INSERT INTO coord.sessions
            (id, tenant_id, device_id, session_kind, intent)
        SELECT gen_random_uuid(), :t, :d, 'terminal_claude', '{}'::jsonb
          FROM generate_series(1, :n)
        """,
        {"t": tenant, "d": device, "n": sessions},
    )
    return tenant


def _candidates(engine: Engine) -> set[uuid.UUID]:
    with engine.connect() as conn:
        return {r[0] for r in conn.execute(text(_CANDIDATES), {"cutoff": _CUTOFF})}


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a postgres "
        "service; locally, set QONTINUI_TEST_PG to a reachable host:port."
    ),
)
def test_warm_swept_01_column_index_and_candidate_semantics() -> None:
    root = backend_root()

    with ephemeral_database(admin_database_url(), "warm_swept_01_test") as (
        engine,
        url,
    ):
        # 1. Parent: nothing yet. Seed rows that must survive.
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert column_info(engine, "sessions", "warm_swept_at") is None
        assert not index_exists(engine, _INDEX_NAME)
        _seed(engine, 3000)
        total = int(scalar(engine, "SELECT count(*) FROM coord.sessions"))

        run_alembic(root, url, "upgrade", _REVISION_ID)

        # 2. The column: nullable timestamptz, no default, no backfill.
        assert column_info(engine, "sessions", "warm_swept_at") == (
            "timestamp with time zone",
            "YES",
            None,
        )
        assert (
            scalar(
                engine,
                "SELECT count(*) FROM coord.sessions WHERE warm_swept_at IS NOT NULL",
            )
            == 0
        )

        # 3. The index: valid, non-unique, closed_at key, both predicate terms.
        valid, unique, predicate = index_state(engine, _INDEX_NAME)
        assert valid, "a killed CONCURRENTLY build leaves an INVALID index"
        assert not unique
        assert "(closed_at)" in index_definition(engine, _INDEX_NAME)
        assert "'closed'" in predicate, predicate
        assert "warm_swept_at IS NULL" in predicate, predicate
        assert "warm_swept_at < closed_at" in predicate, predicate

        # 4. coord's capped candidate read plans on the index.
        _exec(engine, "ANALYZE coord.sessions")
        with engine.connect() as conn:
            conn.execute(text("SET enable_seqscan = off"))
            plan = "\n".join(
                str(r[0])
                for r in conn.execute(
                    text(f"EXPLAIN {_CANDIDATES}"), {"cutoff": _CUTOFF}
                )
            )
        assert _INDEX_NAME in plan, f"the unswept batch must ride the index:\n{plan}"

        # 5. Semantics of coord's predicate (documentation, not evidence about the
        #    index: Postgres returns the same rows with or without it): every aged
        #    closed session starts as a candidate; a mark removes it; a re-close
        #    after the mark (newer closed_at) restores it.
        before = _candidates(engine)
        assert len(before) == 2000, "3000 aged closed sessions, capped at 2000"
        swept = next(iter(before))
        _exec(
            engine,
            "UPDATE coord.sessions SET warm_swept_at = :now WHERE id = :id",
            {"now": _NOW, "id": swept},
        )
        assert swept not in _candidates(engine), "a swept session must leave cand"
        _exec(
            engine,
            "UPDATE coord.sessions SET closed_at = :later WHERE id = :id",
            {"later": _NOW + timedelta(hours=1), "id": swept},
        )
        with engine.connect() as conn:
            restored = conn.execute(
                text(_CANDIDATES.replace("LIMIT 2000", "")),
                {"cutoff": _NOW + timedelta(days=1)},
            ).all()
        assert swept in {r[0] for r in restored}, (
            "a session re-closed after its sweep must be a candidate again"
        )

        # 6. Downgrade: both objects gone, every session kept. Re-upgrade works.
        #    (DROP COLUMN would cascade the partial index away on its own, so
        #    this cannot see whether the index went CONCURRENTLY; the static
        #    shape test below pins that.)
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX_NAME)
        assert column_info(engine, "sessions", "warm_swept_at") is None
        assert int(scalar(engine, "SELECT count(*) FROM coord.sessions")) == total
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_state(engine, _INDEX_NAME)[0], "re-applied index must be VALID"


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a postgres "
        "service; locally, set QONTINUI_TEST_PG to a reachable host:port."
    ),
)
def test_warm_swept_01_refuses_an_invalid_leftover_with_a_non_blocking_recovery() -> (
    None
):
    """A killed CONCURRENTLY build's INVALID index is refused, never skipped."""
    root = backend_root()
    with ephemeral_database(admin_database_url(), "warm_swept_01_inv_test") as (
        engine,
        url,
    ):
        if not is_superuser(engine):
            pytest.skip("marking an index INVALID writes pg_index: needs superuser")
        run_alembic(root, url, "upgrade", _REVISION_ID)
        invalidate_index(engine, _INDEX_NAME)
        run_alembic(root, url, "stamp", _PARENT_REVISION_ID)
        proc = run_alembic(root, url, "upgrade", _REVISION_ID, expect_success=False)
        assert proc.returncode != 0
        assert "is INVALID after CREATE INDEX CONCURRENTLY" in proc.stderr, proc.stderr
        assert f"DROP INDEX CONCURRENTLY coord.{_INDEX_NAME}" in proc.stderr, (
            proc.stderr
        )
        # The recovery the message names works.
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
            conn.execute(text(f"DROP INDEX CONCURRENTLY coord.{_INDEX_NAME}"))
        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert index_state(engine, _INDEX_NAME)[0], "re-applied index must be VALID"


def test_warm_swept_01_downgrade_drops_the_index_concurrently_before_the_column() -> (
    None
):
    """The index goes CONCURRENTLY, outside a transaction, before the column.

    DROP COLUMN cascades the partial index away, so a downgrade that lost its
    concurrent drop would still leave no index behind - but it would take the
    drop under the column's ACCESS EXCLUSIVE lock. The DB round trip cannot see
    that; the revision's own source can.
    """
    path = (
        backend_root()
        / "alembic"
        / "versions"
        / "warm_swept_01_sessions_warm_swept_at.py"
    )
    calls = upgrade_execute_calls(path, function="downgrade")
    sqls = [" ".join((c.sql or "").split()) for c in calls]
    drop_index = [
        i
        for i, sql in enumerate(sqls)
        if sql.startswith("DROP INDEX CONCURRENTLY IF EXISTS coord." + _INDEX_NAME)
    ]
    drop_column = [i for i, sql in enumerate(sqls) if "DROP COLUMN" in sql]
    assert len(drop_index) == 1, sqls
    assert calls[drop_index[0]].in_autocommit_block, "CONCURRENTLY needs autocommit"
    assert len(drop_column) == 1, sqls
    assert drop_index[0] < drop_column[0], sqls
