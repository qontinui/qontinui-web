"""The ``/api/v1/ai-prompt-templates`` routes are retired, and stay retired.

Plan ``2027-01-01-prompt-template-version-routes-are-removed``, Phase 1
(coord finding ``146eaee3``). No caller of the six prompt template version
routes was found, so they were deleted. A prompt template is read and deleted
through ``/api/v1/projects/{project_id}/ai-prompts/templates``, which asks for
the project first.

What must hold, with the mutation that turns it red: including a router under
``/ai-prompt-templates`` in ``app/api/v1/api.py`` fails
``test_no_prompt_version_route_is_served``; taking ``passive_deletes`` off
``AIPromptTemplate.versions`` fails
``test_the_owner_deletes_a_template_that_has_versions``.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator, Callable
from typing import Any
from uuid import uuid4

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.main import app
from app.models.ai_prompt import AIPromptTemplate
from app.models.project import Project
from app.models.prompt_template_version import PromptTemplateVersion
from app.models.user import User

RETIRED_PREFIX = "/api/v1/ai-prompt-templates"

#: Served today by the same ``/api/v1`` router. If the walk stops seeing it,
#: the walk is vacuous.
CONTROL_PATH = "/api/v1/projects/{project_id}/ai-prompts/templates"

PROMPT_TEXTS = ("first private prompt text", "second private prompt text")


@pytest_asyncio.fixture
async def template(async_db_session: AsyncSession, test_user: User) -> AIPromptTemplate:
    """``test_user``'s template, with two versions."""
    project = Project(name="p", configuration={}, owner_id=test_user.id)
    async_db_session.add(project)
    await async_db_session.flush()
    template = AIPromptTemplate(
        id=f"template-{uuid4().hex}",
        project_id=project.id,
        created_by=test_user.id,
        name="t",
        prompt=PROMPT_TEXTS[1],
        tags=[],
        parameters=[],
        current_version=2,
    )
    async_db_session.add(template)
    await async_db_session.flush()
    async_db_session.add_all(
        PromptTemplateVersion(
            template_id=template.id,
            version_number=number,
            prompt_content=text,
            content_hash=f"hash-{number}",
        )
        for number, text in enumerate(PROMPT_TEXTS, start=1)
    )
    await async_db_session.commit()
    # The requests below share this session: nothing may be answered from, or
    # cascaded through, objects that this fixture left loaded in it.
    async_db_session.expunge_all()
    return template


@pytest_asyncio.fixture
async def stranger(async_db_session: AsyncSession) -> User:
    user = User(
        email=f"stranger_{uuid4()}@example.com",
        username=f"stranger_{uuid4().hex[:8]}",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    return user


@pytest_asyncio.fixture
async def act_as(
    async_db_session: AsyncSession, test_user: User
) -> AsyncGenerator[Callable[[User], None], None]:
    def become(user: User) -> None:
        app.dependency_overrides[get_current_active_user_async] = lambda: user

    app.dependency_overrides[get_async_db] = lambda: async_db_session
    become(test_user)
    try:
        yield become
    finally:
        app.dependency_overrides.pop(get_async_db, None)
        app.dependency_overrides.pop(get_current_active_user_async, None)


@pytest_asyncio.fixture
async def client(
    act_as: Callable[[User], None],
) -> AsyncGenerator[httpx.AsyncClient, None]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http:
        yield http


async def _version_rows(
    db: AsyncSession, template_id: str
) -> list[tuple[int, str, str]]:
    """The stored rows, read as columns so the session's identity map is not used."""
    rows = await db.execute(
        select(
            PromptTemplateVersion.version_number,
            PromptTemplateVersion.prompt_content,
            PromptTemplateVersion.content_hash,
        )
        .where(PromptTemplateVersion.template_id == template_id)
        .order_by(PromptTemplateVersion.version_number)
    )
    return [tuple(row) for row in rows]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "suffix", "body"),
    [
        ("GET", "", None),
        ("GET", "/latest", None),
        ("GET", "/1", None),
        ("GET", "/1/diff/2", None),
        ("POST", "", {"prompt_content": "changed"}),
        ("DELETE", "/1", None),
    ],
    ids=["list", "latest", "one", "diff", "create", "delete"],
)
async def test_a_stranger_reaches_no_prompt_version(
    client: httpx.AsyncClient,
    act_as: Callable[[User], None],
    async_db_session: AsyncSession,
    template: AIPromptTemplate,
    stranger: User,
    method: str,
    suffix: str,
    body: dict[str, Any] | None,
) -> None:
    before = await _version_rows(async_db_session, template.id)
    assert [text for _, text, _ in before] == list(PROMPT_TEXTS)
    act_as(stranger)

    response = await client.request(
        method, f"{RETIRED_PREFIX}/{template.id}/versions{suffix}", json=body
    )

    assert response.status_code == 404
    assert not any(text in response.text for text in PROMPT_TEXTS)
    assert await _version_rows(async_db_session, template.id) == before


def _route_paths(routes: list[Any]) -> list[str]:
    paths: list[str] = []
    for route in routes:
        path = getattr(route, "path", None)
        if isinstance(path, str):
            paths.append(path)
        # A mounted sub-application or included router exposes its own routes.
        sub_routes = getattr(route, "routes", None)
        if sub_routes:
            prefix = path or ""
            paths.extend(prefix + p for p in _route_paths(list(sub_routes)))
    return paths


def test_no_prompt_version_route_is_served() -> None:
    for source, paths in (
        ("route table", _route_paths(list(app.routes))),
        ("API description", list(app.openapi()["paths"])),
    ):
        assert CONTROL_PATH in paths, (
            f"control: {CONTROL_PATH} is not in the {source}, so finding no "
            "retired route there proves nothing"
        )
        served = sorted(
            p
            for p in paths
            if p == RETIRED_PREFIX or p.startswith(RETIRED_PREFIX + "/")
        )
        assert not served, (
            f"the {source} holds a retired prompt template version route. "
            "Serve versions under the project's own routes, behind its access "
            f"check, instead: {served}"
        )


@pytest.mark.asyncio
async def test_the_owner_deletes_a_template_that_has_versions(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    template: AIPromptTemplate,
) -> None:
    response = await client.delete(
        f"/api/v1/projects/{template.project_id}/ai-prompts/templates/{template.id}"
    )

    assert response.status_code == 204, response.text
    assert await _version_rows(async_db_session, template.id) == []


@pytest.mark.asyncio
async def test_the_template_is_read_by_its_owner_and_refused_to_a_stranger(
    client: httpx.AsyncClient,
    act_as: Callable[[User], None],
    template: AIPromptTemplate,
    stranger: User,
) -> None:
    url = f"/api/v1/projects/{template.project_id}/ai-prompts/templates/{template.id}"

    owned = await client.get(url)
    assert owned.status_code == 200, owned.text
    assert owned.json()["prompt"] == PROMPT_TEXTS[1]

    act_as(stranger)
    refused = await client.get(url)
    assert refused.status_code == 403
    assert PROMPT_TEXTS[1] not in refused.text
