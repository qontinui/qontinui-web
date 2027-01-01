"""`POST /projects/{project_id}/import` as the web app sends it.

The body is `{"configuration": ..., "merge": ...}`. These tests replace the two
project queries, so they need no database.
"""

from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, cast
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI

from app.api.deps import get_async_db, get_current_active_user_async
from app.api.v1.endpoints import export
from app.services.export_import import ExportImportService

OWNER = SimpleNamespace(id=uuid4(), is_superuser=False)
MAIN = {"name": "Main", "automationEnabled": True}


def _configuration(state: str) -> dict[str, Any]:
    return {
        "version": "2.12.0",
        "metadata": {
            "name": "Generated",
            "created": "2026-01-01T00:00:00Z",
            "modified": "2026-01-01T00:00:00Z",
        },
        "images": [],
        "workflows": [],
        "states": [
            {
                "id": state,
                "name": state,
                "stateImages": [],
                "position": {"x": 0, "y": 0},
            }
        ],
        "transitions": [],
        "categories": [MAIN],
    }


class _Import:
    """The import door of one project, which holds a state named `old`."""

    def __init__(self, client: httpx.AsyncClient, project: SimpleNamespace) -> None:
        self.client = client
        self.project = project

    async def send(self, body: dict[str, Any]) -> httpx.Response:
        return await self.client.post(f"/projects/{self.project.id}/import", json=body)

    @property
    def states(self) -> list[str]:
        return [state["id"] for state in self.project.configuration["states"]]


@pytest_asyncio.fixture
async def door(monkeypatch: pytest.MonkeyPatch) -> AsyncGenerator[_Import, None]:
    project = SimpleNamespace(
        id=uuid4(), owner_id=OWNER.id, configuration=_configuration("old")
    )

    async def get_project(_db: Any, project_id: Any) -> SimpleNamespace | None:
        return project if project_id == project.id else None

    async def update_project(_db: Any, stored: Any, update: Any) -> Any:
        stored.configuration = update.configuration
        return stored

    monkeypatch.setattr(export, "get_project", get_project)
    monkeypatch.setattr(export, "update_project", update_project)

    app = FastAPI()
    app.dependency_overrides[get_async_db] = lambda: None
    app.dependency_overrides[get_current_active_user_async] = lambda: OWNER
    app.include_router(export.router, prefix="/projects")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield _Import(client, project)


@pytest.mark.asyncio
async def test_import_accepts_configuration_and_merge(door: _Import) -> None:
    response = await door.send({"configuration": _configuration("new"), "merge": True})

    assert response.status_code == 200, response.text
    assert response.json() == {
        "success": True,
        "message": "Configuration imported successfully",
        "project_id": str(door.project.id),
    }
    assert door.states == ["old", "new"]


@pytest.mark.asyncio
async def test_merge_keeps_what_the_project_says_about_itself(door: _Import) -> None:
    own = {
        "name": "My project",
        "author": "Ann",
        "created": "2025-05-05T00:00:00Z",
        "modified": "2025-05-05T00:00:00Z",
        "tags": ["login"],
        "description": "",
        "license": None,
    }
    door.project.configuration["metadata"] = own
    imported = _configuration("new")
    imported["metadata"]["description"] = "Made by a generator"
    imported["metadata"]["license"] = "MIT"

    response = await door.send({"configuration": imported, "merge": True})

    assert response.status_code == 200, response.text
    merged = dict(door.project.configuration["metadata"])
    assert merged.pop("modified") > "2026-01-01"
    assert merged == {
        "name": "My project",
        "author": "Ann",
        "created": "2025-05-05T00:00:00Z",
        "tags": ["login"],
        "description": "Made by a generator",
        "license": "MIT",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("own", "imported", "merged"),
    [
        ("2.0.0", "2.12.0", "2.0.0"),
        ("2.12.0", "2.9.0", "2.9.0"),
        (None, "2.12.0", "2.12.0"),
    ],
)
async def test_merge_has_the_older_version_of_the_content_it_holds(
    door: _Import, own: str | None, imported: str, merged: str
) -> None:
    if own is None:
        door.project.configuration = {"version": "1.0.0"}
    else:
        door.project.configuration["version"] = own
    configuration = {**_configuration("new"), "version": imported}

    response = await door.send({"configuration": configuration, "merge": True})

    assert response.status_code == 200, response.text
    assert door.project.configuration["version"] == merged


@pytest.mark.asyncio
async def test_merge_into_content_without_a_version_has_the_imported_one(
    door: _Import,
) -> None:
    del door.project.configuration["version"]

    response = await door.send({"configuration": _configuration("new"), "merge": True})

    assert response.status_code == 200, response.text
    assert door.project.configuration["version"] == "2.12.0"


def test_merge_has_the_current_format_when_no_version_is_stated() -> None:
    stored, imported = _configuration("old"), _configuration("new")
    del stored["version"], imported["version"]

    merged = ExportImportService()._merge_configurations(stored, imported)

    assert merged["version"] == "2.0.0"


def test_export_of_content_without_a_version_has_the_current_format() -> None:
    stored = _configuration("old")
    del stored["version"]
    now = datetime.now(UTC)
    project = SimpleNamespace(
        name="Mine", description="", configuration=stored, created_at=now
    )

    exported = ExportImportService().export_project(
        cast(Any, project), cast(Any, SimpleNamespace(username="ann"))
    )

    assert exported["version"] == "2.0.0"


def test_a_new_configuration_has_the_current_format() -> None:
    service = ExportImportService()

    configuration = service._get_default_configuration()

    assert configuration["version"] == "2.0.0"
    assert service.validator.validate_configuration(configuration).errors == []


@pytest.mark.asyncio
async def test_merge_accepts_a_project_as_the_editor_stores_it(door: _Import) -> None:
    """The editor stores an image by URL, which an exported file never does."""
    image = {"id": "i", "name": "a.png", "url": "https://images.test/a.png"}
    door.project.configuration["images"] = [image]

    response = await door.send({"configuration": _configuration("new"), "merge": True})

    assert response.status_code == 200, response.text
    assert door.project.configuration["images"] == [image]


@pytest.mark.asyncio
@pytest.mark.parametrize("merge", [{}, {"merge": False}])
async def test_import_replaces_the_configuration_unless_told_to_merge(
    door: _Import, merge: dict[str, bool]
) -> None:
    response = await door.send({"configuration": _configuration("new"), **merge})

    assert response.status_code == 200, response.text
    assert door.states == ["new"]


@pytest.mark.asyncio
async def test_a_bare_configuration_is_refused(door: _Import) -> None:
    response = await door.send(_configuration("new"))

    assert response.status_code == 422, response.text
    assert door.states == ["old"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("stored", "merged"),
    [
        pytest.param(
            [{"name": "Main", "automationEnabled": False}],
            [{"name": "Main", "automationEnabled": False}],
            id="a stored category keeps its setting",
        ),
        pytest.param(
            [{"name": "Checks", "automationEnabled": False}],
            [{"name": "Checks", "automationEnabled": False}, MAIN],
            id="a new category is added",
        ),
        pytest.param(
            ["Main", "Checks"],
            [MAIN, {"name": "Checks", "automationEnabled": False}],
            id="a stored plain name is read as the editor reads it",
        ),
    ],
)
async def test_merge_joins_categories_by_name(
    door: _Import, stored: list[Any], merged: list[Any]
) -> None:
    door.project.configuration["categories"] = stored

    response = await door.send({"configuration": _configuration("new"), "merge": True})

    assert response.status_code == 200, response.text
    assert door.project.configuration["categories"] == merged
