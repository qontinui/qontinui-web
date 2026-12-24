"""Behaviour test for the ``claims_audit_nonhb_01_partial_idx`` revision.

The revision adds a partial index on ``coord.claims_audit`` so that coord's
holder-tenant read of a long-held claim key stops walking the key's heartbeat
rows. An index the planner declines to use is not a fix, so the contract pinned
here is the plan of that read, not only the DDL.

What is asserted
================

Source-level (never skips):

1. ``down_revision`` is the pinned parent, and both directions run their one
   statement ``CONCURRENTLY`` inside an autocommit block. A plain build gives
   the same index, so only the source shows that it would block every INSERT.

Live (skips locally without a reachable Postgres and fails in CI; a skip proves
nothing — set ``QONTINUI_TEST_PG=host:port`` or ``QONTINUI_TEST_PG_DSN``):

2. At the parent revision the index does not exist, and the read of a
   heartbeat-heavy key discards every heartbeat row.
3. After upgrade the index is a VALID, non-unique btree with the intended keys
   and predicate.
4. On the planner's own costs, the ``event = 'acquire'`` read and an ``IN`` list
   of other non-heartbeat events both use it, discard no heartbeat row, and the
   acquire read returns the same row as before. The ``acquire`` OR ``heartbeat``
   status read, which it would answer wrongly, does not use it.
5. Downgrade removes the index and keeps every row; re-upgrade restores it.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    declared_parent_revision_id,
    ephemeral_database,
    index_definition,
    index_exists,
    index_state,
    run_alembic,
    upgrade_execute_calls,
)

_REVISION_ID = "claims_audit_nonhb_01_partial_idx"
_PARENT_REVISION_ID = "coord_foldhist_01_dossier_head_history"
_REVISION_FILE = (
    Path(__file__).resolve().parent.parent
    / "alembic"
    / "versions"
    / "claims_audit_nonhb_01_partial_idx.py"
)

_INDEX = "idx_claims_audit_resource_nonheartbeat"

_KIND = "semantic_resource"
_HELD_KEY = "role:held-slot:0"

# The held key's rows: one acquire per 2,500 renewals, close to production's
# ratio (349 acquires against 913,824 heartbeats on 2026-12-23).
_HELD_ROWS = 50_000
_ACQUIRE_EVERY = 2_500
_ACQUIRES = _HELD_ROWS // _ACQUIRE_EVERY
_RELEASES = _ACQUIRES
_HEARTBEATS = _HELD_ROWS - _ACQUIRES - _RELEASES
_OTHER_ROWS = 10_000

# The shape of coord's `resolve_holder_tenants` arm 1.
_ACQUIRE_SQL = """
    SELECT DISTINCT ON (ca.claim_kind, ca.resource_key)
           ca.claim_kind, ca.resource_key, ca.occurred_at
      FROM coord.claims_audit ca
      JOIN unnest(CAST(:kinds AS text[]), CAST(:keys AS text[])) AS k(kind, rk)
        ON ca.claim_kind = k.kind AND ca.resource_key = k.rk
     WHERE ca.event = 'acquire'
     ORDER BY ca.claim_kind, ca.resource_key, ca.occurred_at DESC
"""

# The "did this tenure end?" read of coord's `RUNTIME_HEARTBEAT_SQL`: an IN list
# of non-heartbeat events.
_ENDED_SQL = """
    SELECT max(ca.occurred_at)
      FROM coord.claims_audit ca
     WHERE ca.claim_kind = :kind AND ca.resource_key = :key
       AND ca.event IN ('release', 'expire', 'stolen', 'admin_stolen')
"""

# The claim-list status read wants the newest acquire OR heartbeat row, so the
# partial index must never serve it: it would answer without the heartbeats.
_STATUS_SQL = """
    SELECT DISTINCT ON (ca.resource_key) ca.resource_key, ca.event
      FROM coord.claims_audit ca
     WHERE ca.claim_kind = ANY(CAST(:kinds AS text[]))
       AND ca.resource_key = ANY(CAST(:keys AS text[]))
       AND ca.event IN ('acquire', 'heartbeat')
     ORDER BY ca.resource_key, ca.occurred_at DESC
