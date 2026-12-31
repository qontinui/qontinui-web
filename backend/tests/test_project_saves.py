"""Every save of a project: nothing committed in between is lost, and it is told.

Each request has its own connection, so the row lock is a real one.
"""

from __future__ import annotations

import ast
import asyncio
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.endpoints import export, projects, rag_builder, versions
from app.crud import project as project_crud
from app.crud.discovery import accept_discovery
from app.models.discovery import Discovery
from app.models.extraction import ExtractionSession
from app.models.project import Project
from app.schemas.discovery import DiscoveryAcceptRequest
from app.services.export_import import ExportImportService
from app.services.rag_builder import rag_builder_service
from app.services.sync_broadcast import sync_broadcast
from app.services.version_history_service import VersionHistoryService
from tests._project_api import ProjectApi, project_api


def _configuration() -> dict[str, Any]:
    configuration = ExportImportService()._get_default_configuration()
    configuration["states"] = [
        {
            "id": "s1",
            "name": "Login",
            "stateImages": [{"id": "si1", "name": "logo", "patterns": []}],
        }
    ]
    return configuration


@pytest_asyncio.fixture
async def api(test_engine: Any) -> AsyncIterator[ProjectApi]:
    async with project_api(test_engine, _configuration()) as running:
        yield running


# ---------------------------------------------------------------------------
# The writers that store something derived from the project they read
# ---------------------------------------------------------------------------


async def _import_configuration(api: ProjectApi) -> None:
    configuration = ExportImportService()._get_default_configuration()
    configuration["metadata"]["name"] = "Imported"
    answer = await api.http.post(
        f"/projects/{api.project_id}/import",
        params={"merge": "true"},
        json=configuration,
    )
    assert answer.status_code == 200, answer.text


async def _import_states(api: ProjectApi) -> None:
    async with api.sessions() as db:
        session = ExtractionSession(
            project_id=api.project_id,
            source_urls=["https://example.com"],
            state_machine={"states": [{"id": "imported"}], "transitions": []},
        )
        db.add(session)
        await db.commit()
    answer = await api.http.post(f"/extractions/{session.id}/import-states", json={})
    assert answer.status_code == 200, answer.text
    assert answer.json()["imported_states"] == 1


async def _add_rag_element(api: ProjectApi) -> None:
    answer = await api.http.post(
        f"/rag/{api.project_id}/elements", json={"element_data": {"id": "e1"}}
    )
    assert answer.status_code < 300, answer.text


async def _store_embeddings(api: ProjectApi) -> None:
    result = {"state_image_id": "si1", "success": True, "ocr_text": "Sign in"}
    answer = await api.http.post(
        f"/rag/{api.project_id}/embedding-results",
        json={
            "project_id": str(api.project_id),
            "results": [result],
            "total_processed": 1,
            "successful": 1,
            "failed": 0,
        },
    )
    assert answer.status_code == 200, answer.text


async def _accept_discovery(api: ProjectApi) -> None:
    async with api.sessions() as db:
        discovery = Discovery(
            user_id=api.user.id,
            project_id=api.project_id,
            runner_id="r",
            config_id="c",
            discovery_type="new_transition",
            title="A new path",
            description="d",
            discovery_data={"from_state_id": "s1", "to_state_id": "s2"},
            evidence={},
            confidence=0.9,
            runs_observed=3,
            status="pending",
        )
        db.add(discovery)
        await db.commit()
        # A session can already hold the project when it accepts a discovery.
        held = await project_crud.get_project(db, api.project_id)
        accepted = await accept_discovery(
            db,
            discovery.id,  # type: ignore[arg-type]
            api.user.id,  # type: ignore[arg-type]
            DiscoveryAcceptRequest(apply_to_config=True),
        )
        assert held is not None
        assert accepted is not None and accepted.applied_to_config


Writer = Callable[[ProjectApi], Awaitable[None]]
Check = Callable[[dict[str, Any]], bool]

DERIVING_WRITERS: dict[str, tuple[Writer, Check]] = {
    "import": (_import_configuration, lambda c: c["metadata"]["name"] == "Imported"),
    "import_states": (
        _import_states,
        lambda c: "imported" in [state["id"] for state in c["states"]],
    ),
    "rag": (
        _add_rag_element,
        lambda c: c["rag_config"]["elements"] == [{"id": "e1"}],
    ),
    "embeddings": (_store_embeddings, lambda c: "Sign in" in str(c["states"][0])),
    "discovery": (_accept_discovery, lambda c: len(c["transitions"]) == 1),
}


