"""``project_webgraph_01`` keeps every child row and only validates a key that holds.

Runs the revision alone, on hand-made copies of the tables it touches. That the
whole chain ends where the models say is ``test_models_match_migrations.py``'s job.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Iterator

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    ephemeral_database,
    load_revision_module,
)

_MODULE = load_revision_module(
    backend_root()
    / "alembic/versions/project_webgraph_01_recording_and_ui_bridge_tables.py",
    "project_webgraph_01_under_test",
)
_CHILDREN = {child: column for child, column, _ in _MODULE._CHILD_KEYS}


@pytest.fixture
def engine() -> Iterator[Engine]:
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "webgraph_01") as (
        engine,
        _,
    ):
        with engine.begin() as conn:
            for statement in (
                "CREATE SCHEMA project",
                "CREATE SCHEMA auth",
                "CREATE TABLE auth.users (id uuid PRIMARY KEY)",
                "CREATE TABLE project.projects (id uuid PRIMARY KEY)",
                "CREATE TABLE project.ui_bridge_state_configs (id uuid PRIMARY KEY)",
                "CREATE TYPE recordingstatus AS ENUM ('UPLOADED')",
                "CREATE TYPE processingphase AS ENUM ('COMPLETED')",
                *(
                    f"CREATE TABLE project.{child} ({column} uuid)"
                    for child, column in _CHILDREN.items()
                ),
            ):
                conn.execute(text(statement))
        yield engine


def _run(engine: Engine, step: Callable[[], None]) -> None:
    with engine.connect() as conn:
        context = MigrationContext.configure(conn)
        with context.begin_transaction(), Operations.context(context):
            step()


def _validated(engine: Engine) -> dict[str, bool]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT c.relname, k.convalidated FROM pg_constraint k "
                "JOIN pg_class c ON c.oid = k.conrelid "
                "WHERE k.contype = 'f' AND c.relname = ANY(:children)"
            ),
            {"children": list(_CHILDREN)},
        )
        return dict(rows.all())


def test_an_orphan_is_kept_and_leaves_only_its_own_key_unvalidated(
    engine: Engine,
) -> None:
    orphan = uuid.uuid4()
    with engine.begin() as conn:
        conn.execute(
            text("INSERT INTO project.recording_frames VALUES (:id)"), {"id": orphan}
        )

    _run(engine, _MODULE.upgrade)

    assert _validated(engine) == {c: c != "recording_frames" for c in _CHILDREN}
    with engine.connect() as conn:
        kept = conn.scalars(text("SELECT recording_id FROM project.recording_frames"))
        assert list(kept) == [orphan]
    with pytest.raises(IntegrityError), engine.begin() as conn:
        conn.execute(
            text("INSERT INTO project.recording_frames VALUES (gen_random_uuid())")
        )


def test_a_second_run_keeps_the_rows_and_a_downgrade_removes_only_its_own_tables(
    engine: Engine,
) -> None:
    _run(engine, _MODULE.upgrade)
    with engine.begin() as conn:
        conn.execute(
            text(
                "WITH c AS (INSERT INTO project.ui_bridge_state_configs "
                "VALUES (gen_random_uuid()) RETURNING id) "
                "INSERT INTO project.ui_bridge_config_transitions (config_id, "
                "transition_id, name, path_cost, stays_visible, created_at, updated_at)"
                " SELECT id, 't', 't', 1, false, now(), now() FROM c"
            )
        )

    _run(engine, _MODULE.upgrade)
    assert _validated(engine) == dict.fromkeys(_CHILDREN, True)
    with engine.connect() as conn:
        assert conn.scalar(
            text("SELECT count(*) FROM project.ui_bridge_config_transitions")
        )

    _run(engine, _MODULE.downgrade)
    with engine.connect() as conn:
        left = set(
            conn.scalars(
                text("SELECT tablename FROM pg_tables WHERE schemaname = 'project'")
            )
        )
        types = conn.scalar(
            text(
                "SELECT count(*) FROM pg_type "
                "WHERE typname IN ('recordingstatus', 'processingphase')"
            )
        )
    assert left == {"projects", "ui_bridge_state_configs", *_CHILDREN}
    assert types == 2
