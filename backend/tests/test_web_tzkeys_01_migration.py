"""``web_tzkeys_01`` keeps every moment and row, and validates only a key that holds.

Runs the revision alone, on hand-made copies of the tables it touches. That the
whole chain ends where the models say is ``test_models_match_migrations.py``'s job.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from datetime import UTC, datetime

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError, OperationalError

from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    ephemeral_database,
    load_revision_module,
)

_MODULE = load_revision_module(
    backend_root() / "alembic/versions/web_tzkeys_01_timestamps_and_foreign_keys.py",
    "web_tzkeys_01_under_test",
)


@pytest.fixture
def engine() -> Iterator[Engine]:
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "tzkeys_01") as (
        engine,
        _,
    ):
        with engine.begin() as conn:
            for statement in (
                "CREATE SCHEMA project",
                "CREATE SCHEMA auth",
                "CREATE TABLE auth.users (created_at timestamp, updated_at timestamp, "
                "last_login_at timestamp)",
                "CREATE TABLE project.projects (id int PRIMARY KEY)",
                "CREATE TABLE project.unified_workflows (id int PRIMARY KEY)",
                "CREATE TABLE project.workflow_variables (id int PRIMARY KEY, "
                "project_id int CONSTRAINT fk_workflow_variables_project_id "
                "REFERENCES project.projects, created_at timestamp, "
                "updated_at timestamp)",
                "CREATE TABLE project.variable_history (variable_id int)",
                "CREATE TABLE project.scheduled_workflow_runs (workflow_id int)",
            ):
                conn.execute(text(statement))
        yield engine


def _run(engine: Engine, step: Callable[[], None], timezone: str = "UTC") -> None:
    with engine.connect() as conn:
        conn.execute(text(f"SET timezone = '{timezone}'"))
        conn.commit()
        context = MigrationContext.configure(conn)
        with context.begin_transaction(), Operations.context(context):
            step()


def _keys(engine: Engine) -> dict[str, tuple[bool, str]]:
    """Each key: whether it is validated, and its ``ON DELETE`` action."""
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT conname, convalidated, confdeltype::text "
                "FROM pg_constraint WHERE contype = 'f'"
            )
        )
        return {name: (valid, action) for name, valid, action in rows}


def test_an_orphan_is_kept_and_leaves_only_its_own_key_unvalidated(
    engine: Engine, caplog: pytest.LogCaptureFixture
) -> None:
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO project.scheduled_workflow_runs VALUES (7)"))

    with caplog.at_level("WARNING", _MODULE.logger.name):
        _run(engine, _MODULE.upgrade)
    assert ["1 row(s)" in message for message in caplog.messages] == [True]
    _run(engine, _MODULE.upgrade)

    assert _keys(engine) == {
        "fk_workflow_variables_project_id": (True, "c"),
        "variable_history_variable_id_fkey": (True, "c"),
        "scheduled_workflow_runs_workflow_id_fkey": (False, "c"),
    }
    with engine.connect() as conn:
        kept = conn.scalar(
            text("SELECT workflow_id FROM project.scheduled_workflow_runs")
        )
        assert kept == 7
    with pytest.raises(IntegrityError), engine.begin() as conn:
        conn.execute(text("INSERT INTO project.scheduled_workflow_runs VALUES (8)"))

    _run(engine, _MODULE.downgrade)
    assert _keys(engine) == {"fk_workflow_variables_project_id": (True, "a")}


def test_it_does_not_hold_the_users_table_while_it_waits_for_another(
    engine: Engine,
) -> None:
    with engine.connect() as reader:
        reader.execute(text("SELECT * FROM project.workflow_variables"))
        with pytest.raises(OperationalError, match="lock timeout"):
            _run(engine, _MODULE.upgrade)

    with engine.connect() as conn:
        converted = conn.scalar(
            text(
                "SELECT data_type FROM information_schema.columns "
                "WHERE table_schema = 'auth' AND column_name = 'created_at'"
            )
        )
    assert converted == "timestamp with time zone"  # committed before the wait

    _run(engine, _MODULE.upgrade)
    assert len(_keys(engine)) == 3


@pytest.mark.parametrize("timezone", ["UTC", "Europe/Berlin", "Asia/Tokyo"])
def test_a_stored_moment_does_not_move(engine: Engine, timezone: str) -> None:
    """Rows from before the server move hold UTC; later ones hold the server's zone."""
    before_move = datetime(2026, 12, 17, 17, 34, tzinfo=UTC)
    after_move = datetime(2026, 12, 17, 21, 4, tzinfo=UTC)
    with engine.begin() as conn:
        for zone, moment in (("UTC", before_move), (timezone, after_move)):
            conn.execute(text(f"SET LOCAL timezone = '{zone}'"))
            conn.execute(
                text("INSERT INTO auth.users VALUES (CAST(:m AS timestamptz))"),
                {"m": moment},
            )

    def created_at() -> list[datetime]:
        with engine.connect() as conn:
            query = text("SELECT created_at FROM auth.users ORDER BY 1")
            return list(conn.scalars(query))

    stored = created_at()
    for _ in range(2):
        _run(engine, _MODULE.upgrade, timezone)
        _run(engine, _MODULE.upgrade, timezone)  # a repeated run moves nothing
        assert created_at() == [before_move, after_move]
        _run(engine, _MODULE.downgrade, timezone)
        assert created_at() == stored