def _after_the_first_read(
    monkeypatch: pytest.MonkeyPatch, then: Callable[[], Awaitable[Any]]
) -> None:
    """Run ``then`` once, right after a request has first read the project."""
    read = project_crud.get_project
    done = False

    async def reading(db: AsyncSession, project_id: UUID) -> Project | None:
        nonlocal done
        project = await read(db, project_id)
        if not done:
            done = True
            await then()
        return project

    for module in (project_crud, projects, versions, export, rag_builder):
        monkeypatch.setattr(module, "get_project", reading)


@pytest.mark.asyncio
@pytest.mark.parametrize("name", DERIVING_WRITERS)
async def test_a_save_after_the_read_survives(
    api: ProjectApi, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    write, has_written = DERIVING_WRITERS[name]
    between = _configuration() | {"saved_in_between": True}

    async def save_in_between() -> None:
        assert (await api.save(between, expected_version=1)).status_code == 200

    _after_the_first_read(monkeypatch, save_in_between)
    await write(api)

    project = await api.stored()
    configuration: dict[str, Any] = dict(project.configuration)  # type: ignore[arg-type]
    assert configuration.get("saved_in_between") is True
    assert has_written(configuration)
    assert project.version == 3


@pytest.mark.asyncio
async def test_two_rag_elements_added_at_once_are_both_kept(
    api: ProjectApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Hold each write back until the other request is as far as it can get: at its
    # own write, or waiting for the project this one has locked.
    store = rag_builder_service.update_rag_config
    both_get_here = asyncio.Barrier(2)

    async def store_together(*args: Any) -> dict[str, Any]:
        try:
            await asyncio.wait_for(both_get_here.wait(), timeout=1)
        except (TimeoutError, asyncio.BrokenBarrierError):
            pass
        return await store(*args)

    monkeypatch.setattr(rag_builder_service, "update_rag_config", store_together)
    path = f"/rag/{api.project_id}/elements"
    await asyncio.gather(
        api.http.post(path, json={"element_data": {"id": "e1"}}),
        api.http.post(path, json={"element_data": {"id": "e2"}}),
    )
    stored: dict[str, Any] = dict((await api.stored()).configuration)  # type: ignore[arg-type]
    ids = {element["id"] for element in stored["rag_config"]["elements"]}
    assert ids == {"e1", "e2"}


# ---------------------------------------------------------------------------
# The version check
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_two_simultaneous_saves_give_one_200_and_one_409(
    api: ProjectApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Both requests have read version 1 before either saves.
    both_have_read = asyncio.Barrier(2)

    async def wait_for_both(*_: Any) -> None:
        await both_have_read.wait()

    monkeypatch.setattr(projects, "_refuse_if_locked_by_another_user", wait_for_both)
    answers = await asyncio.gather(
        api.save({"by": "a"}, expected_version=1),
        api.save({"by": "b"}, expected_version=1),
    )
    assert sorted(a.status_code for a in answers) == [200, 409]
    refused = next(a for a in answers if a.status_code == 409)
    assert refused.json()["detail"] == {
        "message": "Version conflict: project was modified",
        "expected_version": 1,
        "current_version": 2,
    }
    kept = next(a for a in answers if a.status_code == 200).json()
    project = await api.stored()
    assert (project.version, project.configuration) == (2, kept["configuration"])


@pytest.mark.asyncio
async def test_a_save_answers_with_its_own_version(
    api: ProjectApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not with a later save's: the client would build on what it never saw."""
    commit = AsyncSession.commit
    commits = 0

    async def commit_then_another_save(db: AsyncSession) -> None:
        nonlocal commits
        commits += 1
        first = commits == 1
        await commit(db)
        if first:
            assert (await api.save({"by": "later"})).json()["version"] == 3

    monkeypatch.setattr(AsyncSession, "commit", commit_then_another_save)
    answer = (await api.save({"by": "first"})).json()
    assert (answer["version"], answer["configuration"]) == (2, {"by": "first"})


@pytest.mark.asyncio
async def test_a_save_of_a_project_deleted_after_the_read_answers_404(
    api: ProjectApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def delete(*_: Any) -> None:
        async with api.sessions() as db:
            await db.delete(await db.get_one(Project, api.project_id))
            await db.commit()

    # The last step before the save.
    monkeypatch.setattr(projects, "_refuse_if_locked_by_another_user", delete)
    assert (await api.save({"by": "late"})).status_code == 404


async def _snapshot(api: ProjectApi) -> None:
    async with api.sessions() as db:
        await VersionHistoryService.create_version_snapshot(
            db,
            api.project_id,
            api.user.id,  # type: ignore[arg-type]
        )


async def _restore(api: ProjectApi) -> None:
    answer = await api.http.post(
        f"/projects/{api.project_id}/versions/1/restore", json={}
    )
    assert answer.status_code == 200, answer.text


@pytest.mark.asyncio
async def test_a_restore_raises_the_version(api: ProjectApi) -> None:
    original = (await api.stored()).configuration
    await _snapshot(api)
    assert (await api.save({"by": "edit"})).json()["version"] == 2
    await _restore(api)

    project = await api.stored()
    assert (project.version, project.configuration) == (3, original)
    snapshot = await api.http.get(f"/projects/{api.project_id}/versions/2")
    assert snapshot.json()["snapshot"]["version"] == 3
    # An editor that still holds version 2 cannot undo the restore.
    assert (await api.save({"by": "edit"}, expected_version=2)).status_code == 409


@pytest.mark.asyncio
async def test_an_unknown_rag_element_changes_nothing(api: ProjectApi) -> None:
    answer = await api.http.delete(f"/rag/{api.project_id}/elements/{uuid4()}")
    assert answer.status_code == 404
    assert (await api.stored()).version == 1


# ---------------------------------------------------------------------------
# Every save is broadcast
# ---------------------------------------------------------------------------


async def _put(api: ProjectApi) -> None:
    assert (await api.save({"by": "put"})).status_code == 200


async def _restore_the_first(api: ProjectApi) -> None:
    await _snapshot(api)
    await _restore(api)


@pytest.fixture
def happened(monkeypatch: pytest.MonkeyPatch) -> list[Any]:
    """The commits that store a new version, and the events, in order."""
    log: list[Any] = []
    commit = AsyncSession.commit

    async def committing(db: AsyncSession) -> None:
        # A save has flushed its new version before it commits.
        saves = [p.version for p in db.identity_map.values() if isinstance(p, Project)]
        await commit(db)
        log.extend(f"committed {version}" for version in saves)

    monkeypatch.setattr(AsyncSession, "commit", committing)
    monkeypatch.setattr(
        sync_broadcast, "broadcast", lambda _project, event: log.append(event)
    )
    return log


@pytest.mark.asyncio
@pytest.mark.parametrize("source", ["save", "restore", *DERIVING_WRITERS])
async def test_every_writer_broadcasts_its_version_after_the_commit(
    api: ProjectApi, happened: list[Any], source: str
) -> None:
    if source == "save":
        await _put(api)
    elif source == "restore":
        await _restore_the_first(api)
    else:
        write, has_written = DERIVING_WRITERS[source]
        await write(api)
        assert has_written((await api.stored()).configuration)  # type: ignore[arg-type]

    event = {"type": "VERSION_UPDATED", "version": 2, "source": source}
    updates = [
        e for e in happened if isinstance(e, dict) and e["type"] == "VERSION_UPDATED"
    ]
    assert updates == [event]
    assert "committed 2" in happened[: happened.index(event)]
    assert (await api.stored()).version == 2


@pytest.mark.asyncio
async def test_a_refused_save_is_not_broadcast(
    api: ProjectApi, happened: list[Any]
) -> None:
    refused = await api.save({"by": "stale"}, expected_version=7)
    assert refused.status_code == 409
    assert not [e for e in happened if isinstance(e, dict)]


def test_only_the_helper_calls_update_project() -> None:
    """A writer that calls it directly would save without telling anyone."""
    root = Path(__file__).resolve().parents[1] / "app"
    users = {
        path.relative_to(root).as_posix()
        for path in root.rglob("*.py")
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.ImportFrom)
        and node.module == "app.crud.project"
        and "update_project" in [alias.name for alias in node.names]
    }
    assert users == {"services/project_save.py"}
