"""Schema + round-trip test for the ``overview_10_spend_zero_limits`` revision.

Plan ``2026-12-07-provider-reported-spend-collection-successor``, Phase 5.
What this file pins:

* a rule may hold a limit of zero, and still not a negative one;
* the downgrade REFUSES while a rule holds a zero limit, leaving the rule as it
  was, and otherwise restores the earlier CHECKs: up → down → up is clean.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. A skip proves nothing.
"""

from __future__ import annotations

from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    constraint_state,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
)

_REVISION_ID = "overview_10_spend_zero_limits"
_PARENT_REVISION_ID = "push_devices_client_build_01"
_REVISION_FILENAME = "overview_10_spend_zero_limits.py"
_CHECKS = (
    "ck_overview_spend_rules_ceiling",
    "ck_overview_spend_rules_daily_abs",
)


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    source = (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text()
    assert declared_parent_revision_id(source, _REVISION_FILENAME) == (
        _PARENT_REVISION_ID
    )


@pytest.fixture(scope="module")
def _admin_url() -> str:
    return admin_url_or_skip()


def _rule(conn, ceiling: int | None, daily: int | None) -> None:
    """An org-wide rule of a tenant of its own (one such rule per tenant)."""
    conn.execute(
        text(
            "INSERT INTO overview.spend_rules "
            "(tenant_id, monthly_ceiling_micros, daily_abs_micros) "
            "VALUES (:t, :c, :d)"
        ),
        {"t": uuid4(), "c": ceiling, "d": daily},
    )


def _refused(engine, ceiling: int | None, daily: int | None) -> None:
    with pytest.raises(IntegrityError):
        with engine.begin() as conn:
            _rule(conn, ceiling, daily)


def _all_validated(engine) -> bool:
    states = [
        constraint_state(engine, "spend_rules", name, "overview") for name in _CHECKS
    ]
    return all(state is not None and state.validated for state in states)


def test_upgrade_downgrade_upgrade(_admin_url: str) -> None:
    with ephemeral_database(_admin_url, "overview_10_rtp") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        with engine.begin() as conn:
            _rule(conn, 750_000_000, 50_000_000)
        _refused(engine, 0, None)
        _refused(engine, None, 0)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _all_validated(engine)
        with engine.begin() as conn:
            _rule(conn, 0, 0)
        _refused(engine, -1, None)
        _refused(engine, None, -1)

        # A zero limit has no honest narrower value: the downgrade says so and
        # changes nothing.
        refused = run_alembic(
            backend_root(),
            db_url,
            "downgrade",
            _PARENT_REVISION_ID,
            expect_success=False,
        )
        assert refused.returncode != 0
        assert "hold a zero limit" in refused.stderr
        with engine.begin() as conn:
            deleted = conn.execute(
                text("DELETE FROM overview.spend_rules WHERE daily_abs_micros = 0")
            )
            assert deleted.rowcount == 1

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        assert _all_validated(engine)
        _refused(engine, 0, None)
        _refused(engine, None, 0)

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _all_validated(engine)
        with engine.begin() as conn:
            _rule(conn, 0, 0)
