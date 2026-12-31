"""The one way to save a project: store it, then tell its open editors."""

from typing import cast
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.project import update_project
from app.models.project import Project
from app.schemas.project import ProjectUpdate
from app.services.sync_broadcast import VersionSource, sync_broadcast


async def save_project(
    db: AsyncSession,
    project: Project,
    project_update: ProjectUpdate,
    *,
    source: VersionSource,
    expected_version: int | None = None,
) -> Project:
    """Save and commit, then broadcast ``VERSION_UPDATED``.

    The editor that made the save hears of it too, and recognises the version.
    Raises what :func:`app.crud.project.update_project` raises; a refused save is
    not broadcast.
    """
    saved = await update_project(
        db, project, project_update, expected_version=expected_version
    )
    sync_broadcast.version_updated(
        cast(UUID, saved.id), version=cast(int, saved.version), source=source
    )
    return saved
