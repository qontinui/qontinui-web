"""Schema + round-trip test for ``overview_11_no_anthropic_connector``.

Plan ``2026-12-07-provider-reported-spend-collection-successor``, Phase 12:
``anthropic_cost_report`` is no longer admitted, and a vendor that held it keeps
its row and its import runs, with no connector and an empty config. Up → down →
up is clean.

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

_REVISION_ID = "overview_11_no_anthropic_connector"
_PARENT_REVISION_ID = "coord_ci_runs_head_sha_idx_02"
_REVISION_FILENAME = "overview_11_no_anthropic_connector.py"


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    source = (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text()
    assert declared_parent_revision_id(source, _REVISION_FILENAME) == (
        _PARENT_REVISION_ID
    )


@pytest.fixture(scope="module")
def _admin_url() -> str:
    return admin_url_or_skip()


def _vendor(conn, tenant, name: str, connector: str, config: str = "{}") -> str:
    return str(
        conn.execute(
            text(
                "INSERT INTO overview.vendors "
                "(tenant_id, name, category, connector, connector_config) "
                "VALUES (:t, :n, 'ai', :c, CAST(:g AS jsonb)) RETURNING id"
            ),
            {"t": tenant, "n": name, "c": connector, "g": config},
        ).scalar_one()
    )


def _validated(engine) -> bool:
    state = constraint_state(
        engine, "vendors", "ck_overview_vendors_connector", "overview"
    )
    return state is not None and state.validated


def test_upgrade_downgrade_upgrade(_admin_url: str) -> None:
    tenant = uuid4()
    with ephemeral_database(_admin_url, "overview_11_rtp") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        with engine.begin() as conn:
            held = _vendor(
                conn, tenant, "Anthropic", "anthropic_cost_report", '{"a": 1}'
            )
            _vendor(conn, tenant, "GitHub", "github_billing")
            conn.execute(
                text(
                    "INSERT INTO overview.spend_line_items (tenant_id, vendor_id, "
                    "amount_micros, currency, period_start, period_end, source) VALUES "
                    "(:t, :v, 5, 'USD', '2026-12-01', '2026-12-01', 'connector')"
                ),
                {"t": tenant, "v": held},
            )
            conn.execute(
                text(
                    "INSERT INTO overview.cost_import_runs (tenant_id, vendor_id, "
                    "connector, transport, granularity, status, started_at) VALUES "
                    "(:t, :v, 'anthropic_cost_report', 'pull', 'day', 'ok', now())"
                ),
                {"t": tenant, "v": held},
            )

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _validated(engine)
        with engine.begin() as conn:
            rows = conn.execute(
                text(
                    "SELECT name, connector, connector_config, version, updated_by "
                    "FROM overview.vendors ORDER BY name"
                )
            ).all()
            assert [tuple(r) for r in rows] == [
                ("Anthropic", None, {}, 2, f"migration:{_REVISION_ID}"),
                ("GitHub", "github_billing", {}, 1, None),
            ]
            lines = (
                "SELECT sum(amount_micros) FROM overview.spend_line_items "
                "WHERE vendor_id = :v"
            )
            assert conn.execute(text(lines), {"v": held}).scalar_one() == 5
            runs = "SELECT count(*) FROM overview.cost_import_runs WHERE vendor_id = :v"
            assert conn.execute(text(runs), {"v": held}).scalar_one() == 1
        with pytest.raises(IntegrityError):
            with engine.begin() as conn:
                _vendor(conn, tenant, "Claude", "anthropic_cost_report")

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        assert _validated(engine)
        with engine.begin() as conn:
            _vendor(conn, tenant, "Claude", "anthropic_cost_report")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _validated(engine)
        with engine.begin() as conn:
            again = conn.execute(
                text(
                    "SELECT connector, version, updated_by FROM overview.vendors "
                    "WHERE name = 'Claude'"
                )
            ).one()
            assert tuple(again) == (None, 2, f"migration:{_REVISION_ID}")
