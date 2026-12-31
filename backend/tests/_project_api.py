"""The project routes over HTTP, each request with its own committing session.

For tests of what two requests do to each other: ``async_db_session`` is one
connection, so it can show neither a row lock nor a save that arrives in between.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import httpx
from fastapi import FastAPI
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.api import deps
from app.api.v1.endpoints import (
    export,
    extraction,
    project_sync,
    projects,
    rag_builder,
    versions,
)
from app.models.project import Project
from app.models.user import User
from tests._committing_sessions import SessionMaker, committing_sessions


@dataclass(frozen=True)
class ProjectApi:
    app: FastAPI
    http: httpx.AsyncClient
    sessions: SessionMaker
    user: User
    project_id: UUID

    async def stored(self) -> Project:
        """The project as another request would read it."""
        async with self.sessions() as db:
            result = await db.execute(
                select(Project).where(Project.id == self.project_id)
            )
            return result.scalar_one()

    async def save(
        self, configuration: dict[str, Any], expected_version: int | None = None
    ) -> httpx.Response:
        params = {}
        if expected_version is not None:
            params["expected_version"] = expected_version
        return await self.http.put(
            f"/projects/{self.project_id}",
            params=params,
            json={"configuration": configuration},
        )


@asynccontextmanager
async def project_api(
    engine: AsyncEngine, configuration: dict[str, Any] | None = None
) -> AsyncIterator[ProjectApi]:
    """One user who owns one project at version 1."""
    email = f"project-api-{uuid4().hex}@example.com"
    async with committing_sessions(engine, email) as sessions:
        async with sessions() as db:
            user = User(
                email=email,
                username=email.split("@")[0],
                is_active=True,
                is_verified=True,
            )
            db.add(user)
            await db.flush()
            project = Project(
                name="Original",
                configuration=configuration or {},
                owner_id=user.id,
            )
            db.add(project)
            await db.commit()

        async def own_session() -> AsyncIterator[AsyncSession]:
            async with sessions() as db:
                yield db

        app = FastAPI()
        for module in (projects, versions, export):
            app.include_router(module.router, prefix="/projects")
        app.include_router(rag_builder.router, prefix="/rag")
        app.include_router(extraction.router)
        app.include_router(project_sync.router)
        app.dependency_overrides[deps.get_async_db] = own_session
        for dependency in (
            deps.get_current_active_user_async,
            deps.current_active_user,
        ):
            app.dependency_overrides[dependency] = lambda: user

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as http:
            try:
                yield ProjectApi(app, http, sessions, user, project.id)  # type: ignore[arg-type]
            finally:
                async with sessions() as db:
                    await db.execute(delete(Project).where(Project.id == project.id))
                    await db.commit()
