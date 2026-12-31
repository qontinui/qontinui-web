"""``plan_library_14_edge_correction``: the correction columns land and leave.

The API suite runs on a ``create_all`` schema built from the MODEL, so it cannot
see a migration that disagrees with it. This walks the alembic-built table.
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.models.work_artifact import WorkArtifactEdge
from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    backfill_statements,
    collapsed_upper,
    column_info,
    constraint_state,
    drop_statements,
    ephemeral_database,
    forbidden_add_clauses,
    load_revision_module,
    recorded_sql,
    run_alembic,
)

_REVISION = "plan_library_14_edge_correction"
_PATH = backend_root() / "alembic" / "versions" / f"{_REVISION}.py"
_COLUMNS = {
    "source": "text",
    "corrected_at": "timestamp with time zone",
    "corrected_by": "text",
    "corrected_reason": "text",
    "corrected_replaced": "jsonb",
}
_CHECK = "ck_work_artifact_edges_source"


def test_the_upgrade_only_adds_nullable_columns(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load_revision_module(_PATH, "plan_library_14_under_test")
    assert module.revision == _REVISION
    statements = recorded_sql(module, "upgrade", monkeypatch)
    timeout, add = statements
    assert timeout == "SET LOCAL lock_timeout = '5s'"
    assert recorded_sql(module, "downgrade", monkeypatch)[0] == timeout
    # The one named CHECK rides inside its own ADD COLUMN; nothing else may.
    allowed = {"CHECK", "CONSTRAINT"}
    assert set(forbidden_add_clauses(add)) <= allowed, add
    assert collapsed_upper(add).count("CHECK") == 1
    assert not drop_statements(statements)
    assert not backfill_statements(statements)


def test_the_model_declares_the_same_columns_and_check() -> None:
    table = WorkArtifactEdge.__table__
    assert all(table.c[name].nullable for name in _COLUMNS)
    [check] = [c for c in table.constraints if c.name == _CHECK]
    assert str(check.sqltext) in _PATH.read_text(encoding="utf-8")


def test_upgrade_downgrade_upgrade() -> None:
    admin_url = admin_url_or_skip(fail_in_ci=True)
    root = backend_root()
    parent = load_revision_module(_PATH, "plan_library_14_parent").down_revision

    with ephemeral_database(admin_url, "planlib_edgefix") as (engine, db_url):
        run_alembic(root, db_url, "upgrade", parent)
        source, target, edge = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        with engine.begin() as conn:
            for artifact in (source, target):
                conn.execute(
                    text(
                        "INSERT INTO agent.work_artifacts "
                        "(id, kind, slug, title, status, body, content_sha256) "
                        "VALUES (:id, 'plan', :slug, 't', 's', 'b', :sha)"
                    ),
                    {"id": artifact, "slug": str(artifact), "sha": "0" * 64},
                )
            conn.execute(
                text(
                    "INSERT INTO agent.work_artifact_edges "
                    "(id, from_id, to_id, relation) VALUES (:id, :s, :t, 'feeds')"
                ),
                {"id": edge, "s": source, "t": target},
            )

        for _ in range(2):
            run_alembic(root, db_url, "upgrade", _REVISION)
            for name, data_type in _COLUMNS.items():
                info = column_info(engine, "work_artifact_edges", name, "agent")
                assert info is not None, name
                assert info == (data_type, "YES", None)
            assert constraint_state(engine, "work_artifact_edges", _CHECK, "agent")
            with engine.connect() as conn:
                row = conn.execute(
                    text(
                        f"SELECT {', '.join(_COLUMNS)} FROM agent.work_artifact_edges"
                        " WHERE id = :id"
                    ),
                    {"id": edge},
                ).one()
            assert set(row) == {None}
            with pytest.raises(IntegrityError, match=_CHECK), engine.begin() as conn:
                conn.execute(
                    text("UPDATE agent.work_artifact_edges SET source = 'other'")
                )
            with engine.begin() as conn:
                conn.execute(
                    text("UPDATE agent.work_artifact_edges SET source = 'corrected'")
                )
            run_alembic(root, db_url, "downgrade", parent)
            for name in _COLUMNS:
                assert column_info(engine, "work_artifact_edges", name, "agent") is None
