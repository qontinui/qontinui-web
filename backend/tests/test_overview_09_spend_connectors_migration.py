"""Schema + round-trip test for the ``overview_09_spend_connectors`` revision.

Phases 7–9 of plan
``2026-10-03-provider-reported-spend-collection-alerts-and-mobile`` add the
``namecheap_domains`` connector to ``ck_overview_vendors_connector`` and the
``notices`` / ``facts`` jsonb columns to ``overview.cost_import_runs``. What
this file pins:

* the parent is ``overview_08_spend_collection`` (one alembic head after it);
* the widened CHECK arrives VALIDATED, admits ``namecheap_domains`` and still
  refuses an unknown connector; both columns arrive NOT NULL with their
  constant defaults, and a pre-existing run gets them;
* up → down → up leaves no residue: the downgrade narrows the CHECK again
  (a ``namecheap_domains`` vendor loses its connector, never its row) and
  drops both columns.

Substrate comes from ``_alembic_harness``: an ephemeral database inside the
test Postgres, skipped when none is reachable. A skip proves nothing.
"""

from __future__ import annotations

from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_database_url,
    backend_root,
    can_connect,
    column_info,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
)

_REVISION_ID = "overview_09_spend_connectors"
_PARENT_REVISION_ID = "overview_08_spend_collection"
_REVISION_FILENAME = "overview_09_spend_connectors.py"


def test_the_pinned_parent_matches_the_revisions_down_revision() -> None:
    source = (backend_root() / "alembic" / "versions" / _REVISION_FILENAME).read_text()
    assert declared_parent_revision_id(source, _REVISION_FILENAME) == (
        _PARENT_REVISION_ID
    )


def test_the_model_admits_the_same_connectors() -> None:
    from app.models.overview import SPEND_CONNECTORS
    from app.spend.connectors import CONNECTORS

    assert "namecheap_domains" in SPEND_CONNECTORS
    assert set(CONNECTORS) == set(SPEND_CONNECTORS)


@pytest.fixture(scope="module")
def _admin_url() -> str:
    url = admin_database_url()
    if not can_connect(url):
        pytest.skip(f"no test Postgres reachable at {url}")
    return url


def _vendor(conn, tenant, name: str, connector: str | None) -> str:
    return str(
        conn.execute(
            text(
                "INSERT INTO overview.vendors (tenant_id, name, category, connector) "
                "VALUES (:t, :n, 'saas', :c) RETURNING id"
            ),
            {"t": tenant, "n": name, "c": connector},
        ).scalar_one()
    )


def _check_validated(engine) -> bool | None:
    with engine.connect() as conn:
        return conn.execute(
            text(
                "SELECT convalidated FROM pg_constraint "
                "WHERE conname = 'ck_overview_vendors_connector'"
            )
        ).scalar_one_or_none()


def test_upgrade_shape_and_a_clean_round_trip(_admin_url: str) -> None:
    tenant = uuid4()
    with ephemeral_database(_admin_url, "overview_09_rtp") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        with engine.begin() as conn:
            vendor = _vendor(conn, tenant, "GitHub", "github_billing")
            conn.execute(
                text(
                    "INSERT INTO overview.cost_import_runs (tenant_id, vendor_id, "
                    "connector, transport, granularity, status, started_at) VALUES "
                    "(:t, :v, 'github_billing', 'push', 'day', 'ok', now())"
                ),
                {"t": tenant, "v": vendor},
            )
        with pytest.raises(IntegrityError):
            with engine.begin() as conn:
                _vendor(conn, tenant, "Namecheap", "namecheap_domains")

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _check_validated(engine) is True
        for column, default in (("notices", "'[]'::jsonb"), ("facts", "'{}'::jsonb")):
            info = column_info(engine, "cost_import_runs", column, schema="overview")
            assert info == ("jsonb", "NO", default), (column, info)
        with engine.begin() as conn:
            kept = conn.execute(
                text("SELECT notices::text, facts::text FROM overview.cost_import_runs")
            ).one()
            assert tuple(kept) == ("[]", "{}")
            _vendor(conn, tenant, "Namecheap", "namecheap_domains")
        with pytest.raises(IntegrityError):
            with engine.begin() as conn:
                _vendor(conn, tenant, "Other", "not_a_connector")

        run_alembic(backend_root(), db_url, "downgrade", _PARENT_REVISION_ID)
        assert _check_validated(engine) is True
        for column in ("notices", "facts"):
            assert (
                column_info(engine, "cost_import_runs", column, schema="overview")
                is None
            )
        with engine.connect() as conn:
            rows = conn.execute(
                text("SELECT name, connector FROM overview.vendors ORDER BY name")
            ).all()
        assert [tuple(r) for r in rows] == [
            ("GitHub", "github_billing"),
            ("Namecheap", None),
        ]

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        assert _check_validated(engine) is True
        assert column_info(engine, "cost_import_runs", "facts", schema="overview")
