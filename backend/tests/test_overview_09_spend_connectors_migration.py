"""Schema + round-trip test for the ``overview_09_spend_connectors`` revision.

Phases 7–9 of plan
``2026-10-03-provider-reported-spend-collection-alerts-and-mobile`` add the
``namecheap_domains`` connector to ``ck_overview_vendors_connector`` and the
``notices`` / ``facts`` jsonb columns to ``overview.cost_import_runs``. What
this file pins:

* the parent is ``coord_session_liveness_01`` (one alembic head after it);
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
    admin_url_or_skip,
    backend_root,
    column_info,
    declared_parent_revision_id,
    ephemeral_database,
    run_alembic,
)

_REVISION_ID = "overview_09_spend_connectors"
_PARENT_REVISION_ID = "coord_session_liveness_01"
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
    return admin_url_or_skip()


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


def test_the_frozen_keep_list_is_todays_allow_list() -> None:
    """The data step keeps, per connector, exactly the keys the store admits
    now — so a vendor it leaves alone passes the store's re-validation.
    ``anthropic_cost_report`` was still a connector at that revision;
    ``overview_11`` removes it."""
    import importlib.util

    from app.spend.connectors import CONNECTORS

    path = backend_root() / "alembic" / "versions" / _REVISION_FILENAME
    spec = importlib.util.spec_from_file_location("overview_09_under_test", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert {k: set(v) for k, v in module._KEEP.items()} == {
        "anthropic_cost_report": set(),
        **{key: set(c.config_keys) for key, c in CONNECTORS.items()},
    }


def test_upgrade_strips_the_config_keys_no_connector_reads(_admin_url: str) -> None:
    """A vendor holding a key ``overview_08`` admitted but no connector reads
    would be refused on EVERY later edit (the store re-validates the whole
    config); the upgrade drops just those keys and bumps the version."""
    import json

    from app.spend.resources import _check_config

    tenant = uuid4()
    configs = {
        "aws_cost_explorer": {
            "account_id": "123456789012",
            "role_arn": "arn:x",
            "region": "us-east-1",
            "linked_account_ids": ["1"],
        },
        "vercel_billing": {"team_id": "team_1", "team_slug": "acme"},
        "upstash_billing": {"team_id": "t"},
        "github_billing": {"org": "acme"},
        "cloudflare_billing": {},
        # Not an object (written behind the store's back): must not abort the
        # upgrade, and is left as it is.
        "google_workspace_seats": ["not", "an", "object"],
    }
    with ephemeral_database(_admin_url, "overview_09_strip") as (engine, db_url):
        run_alembic(backend_root(), db_url, "upgrade", _PARENT_REVISION_ID)
        with engine.begin() as conn:
            for connector, config in configs.items():
                conn.execute(
                    text(
                        "INSERT INTO overview.vendors (tenant_id, name, category, "
                        "connector, connector_config) VALUES (:t, :n, 'saas', :c, "
                        "CAST(:cfg AS jsonb))"
                    ),
                    {
                        "t": tenant,
                        "n": connector,
                        "c": connector,
                        "cfg": json.dumps(config),
                    },
                )

        run_alembic(backend_root(), db_url, "upgrade", _REVISION_ID)
        with engine.connect() as conn:
            rows = {
                r.connector: (r.connector_config, r.version)
                for r in conn.execute(
                    text(
                        "SELECT connector, connector_config, version "
                        "FROM overview.vendors"
                    )
                )
            }
            stamped = set(
                conn.execute(
                    text(
                        "SELECT connector FROM overview.vendors WHERE updated_by "
                        "= 'migration:overview_09_spend_connectors'"
                    )
                ).scalars()
            )
        assert rows == {
            "aws_cost_explorer": ({"account_id": "123456789012"}, 2),
            "vercel_billing": ({"team_id": "team_1"}, 2),
            "upstash_billing": ({}, 2),
            # Nothing to drop: untouched, version kept.
            "github_billing": ({"org": "acme"}, 1),
            "cloudflare_billing": ({}, 1),
            "google_workspace_seats": (["not", "an", "object"], 1),
        }
        assert stamped == {"aws_cost_explorer", "vercel_billing", "upstash_billing"}
        for connector, (config, _version) in rows.items():
            if isinstance(config, dict):
                _check_config(config, connector)  # an edit passes re-validation
