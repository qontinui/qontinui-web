"""Types for a path ``project_id`` that carry the project access check.

Use one as the type of the handler's ``project_id``::

    async def list_things(project_id: ReadableProjectId, ...) -> Any:

The check is a dependency, so it runs before the handler and before the request
body is validated. A caller who may not view the project gets the same 404 as for
a project that does not exist. One who may view but not edit it gets a 403 from
``WritableProjectId``.
"""

from typing import Annotated
from uuid import UUID

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.crud.project import get_project
from app.middleware.error_handler import forbidden_error, not_found_error
from app.models.organization import PermissionLevel
from app.models.user import User
from app.services.permissions.project_access import can_user_access_project


async def readable_project_id(
    project_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> UUID:
    """The project named in the path, if the caller may view it."""
    # A superuser is granted any id, so existence is a question of its own.
    if await get_project(db, project_id) is None or not await can_user_access_project(
        db, current_user.id, project_id, PermissionLevel.VIEW
    ):
        raise not_found_error("Project", "project")
    return project_id


ReadableProjectId = Annotated[UUID, Depends(readable_project_id)]


async def writable_project_id(
    project_id: ReadableProjectId,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_active_user_async),
) -> UUID:
    """The project named in the path, if the caller may edit it."""
    if not await can_user_access_project(
        db, current_user.id, project_id, PermissionLevel.EDIT
    ):
        raise forbidden_error("You do not have permission to edit this project")
    return project_id


WritableProjectId = Annotated[UUID, Depends(writable_project_id)]
