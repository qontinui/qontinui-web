"""Behaviour test for the ``twin_14_npm_ui_bridge_source_repo`` revision.

Plan ``2026-12-09-propagation-lag-and-fleet-convergence-are-served-reads-with-coverage``
Phase 8, PR 8b. Without a database: the chain wiring. With one (a skip proves
nothing; set ``QONTINUI_TEST_PG_DSN``): every wrong npm row is re-pointed, near-miss
rows and another value are left alone, and the downgrade restores the seed.
"""

from __future__ import annotations

import re
import uuid
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.engine import Engine

from tests._alembic_harness import (
    admin_database_url,
    admin_url_or_skip,
    backend_root,
    can_connect,
    declared_parent_revision_id,
    ephemeral_database,
    load_revision_module,
    run_alembic,
)

_REVISION_ID = "twin_14_npm_ui_bridge_source_repo"
_PARENT_REVISION_ID = "servlag_01_coord_serving_lag_samples"
_REVISION_FILENAME = f"{_REVISION_ID}.py"
_PACKAGE = "@qontinui/ui-bridge"
_SEEDED = "qontinui/qontinui"
_CORRECT = "qontinui/ui-bridge"

_needs_pg = pytest.mark.skipif(
    not can_connect(admin_database_url()),
    reason="Postgres not reachable; locally, set QONTINUI_TEST_PG_DSN.",
)


def _revision_path() -> Path:
    return backend_root() / "alembic" / "versions" / _REVISION_FILENAME


def test_revision_ids_are_wired() -> None:
    module = load_revision_module(_revision_path(), f"_test_{_REVISION_ID}")
    source = _revision_path().read_text(encoding="utf-8")
    assert module.revision == _REVISION_ID
    assert module.down_revision == _PARENT_REVISION_ID
    assert (
        declared_parent_revision_id(source, _REVISION_FILENAME) == _PARENT_REVISION_ID
    )
    assert re.search(rf"^Revision ID: {re.escape(_REVISION_ID)}$", source, re.M)
    assert re.search(rf"^Revises: {re.escape(_PARENT_REVISION_ID)}$", source, re.M)


def _repos(engine: Engine) -> dict[tuple[str, str, str], str | None]:
    with engine.connect() as conn:
        return {
            (str(row.tenant_id), row.surface, row.target): row.github_repo
            for row in conn.execute(
                text(
                    "SELECT tenant_id, surface, target, github_repo "
                    "FROM coord.twin_targets"
                )
            )
        }


@_needs_pg
def test_only_the_wrong_npm_rows_move_and_downgrade_restores_it() -> None:
    root = backend_root()
    with ephemeral_database(admin_url_or_skip(), "coord_twin14") as (engine, url):
        run_alembic(root, url, "upgrade", _PARENT_REVISION_ID)
        seeded = [
            key
            for key, repo in _repos(engine).items()
            if key[1:] == ("npm", _PACKAGE) and repo == _SEEDED
        ]
        assert len(seeded) == 1, "twin_08 seeds exactly one such row"

        other, wrong_too = str(uuid.uuid4()), str(uuid.uuid4())
        with engine.begin() as conn:
            for tenant, slug in ((other, "twin14-other"), (wrong_too, "twin14-wrong")):
                conn.execute(
                    text(
                        "INSERT INTO coord.tenants (tenant_id, slug, display_name) "
                        "VALUES (:t, :s, :s)"
                    ),
                    {"t": tenant, "s": slug},
                )
            for tenant, surface, target, repo in (
                # Wrong in another tenant: it moves too.
                (wrong_too, "npm", _PACKAGE, _SEEDED),
                # Each fails a different filter of the upgrade's WHERE.
                (other, "npm", _PACKAGE, "acme/fork"),
                (other, "npm", "twin14-other-package", _SEEDED),
                (other, "vercel", _PACKAGE, _SEEDED),
                # Each fails a different filter of the downgrade's WHERE.
                (other, "npm", "twin14-correct-package", _CORRECT),
                (other, "pypi", _PACKAGE, _CORRECT),
            ):
                conn.execute(
                    text(
                        "INSERT INTO coord.twin_targets "
                        "(tenant_id, surface, target, github_repo) "
                        "VALUES (:t, :s, :g, :r)"
                    ),
                    {"t": tenant, "s": surface, "g": target, "r": repo},
                )
        before = _repos(engine)
        moved = {
            seeded[0]: _CORRECT,
            (wrong_too, "npm", _PACKAGE): _CORRECT,
        }

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _repos(engine) == before | moved

        run_alembic(root, url, "downgrade", _PARENT_REVISION_ID)
        assert _repos(engine) == before

        run_alembic(root, url, "upgrade", _REVISION_ID)
        assert _repos(engine) == before | moved
