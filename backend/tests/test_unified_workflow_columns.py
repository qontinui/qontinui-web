"""Twelve columns the runner writes are read, kept and written by web.

Web used to keep these fields only in ``definition``. The revision tested here copies
those values to the columns before web starts to prefer the columns.
"""

import json
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.unified_workflow import UnifiedWorkflow
from app.models.user import User
from app.services.unified_workflow_service import UnifiedWorkflowService
from tests._alembic_harness import (
    admin_url_or_skip,
    backend_root,
    ephemeral_database,
    load_revision_module,
    run_alembic,
)

_SERVICE = UnifiedWorkflowService()
_REVISION_ID = "uw_definition_columns_01"
_REVISION = (
    backend_root()
    / "alembic/versions"
    / "uw_definition_columns_01_copy_web_only_values.py"
)

# Column: its name in the canonical type, its default there, and another value.
_COLUMNS: dict[str, tuple[str, Any, Any]] = {
    "completion_prompts_first": ("completionPromptsFirst", False, True),
    "is_favorite": ("isFavorite", False, True),
    "ai_reviewed": ("aiReviewed", True, False),
    "strict_cwd": ("strictCwd", False, True),
    "enforce_token_budget": ("enforceTokenBudget", False, True),
    "flow_control_json": ("flowControlJson", None, '{"a": 1}'),
    "phase_timeouts_json": ("phaseTimeoutsJson", None, '{"setup": 5}'),
    "tool_tags": ("toolTags", [], ["git", "é"]),
    "dependency_graph": ("dependencyGraph", None, {"a": ["b"]}),
    "cost_annotations": ("costAnnotations", None, {"usd": 1.5}),
    "quality_report": ("qualityReport", None, {"score": 0}),
    "acceptance_criteria": ("acceptanceCriteria", None, [{"id": "c1"}]),
}
_JSON_COLUMNS = (
    "tool_tags",
    "dependency_graph",
    "cost_annotations",
    "quality_report",
    "acceptance_criteria",
)

_LOOP_ENGINE = "removed by plan 2026-11-19-delete-the-runner-ai-workflow-loop-engine"
_NOT_MAPPED = {
    "workflow_architecture": _LOOP_ENGINE,
    "rollback_policy": _LOOP_ENGINE,
    "htn_enabled": _LOOP_ENGINE,
    "htn_ui_bridge_url": _LOOP_ENGINE,
    "htn_state_machine_path": _LOOP_ENGINE,
    "description_embedding": "the runner's search index",
    "example_status": "the runner's example library",
    "sync_pending": "the runner's own sync state",
    "source_file_path": "where the runner imported a slash command from",
    "source_content_hash": "whether that slash command has changed",
    "source_yaml": "the YAML the runner compiled the workflow from",
}


def _as_stored(column: str, value: Any) -> Any:
    return json.dumps(value) if column in _JSON_COLUMNS else value


_RUNNER_VALUES = {
    column: _as_stored(column, value) for column, (_, _, value) in _COLUMNS.items()
}
_CANONICAL = {key: value for key, _, value in _COLUMNS.values()}
_DEFAULTS = {key: default for key, default, _ in _COLUMNS.values()}


async def _insert(
    session: AsyncSession, owner: User, columns: dict[str, Any]
) -> uuid.UUID:
    workflow = uuid.uuid4()
    values = {"id": workflow, "name": "w", "created_by_user_id": owner.id, **columns}
    await session.execute(
        text(
            f"INSERT INTO project.unified_workflows ({', '.join(values)}) "
            f"VALUES ({', '.join(f':{name}' for name in values)})"
        ),
        values,
    )
    return workflow


async def _columns(session: AsyncSession, workflow: Any) -> dict[str, Any]:
    row = await session.execute(
        text(
            f"SELECT {', '.join(_COLUMNS)} FROM project.unified_workflows "
            "WHERE id = :id"
        ),
        {"id": uuid.UUID(str(workflow))},
    )
    return dict(row.mappings().one())


def _fields(workflow: dict[str, Any]) -> dict[str, Any]:
    return {key: workflow[key] for key in _CANONICAL}


@pytest.mark.asyncio
async def test_what_the_runner_writes_is_returned_and_kept(
    async_db_session: AsyncSession, test_user: User
) -> None:
    workflow = await _insert(async_db_session, test_user, _RUNNER_VALUES)
    args = async_db_session, workflow
    assert _fields(await _SERVICE.get_workflow(*args, test_user.id)) == _CANONICAL

    copy = await _SERVICE.duplicate_workflow(*args, test_user.id)
    assert _fields(copy) == _CANONICAL

    updated = await _SERVICE.update_workflow(*args, {"description": "d"}, test_user.id)
    assert _fields(updated) == _CANONICAL
    assert await _columns(*args) == _RUNNER_VALUES


@pytest.mark.asyncio
async def test_what_web_writes_is_in_the_columns_as_the_runner_reads_it(
    async_db_session: AsyncSession, test_user: User
) -> None:
    created = await _SERVICE.create_workflow(
        async_db_session, {"name": "w", **_CANONICAL}, test_user.id
    )
    stored = await _columns(async_db_session, created["id"])
    for column, (_, _, value) in _COLUMNS.items():
        read = stored[column]
        assert (json.loads(read) if column in _JSON_COLUMNS else read) == value, column