"""

_PARAMS = {"kinds": [_KIND], "keys": [_HELD_KEY]}
_ENDED_PARAMS = {"kind": _KIND, "key": _HELD_KEY}


def test_down_revision_is_the_pinned_parent() -> None:
    """Re-pointing the parent without updating this pin is a fork risk."""
    source = _REVISION_FILE.read_text(encoding="utf-8")
    assert declared_parent_revision_id(source, _REVISION_ID) == _PARENT_REVISION_ID


@pytest.mark.parametrize(
    ("function", "prefix"),
    [
        ("upgrade", "CREATE INDEX CONCURRENTLY IF NOT EXISTS"),
        ("downgrade", "DROP INDEX CONCURRENTLY IF EXISTS"),
    ],
)
def test_index_ddl_is_concurrent_and_outside_the_transaction(
    function: str, prefix: str
) -> None:
    calls = upgrade_execute_calls(_REVISION_FILE, function=function)
    assert len(calls) == 1
    assert calls[0].in_autocommit_block
    assert calls[0].sql is not None
    assert " ".join(calls[0].sql.split()).startswith(prefix)


def _seed(engine: Engine) -> None:
    """One heartbeat-heavy held key, plus short-lived keys with no heartbeat."""
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO coord.claims_audit
                    (claim_kind, resource_key, event, occurred_at)
                SELECT :kind, :key,
                       CASE i % :every WHEN 0 THEN 'acquire'
                                       WHEN 1 THEN 'release'
                                       ELSE 'heartbeat' END,
                       now() - make_interval(secs => 5 * i)
                  FROM generate_series(1, :n) AS i
                """
            ),
            {
                "kind": _KIND,
                "key": _HELD_KEY,
                "every": _ACQUIRE_EVERY,
                "n": _HELD_ROWS,
            },
        )
        conn.execute(
            text(
                """
                INSERT INTO coord.claims_audit
                    (claim_kind, resource_key, event, occurred_at)
                SELECT 'phase', 'plan:p' || (i / 2),
                       CASE i % 2 WHEN 0 THEN 'acquire' ELSE 'release' END,
                       now() - make_interval(secs => i)
                  FROM generate_series(1, :n) AS i
                """
            ),
            {"n": _OTHER_ROWS},
        )
    _vacuum_analyze(engine)


def _vacuum_analyze(engine: Engine) -> None:
    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        conn.execute(text("VACUUM ANALYZE coord.claims_audit"))


def _scan_of(
    engine: Engine, sql: str, params: dict[str, Any] = _PARAMS
) -> dict[str, Any]:
    """The ``claims_audit`` scan node of an executed plan, on default costs."""
    with engine.connect() as conn:
        raw = conn.execute(
            text(f"EXPLAIN (ANALYZE, FORMAT JSON) {sql}"), params
        ).scalar_one()
    plan = json.loads(raw) if isinstance(raw, str) else raw
    pending = [plan[0]["Plan"]]
    scans = []
    while pending:
        node = pending.pop()
        pending.extend(node.get("Plans", []))
        if node.get("Relation Name") == "claims_audit":
            scans.append(node)
    assert len(scans) == 1, plan
    scan: dict[str, Any] = scans[0]
    return scan


def _indexes_of(scan: dict[str, Any]) -> set[str]:
    """Index names of a scan; a bitmap plan carries them on its child nodes."""
    names = {scan["Index Name"]} if "Index Name" in scan else set()
    for child in scan.get("Plans", []):
        names |= _indexes_of(child)
    return names


def _assert_index_as_intended(engine: Engine) -> None:
    assert index_exists(engine, _INDEX)
    valid, unique, predicate = index_state(engine, _INDEX)
    assert valid, f"{_INDEX} must be VALID, not a skipped invalid leftover"
    assert not unique
    assert predicate == "(event <> 'heartbeat'::text)"
    definition = index_definition(engine, _INDEX)
    assert "USING btree" in definition, definition
    assert "(claim_kind, resource_key, occurred_at DESC)" in definition, definition


def test_claims_audit_nonhb_01_serves_the_holder_read_without_heartbeats() -> None:
    """Build the index; prove coord's holder read stops walking heartbeats."""
    admin_url = admin_url_or_skip(fail_in_ci=True)
    root = backend_root()

    with ephemeral_database(admin_url, "claims_audit_nonhb_01_test") as (
        engine,
        url,
    ):
        # 2. Parent revision: no index, and the read discards every heartbeat.
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX)
        _seed(engine)
        before = _scan_of(engine, _ACQUIRE_SQL)
        assert before["Rows Removed by Filter"] >= _HEARTBEATS, before
        with engine.connect() as conn:
            newest_before = conn.execute(text(_ACQUIRE_SQL), _PARAMS).all()
        assert len(newest_before) == 1

        # 3. Upgrade: valid, btree, intended keys and predicate.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_index_as_intended(engine)
        _vacuum_analyze(engine)

        # 4. Both spellings ride it and touch only the key's other events.
        for sql, params in ((_ACQUIRE_SQL, _PARAMS), (_ENDED_SQL, _ENDED_PARAMS)):
            scan = _scan_of(engine, sql, params)
            assert _indexes_of(scan) == {_INDEX}, scan
            assert scan.get("Rows Removed by Filter", 0) <= _ACQUIRES + _RELEASES, scan
        with engine.connect() as conn:
            assert conn.execute(text(_ACQUIRE_SQL), _PARAMS).all() == newest_before
        status_scan = _scan_of(engine, _STATUS_SQL)
        assert _INDEX not in _indexes_of(status_scan), status_scan

        # 5. Downgrade removes the index; every row survives.
        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert not index_exists(engine, _INDEX)
        with engine.connect() as conn:
            assert (
                conn.execute(text("SELECT count(*) FROM coord.claims_audit")).scalar()
                == _HELD_ROWS + _OTHER_ROWS
            )

        # Re-apply: the round trip the migration-reversal workflow walks.
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_index_as_intended(engine)
