"""One user must never read another user's rows through semantic search.

``POST /api/v1/search/semantic-search`` searched execution issues, domain
knowledge and project embeddings for any signed-in user, with no check that the
caller could view the project a row belonged to. Nothing called it, so it was
deleted. The project-scoped search, ``POST /api/v1/projects/{id}/rag/search``,
checks VIEW access and stays.

The request below goes to the real app as a second user, with one matching row
of each kind stored under the first user's project. If you add a route at this
path again, replace the 404 check with one that the owner sees these rows and
the second user does not.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.models.execution_issue import (
    ExecutionIssue,
    ExecutionIssueSeverity,
    ExecutionIssueSource,
    ExecutionIssueType,
)
from app.models.execution_run import ExecutionRun, ExecutionRunStatus, ExecutionRunType
from app.models.project import Project
from app.models.project_embedding import ProjectEmbedding
from app.models.ui_bridge_state import DomainKnowledge
from app.models.user import User

pytestmark = pytest.mark.asyncio

SEARCH_PATH = "/api/v1/search/semantic-search"
# Stored on every row and returned for the query, so each row matches exactly.
VECTOR = [1.0] + [0.0] * 383
SECRET = "owner-only-row"


async def _seed_owner_rows(db: AsyncSession, owner: User) -> Project:
    project = Project(
        id=uuid4(), name="owner project", owner_id=owner.id, configuration={}
    )
    db.add(project)
    await db.flush()
    run = ExecutionRun(
        project_id=project.id,
        run_type=ExecutionRunType.QA_TEST,
        run_name="owner run",
        status=ExecutionRunStatus.COMPLETED,
        started_at=datetime.now(UTC),
        runner_metadata={},
    )
    db.add(run)
    await db.flush()
    db.add_all(
        [
            ExecutionIssue(
                run_id=run.id,
                issue_type=ExecutionIssueType.OTHER,
                severity=ExecutionIssueSeverity.LOW,
                source=ExecutionIssueSource.AUTOMATION,
                title=f"{SECRET} issue",
                description="issue body",
                title_embedding=VECTOR,
            ),
            DomainKnowledge(
                project_id=project.id,
                title=f"{SECRET} knowledge",
                content="knowledge body",
                content_embedding=VECTOR,
            ),
            ProjectEmbedding(
                project_id=project.id,
                pattern_id="pattern",
                state_id="state",
                state_name=f"{SECRET} embedding",
                image_id="image",
                image_storage_path="image.png",
                embedding=[1.0] + [0.0] * 511,
                text_embedding=VECTOR,
                embedding_model="clip",
                embedding_version="1",
                image_width=1,
                image_height=1,
            ),
        ]
    )
    await db.commit()
    return project


@pytest.mark.parametrize("name_the_project", [False, True])
async def test_another_users_rows_are_not_searchable(
    async_db_session: AsyncSession,
    test_user: User,
    monkeypatch: pytest.MonkeyPatch,
    name_the_project: bool,
) -> None:
    from app.main import app

    has_vector = await async_db_session.scalar(
        text("SELECT 1 FROM pg_extension WHERE extname = 'vector'")
    )
    if has_vector is None:
        pytest.skip("pgvector unavailable: tests/conftest.py built no vector tables")

    project = await _seed_owner_rows(async_db_session, test_user)
    outsider = User(
        email=f"outsider_{uuid4()}@example.com",
        username=f"outsider_{uuid4().hex[:8]}",
        full_name="Outsider",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(outsider)
    await async_db_session.commit()

    # Only the embedding service is faked. The test's own client also posts
    # through httpx, so every other URL goes to the real method.
    real_post = httpx.AsyncClient.post

    async def _post(self: httpx.AsyncClient, url: Any, **kwargs: Any) -> httpx.Response:
        if str(url).endswith("/api/embeddings/compute-text"):
            return httpx.Response(
                200,
                json={"success": True, "embedding": VECTOR},
                request=httpx.Request("POST", str(url)),
            )
        return await real_post(self, url, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "post", _post)

    async def _db() -> AsyncGenerator[AsyncSession, None]:
        yield async_db_session

    monkeypatch.setitem(app.dependency_overrides, get_async_db, _db)
    monkeypatch.setitem(
        app.dependency_overrides, get_current_active_user_async, lambda: outsider
    )

    body: dict[str, Any] = {"query_text": "anything", "min_similarity": 0.0}
    if name_the_project:
        body["project_id"] = str(project.id)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(SEARCH_PATH, json=body)

    assert SECRET not in response.text
    assert response.status_code == 404, response.text