@pytest.mark.asyncio
async def test_an_unset_column_reads_as_the_default(
    async_db_session: AsyncSession, test_user: User
) -> None:
    unset = await _insert(async_db_session, test_user, {})
    read = await _SERVICE.get_workflow(async_db_session, unset, test_user.id)
    assert _fields(read) == _DEFAULTS


@pytest.mark.asyncio
@pytest.mark.parametrize("stored", ["", "{not json"])
async def test_text_that_is_not_json_reads_as_none_and_is_left_alone(
    async_db_session: AsyncSession, test_user: User, stored: str
) -> None:
    bad = dict.fromkeys(_JSON_COLUMNS, stored)
    workflow = await _insert(async_db_session, test_user, bad)
    read = await _SERVICE.update_workflow(
        async_db_session, workflow, {"description": "d"}, test_user.id
    )
    for column in _JSON_COLUMNS:
        key, default, _ = _COLUMNS[column]
        assert read[key] == default, column
    after = await _columns(async_db_session, workflow)
    assert {name: after[name] for name in _JSON_COLUMNS if name != "tool_tags"} == {
        name: stored for name in _JSON_COLUMNS if name != "tool_tags"
    }


# ---------------------------------------------------------------------------
# The revision, and the migrated table
# ---------------------------------------------------------------------------

_OTHER = {
    "tool_tags": '["runner"]',
    "dependency_graph": '{"runner": 1}',
    "cost_annotations": '{"runner": 1}',
    "quality_report": '{"runner": 1}',
    "acceptance_criteria": "[]",
    "flow_control_json": "runner",
    "phase_timeouts_json": "runner",
}
_WRONG_TYPE = {
    key: 1 if isinstance(value, bool | str) or key == "toolTags" else None
    for key, value in _CANONICAL.items()
}
# What a row holds before: its ``definition`` and the columns the runner set.
_ROWS: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {
    "web only": (_CANONICAL, {}),
    "web only, snake case": ({name: v[2] for name, v in _COLUMNS.items()}, {}),
    "null columns": (
        _CANONICAL,
        {name: None for name in _COLUMNS if name != "completion_prompts_first"},
    ),
    "set by the runner": (_DEFAULTS | _CANONICAL, _OTHER),
    "runner booleans": (
        _DEFAULTS,
        {name: v[2] for name, v in _COLUMNS.items() if isinstance(v[2], bool)},
    ),
    "wrong types": (_WRONG_TYPE, {}),
    "nothing": ({}, {}),
}


def _read(engine: Engine) -> dict[str, dict[str, Any]]:
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                f"SELECT name, updated_at, {', '.join(_COLUMNS)} "
                "FROM project.unified_workflows"
            )
        ).mappings()
        return {
            row["name"]: {
                column: json.loads(value)
                if column in _JSON_COLUMNS and value is not None
                else value
                for column, value in row.items()
                if column != "name"
            }
            for row in rows
        }


@pytest.fixture(scope="module")
def migrated() -> Iterator[tuple[Engine, dict[str, Any], dict[str, Any], str]]:
    """The migrated database, with the rows before and after the revision."""
    admin = admin_url_or_skip(fail_in_ci=True)
    parent = load_revision_module(_REVISION, f"_test_{_REVISION_ID}").down_revision
    with ephemeral_database(admin, "uw_columns") as (engine, url):
        run_alembic(backend_root(), url, "upgrade", parent)
        with engine.begin() as connection:
            for name, (definition, columns) in _ROWS.items():
                values = {
                    "id": uuid.uuid4(),
                    "name": name,
                    "definition": json.dumps(definition),
                    **columns,
                }
                connection.execute(
                    text(
                        f"INSERT INTO project.unified_workflows ({', '.join(values)}) "
                        f"VALUES ({', '.join(f':{key}' for key in values)})"
                    ),
                    values,
                )
        before = _read(engine)
        run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
        yield engine, before, _read(engine), url


def test_the_revision_copies_only_what_web_alone_holds(migrated: Any) -> None:
    _, before, after, _ = migrated
    copied = {column: value for column, (_, _, value) in _COLUMNS.items()}
    for row in ("web only", "web only, snake case", "null columns"):
        kept = {"updated_at": before[row]["updated_at"]}
        assert after[row] == copied | kept, row
    for row in ("runner booleans", "wrong types", "nothing"):
        assert after[row] == before[row], row
    row = "set by the runner"
    assert {name: after[row][name] for name in _OTHER} == {
        name: before[row][name] for name in _OTHER
    }


def test_a_second_run_changes_nothing(migrated: Any) -> None:
    engine, _, after, url = migrated
    parent = load_revision_module(_REVISION, f"_test_{_REVISION_ID}").down_revision
    run_alembic(backend_root(), url, "downgrade", parent)
    assert _read(engine) == after
    versions = text("SELECT name, xmin::text FROM project.unified_workflows")
    with engine.connect() as connection:
        written = sorted(map(tuple, connection.execute(versions)))
    run_alembic(backend_root(), url, "upgrade", _REVISION_ID)
    with engine.connect() as connection:
        assert sorted(map(tuple, connection.execute(versions))) == written


def test_every_migrated_column_is_mapped_or_named(migrated: Any) -> None:
    """A column web neither maps nor names here is a value it would hide."""
    engine = migrated[0]
    run_alembic(backend_root(), migrated[3], "upgrade", "heads")
    columns = {
        column["name"]
        for column in inspect(engine).get_columns("unified_workflows", schema="project")
    }
    mapped = {column.name for column in UnifiedWorkflow.__table__.columns}
    assert columns - mapped == set(_NOT_MAPPED)
