"""The runner writes a workflow's columns and never its ``definition``."""

import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
import pytest_asyncio
from qontinui_schemas.api.execution import ActionType
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_active_user, get_async_db
from app.main import app
from app.models.action_execution import ActionExecutionType
from app.services.execution_run_service import _map_action_type_to_model
from app.services.unified_workflow_service import UnifiedWorkflowService

_SERVICE = UnifiedWorkflowService()
_STEPS = [{"id": "s1", "name": "open"}]


async def _insert(
    session: AsyncSession, cap: int | None, category: str | None
) -> uuid.UUID:
    workflow = uuid.uuid4()
    await session.execute(
        text(
            "INSERT INTO project.unified_workflows "
            "(id, name, setup_steps, max_iterations, category) VALUES "
            '(:id, \'w\', \'[{"id": "s1", "name": "open"}]\', :cap, :category)'
        ),
        {"id": workflow, "cap": cap, "category": category},
    )
    return workflow


@pytest_asyncio.fixture
async def workflow(async_db_session: AsyncSession) -> uuid.UUID:
    """A row as the runner inserts it: uncapped, with steps."""
    return await _insert(async_db_session, None, None)


@pytest_asyncio.fixture
async def client(
    async_db_session: AsyncSession, test_user: Any, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    """The API on the test's session, signed in as ``test_user``."""
    overrides = app.dependency_overrides
    monkeypatch.setitem(overrides, get_async_db, lambda: async_db_session)
    monkeypatch.setitem(overrides, current_active_user, lambda: test_user)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as api:
        yield api


def _kept(read: dict[str, Any]) -> tuple[Any, Any]:
    return read["setupSteps"], read["maxIterations"]


@pytest.mark.asyncio
async def test_it_reads_as_the_columns_say(
    async_db_session: AsyncSession, workflow: uuid.UUID
) -> None:
    read = await _SERVICE.get_workflow(async_db_session, workflow, uuid.uuid4())
    general = await _SERVICE.list_workflows(async_db_session, category="general")
    found = await _SERVICE.search_workflows(async_db_session, category="general")

    assert _kept(read) == (_STEPS, None)
    assert read["category"] == "general"
    for listed in (general, found):
        assert str(workflow) in [item["id"] for item in listed.items]


@pytest.mark.asyncio
async def test_an_update_keeps_its_steps_and_its_cap(
    async_db_session: AsyncSession, client: httpx.AsyncClient
) -> None:
    workflow = await _insert(async_db_session, 7, "general")
    response = await client.put(
        f"/api/v1/unified-workflows/{workflow}", json={"description": "d"}
    )
    assert response.status_code == 200, response.text
    updated = response.json()
    stored = await async_db_session.execute(
        text(
            "SELECT setup_steps, max_iterations FROM project.unified_workflows "
            "WHERE id = :id"
        ),
        {"id": workflow},
    )
    assert (updated["name"], updated["description"]) == ("w", "d")
    assert _kept(updated) == (_STEPS, 7)
    assert tuple(stored.one()) == (_STEPS, 7)


@pytest.mark.asyncio
async def test_a_later_edit_by_the_runner_is_read_and_survives_an_update(
    async_db_session: AsyncSession, workflow: uuid.UUID
) -> None:
    user = uuid.uuid4()
    patch = {"description": "d", "noColumn": 1, "maxIterations": 5}
    await _SERVICE.update_workflow(async_db_session, workflow, patch, user)
    await async_db_session.execute(
        text(
            "UPDATE project.unified_workflows "
            "SET setup_steps = '[]', max_iterations = NULL WHERE id = :id"
        ),
        {"id": workflow},
    )
    async_db_session.expire_all()

    read = await _SERVICE.get_workflow(async_db_session, workflow, user)
    updated = await _SERVICE.update_workflow(
        async_db_session, workflow, {"description": "e"}, user
    )

    for result in (read, updated):
        assert _kept(result) == ([], None)
        assert result["noColumn"] == 1


@pytest.mark.asyncio
async def test_a_copy_keeps_the_steps(
    async_db_session: AsyncSession, workflow: uuid.UUID, test_user: Any
) -> None:
    copy = await _SERVICE.duplicate_workflow(async_db_session, workflow, test_user.id)

    assert copy["name"] == "w (copy)"
    assert _kept(copy) == (_STEPS, None)


@pytest.mark.asyncio
async def test_a_field_sent_under_its_column_name_is_stored_once(
    async_db_session: AsyncSession, client: httpx.AsyncClient, test_user: Any
) -> None:
    workflow = await _insert(async_db_session, 7, "general")
    await async_db_session.execute(
        text(
            "UPDATE project.unified_workflows "
            "SET definition = '{\"max_iterations\": 3}' WHERE id = :id"
        ),
        {"id": workflow},
    )
    read = await _SERVICE.get_workflow(async_db_session, workflow, test_user.id)
    response = await client.put(
        f"/api/v1/unified-workflows/{workflow}", json={"max_iterations": 5}
    )
    assert response.status_code == 200, response.text
    updated = response.json()

    assert (read["maxIterations"], updated["maxIterations"]) == (7, 5)
    assert "max_iterations" not in read
    assert "max_iterations" not in updated


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "sent",
    [
        {"max_iterations": 5, "strict_cwd": True},
        {"max_iterations": 3, "maxIterations": 5, "strictCwd": True},
        {"maxIterations": 5, "max_iterations": 3, "strictCwd": True},
    ],
)
async def test_a_new_workflow_keeps_one_spelling_of_a_field(
    async_db_session: AsyncSession, test_user: Any, sent: dict[str, Any]
) -> None:
    created = await _SERVICE.create_workflow(
        async_db_session, {"name": "w", **sent}, test_user.id
    )
    assert (created["maxIterations"], created["strictCwd"]) == (5, True)
    assert not {"max_iterations", "strict_cwd"} & created.keys()


def test_a_wait_action_is_stored_as_wait() -> None:
    assert _map_action_type_to_model(ActionType.WAIT) is ActionExecutionType.WAIT
