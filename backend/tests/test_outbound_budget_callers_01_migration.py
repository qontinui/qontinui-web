"""Behaviour test for the ``outbound_budget_callers_01`` revision.

Pins what coord's per-caller fold and its history read rely on (plan
``2026-12-22-the-swept-lane-memo-skips-about-half-its-reads-and-coord-keeps-no-per-caller-spend-across-a-leader-change``
Phase 2): the exact columns, constraints and indexes; that writing one process's
cumulative totals twice changes nothing while a second process keeps its own row;
the named refusals; and that upgrade re-runs and downgrade reverses cleanly.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable.
"""

from __future__ import annotations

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
    run_alembic,
    table_exists,
)

_REVISION_ID = "outbound_budget_callers_01"
_REVISION_FILENAME = "outbound_budget_callers_01_spend_by_caller.py"
_TABLE = "outbound_budget_caller_windows"
_KEY = "outbound_budget_caller_windows_key_uq"

_EXPECTED_COLUMNS = {
    "id": ("bigint", "NO"),
    "dependency": ("text", "NO"),
    "resource": ("text", "NO"),
    "reset_at": ("timestamp with time zone", "NO"),
    "caller": ("text", "NO"),
    "replica_id": ("uuid", "NO"),
    "charged": ("bigint", "NO"),
    "not_modified": ("bigint", "NO"),
    "first_observed_at": ("timestamp with time zone", "NO"),
    "last_observed_at": ("timestamp with time zone", "NO"),
}

_EXPECTED_CONSTRAINTS = {
    "outbound_budget_caller_windows_pkey": "PRIMARY KEY (id)",
    _KEY: "UNIQUE (dependency, resource, reset_at, caller, replica_id)",
    "ck_outbound_budget_caller_windows_nonneg": (
        "CHECK (((charged >= 0) AND (not_modified >= 0)))"
    ),
    "ck_outbound_budget_caller_windows_span_ordered": (
        "CHECK ((first_observed_at <= last_observed_at))"
    ),
}

_EXPECTED_INDEXES = {
    "outbound_budget_caller_windows_pkey",
    _KEY,
    "idx_outbound_budget_caller_windows_last_observed",
}

# The fold's shape: cumulative totals, the greater value kept on conflict.
_FOLD = text(
    """
    INSERT INTO coord.outbound_budget_caller_windows AS cur
        (dependency, resource, reset_at, caller, replica_id, charged,
         not_modified, first_observed_at, last_observed_at)
    VALUES ('github', 'core:134903706', '2026-11-06T14:00:00+00:00', :caller,
            CAST(:replica AS uuid), :charged, :not_modified, :first, :last)
    ON CONFLICT ON CONSTRAINT outbound_budget_caller_windows_key_uq
    DO UPDATE SET
        charged = GREATEST(cur.charged, EXCLUDED.charged),
        not_modified = GREATEST(cur.not_modified, EXCLUDED.not_modified),
        first_observed_at = LEAST(cur.first_observed_at, EXCLUDED.first_observed_at),
        last_observed_at = GREATEST(cur.last_observed_at, EXCLUDED.last_observed_at)
    """
)


def _parent_revision_id() -> str:
    """Parse this revision's own ``down_revision`` at runtime (it gets re-pointed)."""
    source = (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text(
        encoding="utf-8"
    )
    return declared_parent_revision_id(source, _REVISION_FILENAME)


def _totals(**overrides: object) -> dict[str, object]:
    params: dict[str, object] = {
        "caller": "delivery_view::apply_freshness_floor::swept",
        "replica": "00000000-0000-0000-0000-000000000001",
        "charged": 40,
        "not_modified": 3,
        "first": "2026-11-06T13:10:00+00:00",
        "last": "2026-11-06T13:20:00+00:00",
    }
    params.update(overrides)
    return params


def _fold(engine: Engine, **overrides: object) -> None:
    with engine.begin() as conn:
        conn.execute(_FOLD, _totals(**overrides))


def _refused_by(engine: Engine, **overrides: object) -> str | None:
    """The constraint that refuses the write."""
    with pytest.raises(IntegrityError) as refusal:
        _fold(engine, **overrides)
    return getattr(getattr(refusal.value.orig, "diag", None), "constraint_name", None)


def _assert_shape(engine: Engine) -> None:
    with engine.connect() as conn:
        columns = conn.execute(
            text(
                "SELECT column_name, data_type, is_nullable "
                "FROM information_schema.columns "
                "WHERE table_schema = 'coord' AND table_name = :t"
            ),
            {"t": _TABLE},
        ).all()
        constraints = conn.execute(
            text(
                "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
                "WHERE conrelid = to_regclass('coord.' || :t) AND contype <> 'n'"
            ),
            {"t": _TABLE},
        ).all()
        indexes = conn.execute(
            text(
                "SELECT indexname FROM pg_indexes "
                "WHERE schemaname = 'coord' AND tablename = :t"
            ),
            {"t": _TABLE},
        ).scalars()
        assert {n: (d, null) for n, d, null in columns} == _EXPECTED_COLUMNS
        assert dict(constraints) == _EXPECTED_CONSTRAINTS
        assert set(indexes) == _EXPECTED_INDEXES


@pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason=(
        "Postgres not reachable at the conftest URL. CI provisions a "
        "postgres service; locally, point QONTINUI_TEST_PG_DSN at a throwaway Postgres "
        "before running this test."
    ),
)
def test_outbound_budget_callers_01_keeps_each_process_total_once() -> None:
    """Shape, the cumulative fold, refusals, re-run, reversal."""
    root = backend_root()
    parent = _parent_revision_id()
    with ephemeral_database(admin_database_url(), "obcallers01_test") as (engine, url):
        run_alembic(root, url, "upgrade", parent)
        assert not table_exists(engine, "coord", _TABLE)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_shape(engine)

        # The same totals twice, then greater ones, then a late stale write:
        # one row, holding the greatest. A second process keeps its own.
        _fold(engine)
        _fold(engine)
        _fold(engine, charged=55, last="2026-11-06T13:30:00+00:00")
        _fold(engine, charged=41)
        _fold(engine, replica="00000000-0000-0000-0000-000000000002", charged=7)
        with engine.connect() as conn:
            rows = conn.execute(
                text(
                    "SELECT charged, not_modified, "
                    "last_observed_at = '2026-11-06T13:30:00+00:00' "
                    "FROM coord.outbound_budget_caller_windows ORDER BY replica_id"
                )
            ).all()
        assert [tuple(r) for r in rows] == [(55, 3, True), (7, 3, False)]

        # A fresh key each: an upsert conflict would mask the refusal.
        assert (
            _refused_by(engine, caller="a", charged=-1)
            == "ck_outbound_budget_caller_windows_nonneg"
        )
        assert (
            _refused_by(engine, caller="b", last="2026-11-06T13:00:00+00:00")
            == "ck_outbound_budget_caller_windows_span_ordered"
        )

        # Re-running over rows changes nothing; downgrade leaves no residue.
        run_alembic(root, url, "stamp", parent)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_shape(engine)
        run_alembic(root, url, "downgrade", parent)
        assert not table_exists(engine, "coord", _TABLE)
        run_alembic(root, url, "upgrade", _REVISION_ID)
        _assert_shape(engine)
