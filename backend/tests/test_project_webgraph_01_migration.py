"""``project_webgraph_01`` keeps every child row and only validates a key that holds.

Runs the revision alone, on hand-made copies of the tables it touches. That the
whole chain ends where the models say is ``test_models_match_migrations.py``'s job.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable, Iterator
from contextlib import contextmanager

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError, OperationalError, ProgrammingError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    ephemeral_database,
    load_revision_module,
    table_exists,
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
        # A lock wait that nothing else ends fails the test instead of hanging it.
        conn.execute(text("SET statement_timeout = '30s'"))
        conn.commit()
        context = MigrationContext.configure(conn)
        with context.begin_transaction(), Operations.context(context):
            step()


@contextmanager
def _held(engine: Engine, lock: str) -> Iterator[None]:
    """Another session holds ``lock`` while the body runs."""
    with engine.begin() as other:
        other.execute(text(f"LOCK TABLE {lock} MODE"))
        yield


@contextmanager
def _stopped_by(engine: Engine, lock: str) -> Iterator[None]:
    """What runs inside gives up waiting for ``lock``, which another session holds."""
    with (
        _held(engine, lock),
        pytest.raises(OperationalError, match="due to lock timeout"),
    ):
        yield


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


def test_an_open_write_to_users_stops_it_and_nothing_changes(engine: Engine) -> None:
    with _stopped_by(engine, "auth.users IN ROW EXCLUSIVE"):
        _run(engine, _MODULE.upgrade)
    assert not table_exists(engine, "project", "state_discovery_recordings")

    _run(engine, _MODULE.upgrade)
    with _stopped_by(engine, "auth.users IN ROW EXCLUSIVE"):
        _run(engine, _MODULE.downgrade)
    assert _validated(engine) == dict.fromkeys(_CHILDREN, True)


def test_an_open_write_to_a_child_stops_it_after_the_tables_are_committed(
    engine: Engine,
) -> None:
    """So no write to users or projects waits for that one."""
    with _stopped_by(engine, f"project.{list(_CHILDREN)[-1]} IN ROW EXCLUSIVE"):
        _run(engine, _MODULE.upgrade)
    assert table_exists(engine, "project", "state_discovery_recordings")

    _run(engine, _MODULE.upgrade)
    assert _validated(engine) == dict.fromkeys(_CHILDREN, True)


def test_open_reads_of_the_children_do_not_stop_it(engine: Engine) -> None:
    children = ", ".join(f"project.{child}" for child in _CHILDREN)
    with _held(engine, f"{children} IN ACCESS SHARE"):
        _run(engine, _MODULE.upgrade)
    assert _validated(engine) == dict.fromkeys(_CHILDREN, True)


def test_a_key_that_a_crash_left_unvalidated_is_validated_by_the_next_run(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    def crash(*_: str) -> None:
        raise RuntimeError("crash")

    with monkeypatch.context() as patch, pytest.raises(RuntimeError, match="crash"):
        patch.setattr(_MODULE, "_validate_unless_orphaned", crash)
        _run(engine, _MODULE.upgrade)
    assert _validated(engine) == {"recording_frames": False}

    _run(engine, _MODULE.upgrade)
    assert _validated(engine) == dict.fromkeys(_CHILDREN, True)


def test_a_key_of_that_name_to_another_table_is_not_taken_for_its_own(
    engine: Engine,
) -> None:
    with engine.begin() as conn:
        conn.execute(
            text(
                "ALTER TABLE project.recording_frames "
                "ADD CONSTRAINT recording_frames_recording_id_fkey "
                "FOREIGN KEY (recording_id) REFERENCES project.projects (id)"
            )
        )
    with pytest.raises(ProgrammingError, match="already exists"):
        _run(engine, _MODULE.upgrade)
