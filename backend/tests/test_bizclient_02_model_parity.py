"""The five models ``bizclient_02`` extends match the tables the chain builds.

``test_models_match_migrations.py`` compares every model, but skips on a machine
without qontinui-cloud-control. This one needs only a Postgres, and also checks that
each column the revision adds is mapped.
"""

from __future__ import annotations

import json
from pathlib import Path

from app.db.base import Base
from app.models.overview import ChangeLog, OverviewFile, Page, PageVersion
from app.models.user import User
from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    ephemeral_database,
    run_alembic,
)
from tests._model_schema_diff import model_schema_diff

_BASELINE = Path(__file__).with_name("models_match_migrations_baseline.json")
_ADDED = {
    User: {"account_scope"},
    OverviewFile: {
        "note",
        "uploaded_by_class",
        "uploaded_by_user_id",
        "coord_request_id",
        "version",
    },
    ChangeLog: {"actor_class"},
    Page: {"created_by_class", "updated_by_class"},
    PageVersion: {"created_by_class"},
}


def test_bound_models_match_the_migrated_catalog() -> None:
    admin_url = admin_url_or_skip(fail_in_ci=True)
    for model, added in _ADDED.items():
        assert added <= set(model.__table__.columns.keys()), model.__name__

    with ephemeral_database(admin_url, "bizclient02models") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", "heads")
        with engine.connect() as connection:
            diff = model_schema_diff(connection, Base.metadata)

    tables = {model.__table__.key for model in _ADDED}
    assert len(tables) == 5
    assert tables <= diff.compared
    known = json.loads(_BASELINE.read_text(encoding="utf-8"))
    for table in sorted(tables):
        assert set(diff.differences.get(table, [])) == set(known.get(table, [])), table
