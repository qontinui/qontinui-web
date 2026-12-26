"""``project_taskrun_fk_01`` keeps every row and only validates a key that holds.

Runs the revision alone, on hand-made copies of the tables it alters. That the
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
    backend_root() / "alembic/versions/project_taskrun_fk_01_text_task_run_ids.py",
    "project_taskrun_fk_01_under_test",
)
_TABLES = list(_MODULE._ON_DELETE)


@pytest.fixture
def engine() -> Iterator[Engine]:
    with ephemeral_database(admin_url_or_skip(fail_in_ci=True), "taskrun_fk_01") as (
        engine,
        _,
    ):
        with engine.begin() as conn:
            conn.execute(text("CREATE SCHEMA project"))
            conn.execute(text("CREATE TABLE project.task_runs (id text PRIMARY KEY)"))
            for table in _TABLES:
                conn.execute(
                    text(f"CREATE TABLE project.{table} (id int, task_run_id uuid)")
                )
        yield engine


def _run(engine: Engine, step: Callable[[], None]) -> None:
    with engine.connect() as conn:
        context = MigrationContext.configure(conn)
        with context.begin_transaction(), Operations.context(context):
            step()


def _add_rows(engine: Engine, run_id: uuid.UUID, tables: list[str]) -> None:
    with engine.begin() as conn:
        for table in tables:
            conn.execute(
                text(f"INSERT INTO project.{table} VALUES (1, :run)"), {"run": run_id}
            )


def _add_run(engine: Engine) -> uuid.UUID:
    run_id = uuid.uuid4()
    with engine.begin() as conn:
        conn.execute(
            text("INSERT INTO project.task_runs VALUES (:id)"), {"id": str(run_id)}
        )
    return run_id


def _validated(engine: Engine) -> dict[str, bool]:
    with engine.connect() as conn:
        rows = conn.execute(
            text(
                "SELECT c.relname, k.convalidated FROM pg_constraint k "
                "JOIN pg_class c ON c.oid = k.conrelid WHERE k.contype = 'f'"
            )
        )
        return dict(rows.all())


def _run_ids(engine: Engine, table: str) -> list[object]:
    with engine.connect() as conn:
        return list(conn.scalars(text(f"SELECT task_run_id FROM project.{table}")))


def test_rows_keep_their_run_and_every_key_is_validated(engine: Engine) -> None:
    run_id = _add_run(engine)
    _add_rows(engine, run_id, _TABLES)

    _run(engine, _MODULE.upgrade)

    assert _validated(engine) == dict.fromkeys(_TABLES, True)
    assert [_run_ids(engine, t) for t in _TABLES] == [[str(run_id)]] * len(_TABLES)

    with engine.begin() as conn:
        conn.execute(text("DELETE FROM project.task_runs"))
    assert {t: _run_ids(engine, t) for t in _TABLES} == {
        "task_run_sessions": [],
        "task_run_automations": [],
        "task_run_verification_results": [],
        "error_monitor_entries": [None],
    }


def test_an_orphan_is_kept_and_leaves_only_its_own_key_unvalidated(
    engine: Engine,
) -> None:
    orphan = uuid.uuid4()
    _add_rows(engine, orphan, ["task_run_sessions"])

    _run(engine, _MODULE.upgrade)

    assert _validated(engine) == {t: t != "task_run_sessions" for t in _TABLES}
    assert _run_ids(engine, "task_run_sessions") == [str(orphan)]
    with pytest.raises(IntegrityError), engine.begin() as conn:
        conn.execute(text("INSERT INTO project.task_run_sessions VALUES (2, 'gone')"))


def test_it_can_run_again_and_be_reversed(engine: Engine) -> None:
    run_id = _add_run(engine)
    _add_rows(engine, run_id, _TABLES)

    _run(engine, _MODULE.upgrade)
    _run(engine, _MODULE.upgrade)
    assert _validated(engine) == dict.fromkeys(_TABLES, True)

    _run(engine, _MODULE.downgrade)
    assert _validated(engine) == {}
    assert [_run_ids(engine, t) for t in _TABLES] == [[run_id]] * len(_TABLES)


def test_it_finishes_after_a_crash_between_the_two_steps(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_id = _add_run(engine)
    _add_rows(engine, run_id, _TABLES)

    def crash(_table: str) -> None:
        raise RuntimeError("crash")

    with monkeypatch.context() as patched:
        patched.setattr(_MODULE, "_validate_unless_orphaned", crash)
        with pytest.raises(RuntimeError, match="crash"):
            _run(engine, _MODULE.upgrade)
    # The first step was committed: every key exists and none is validated.
    assert _validated(engine) == dict.fromkeys(_TABLES, False)

    _run(engine, _MODULE.upgrade)

    assert _validated(engine) == dict.fromkeys(_TABLES, True)
    assert [_run_ids(engine, t) for t in _TABLES] == [[str(run_id)]] * len(_TABLES)
