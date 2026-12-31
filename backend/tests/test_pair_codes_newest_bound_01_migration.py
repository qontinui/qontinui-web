"""Behaviour test for the ``pair_codes_newest_bound_01`` revision.

Plan ``2026-12-27-pair-codes-newest-bound-code-index``. The revision adds one
partial index on ``auth.pair_codes (bound_device_id, created_at DESC)`` for
``pair_code_crud.pending_for_devices``, which the credential overview polls.

What is asserted:

* the revision has one real parent;
* upgrade, downgrade, upgrade: absent at the parent, then valid, non-unique and
  with the intended key and predicate, then gone, then back;
* the planner uses the index for the statement ``pending_for_devices`` really
  issues, captured from the function so that a changed query fails here. At the
  parent the same statement scans the table, so the check can fail.

It asserts that the index is USED, not that the sort is gone: Postgres may keep
a small sort over the matched rows.

Substrate: ``_alembic_harness`` (an ephemeral database migrated by the real
chain). Without a reachable Postgres the DB test skips; the chain test runs.
"""

from __future__ import annotations

import asyncio
import re
import uuid
from typing import Any, cast

import pytest
from sqlalchemy import text
from sqlalchemy.dialects import postgresql
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.pair_code_crud import pending_for_devices
from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    ephemeral_database,
    index_definition,
    index_exists,
    index_state,
    load_revision_module,
    run_alembic,
)

_REVISION = "pair_codes_newest_bound_01"
_VERSIONS = backend_root() / "alembic" / "versions"
_INDEX = "idx_pair_codes_bound_device_newest"

_DEVICES = 50
_CODES_PER_DEVICE = 40
_UNBOUND_CODES = 2000

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason="test Postgres unreachable (set QONTINUI_TEST_PG=host:port)",
)


def _parent() -> str:
    module = load_revision_module(_VERSIONS / f"{_REVISION}.py", f"_test_{_REVISION}")
    assert module.revision == _REVISION
    parent = module.down_revision
    assert isinstance(parent, str) and parent
    return parent


def test_the_revision_is_wired_to_one_real_parent() -> None:
    parent = _parent()
    # Anchored: a sibling's ``down_revision`` line names the parent too.
    defines_parent = re.compile(
        rf'^revision(?:: str)? = "{re.escape(parent)}"', re.MULTILINE
    )
    assert any(
        defines_parent.search(path.read_text(encoding="utf-8"))
        for path in _VERSIONS.glob("*.py")
        if path.name != f"{_REVISION}.py"
    ), f"down_revision {parent!r} names no sibling revision"


class _NoRows:
    def scalars(self) -> _NoRows:
        return self

    def all(self) -> list[Any]:
        return []


class _CapturingSession:
    """Stands in for the session and keeps each statement it is handed."""

    def __init__(self) -> None:
        self.statements: list[Any] = []

    async def execute(self, statement: Any) -> _NoRows:
        self.statements.append(statement)
        return _NoRows()


def _overview_sql(device_ids: list[uuid.UUID]) -> str:
    """The SQL ``pending_for_devices`` issues, with its values inlined."""
    session = _CapturingSession()
    asyncio.run(pending_for_devices(cast(AsyncSession, session), device_ids))
    [statement] = session.statements
    return str(
        statement.compile(
            dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
        )
    )


def _seed(engine: Engine) -> list[uuid.UUID]:
    """Bound codes, half of them redeemed, plus unbound ones. Returns devices."""
    user_id = uuid.uuid4()
    devices = [uuid.uuid4() for _ in range(_DEVICES)]
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                INSERT INTO auth.users
                    (id, email, username, is_active, is_superuser, is_verified,
                     is_beta, subscription_tier, login_count,
                     remember_me_usage_count, automation_streaming_enabled,
                     automation_sessions_used, created_at, updated_at)
                VALUES
                    (:id, :email, :username, true, false, true, false, 'free',
                     0, 0, false, 0, now(), now())
                """
            ),
            {
                "id": user_id,
                "email": f"paircode_{user_id.hex[:8]}@example.com",
                "username": f"paircode_{user_id.hex[:8]}",
            },
        )
        conn.execute(
            text(
                """
                INSERT INTO auth.pair_codes
                    (code, tenant_id, issued_by_user_id, created_at,
                     redeemed_at, bound_device_id)
                SELECT 'B' || lpad((d.ord * 100 + g)::text, 5, '0'),
                       gen_random_uuid(), :user_id,
                       now() - make_interval(mins => g),
                       CASE WHEN g % 2 = 0 THEN now() END,
                       d.device_id
                  FROM unnest(CAST(:devices AS uuid[]))
                           WITH ORDINALITY AS d(device_id, ord)
                 CROSS JOIN generate_series(1, :per_device) AS g
                """
            ),
            {
                "user_id": user_id,
                "devices": [str(device) for device in devices],
                "per_device": _CODES_PER_DEVICE,
            },
        )
        conn.execute(
            text(
                """
                INSERT INTO auth.pair_codes (code, tenant_id, issued_by_user_id)
                SELECT 'U' || lpad(g::text, 5, '0'), gen_random_uuid(), :user_id
                  FROM generate_series(1, :n) AS g
                """
            ),
            {"user_id": user_id, "n": _UNBOUND_CODES},
        )
        conn.execute(text("ANALYZE auth.pair_codes"))
    return devices


def _plan_for(engine: Engine, sql: str) -> str:
    """EXPLAIN ``sql`` with sequential scans penalised, so that a small table
    does not decide the question: does any index serve this statement?"""
    with engine.connect() as conn:
        conn.execute(text("SET enable_seqscan = off"))
        rows = conn.exec_driver_sql(f"EXPLAIN {sql}").all()
    return "\n".join(str(row[0]) for row in rows)


def _assert_index_as_intended(engine: Engine) -> None:
    assert index_exists(engine, _INDEX, schema="auth")
    valid, unique, predicate = index_state(engine, _INDEX, schema="auth")
    assert valid
    assert not unique, "a device keeps many codes; this is not a constraint"
    # No redeemed_at term: the read must also see redeemed codes.
    assert predicate == "(bound_device_id IS NOT NULL)"
    definition = index_definition(engine, _INDEX, schema="auth")
    assert "ON auth.pair_codes " in definition, definition
    assert "(bound_device_id, created_at DESC)" in definition, definition


@_needs_pg
def test_the_overview_read_uses_the_index_and_the_revision_reverses() -> None:
    parent = _parent()
    root = backend_root()
    with ephemeral_database(admin_database_url(), "pcnb01") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", parent)
        assert not index_exists(engine, _INDEX, schema="auth")
        sql = _overview_sql(_seed(engine)[:5])

        before = _plan_for(engine, sql)
        assert "Seq Scan on pair_codes" in before, (
            f"an index at the parent already serves the read:\n{before}"
        )

        run_alembic(root, db_url, "upgrade", _REVISION)
        _assert_index_as_intended(engine)
        after = _plan_for(engine, sql)
        assert _INDEX in after, f"the overview read must use the index:\n{after}"

        run_alembic(root, db_url, "downgrade", parent)
        assert not index_exists(engine, _INDEX, schema="auth")

        # And forward again: the revision is re-appliable after a reversal.
        run_alembic(root, db_url, "upgrade", _REVISION)
        _assert_index_as_intended(engine)
