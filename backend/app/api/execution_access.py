"""Who may use a project that a request names.

The answers follow ``endpoints/devenv.py``: a project the caller cannot view is
``404``, the same as one that does not exist; a caller who may view the project
but not do this gets ``403``. ``can_user_access_project`` decides; this module only
turns its answer into a refusal.
"""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_active_user, get_async_db
from app.core.refusal import (
    NextActionKind,
    RefusalCode,
    RefusalHTTPException,
    refusal_error,
)
from app.crud.project import get_project
from app.models.organization import PermissionLevel
from app.models.user import User
from app.services.permissions import can_user_access_project

_WHO_GRANTS_ACCESS = "a project admin"


def project_not_accessible(project_id: UUID) -> RefusalHTTPException:
    """The 404 for a project that is missing or hidden from the caller."""
    return refusal_error(
        status.HTTP_404_NOT_FOUND,
        RefusalCode.not_found,
        NextActionKind.request_access,
        f"Project {project_id} not found, or you do not have access to it",
        discriminator="project_not_accessible",
        target=_WHO_GRANTS_ACCESS,
    )


async def require_project(
    db: AsyncSession, user: User, project_id: UUID, level: PermissionLevel
) -> None:
    """Refuse unless the project exists and ``user`` has ``level`` on it."""
    # Looked up first: the access check says yes to a superuser for any id.
    if await get_project(db, project_id) is None:
        raise project_not_accessible(project_id)
    if await can_user_access_project(db, user.id, project_id, level):
        return
    if level is not PermissionLevel.VIEW and await can_user_access_project(
        db, user.id, project_id, PermissionLevel.VIEW
    ):
        raise refusal_error(
            status.HTTP_403_FORBIDDEN,
            RefusalCode.permission_denied,
            NextActionKind.request_access,
            f"This needs {level.value} access to the project",
            discriminator="project_level_too_low",
            target=_WHO_GRANTS_ACCESS,
        )
    raise project_not_accessible(project_id)


async def require_project_link(
    db: AsyncSession, user: User, project_id: UUID | None
) -> None:
    """Refuse to store a row with a project ``user`` may not edit.

    A create whose project is optional calls this before it stores anything; a row
    without a project needs no access.
    """
    if project_id is not None:
        await require_project(db, user, project_id, PermissionLevel.EDIT)


async def _editable_project_id(
    project_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    user: User = Depends(current_active_user),
) -> UUID:
    await require_project(db, user, project_id, PermissionLevel.EDIT)
    return project_id


#: The ``{project_id}`` of a path, checked: the caller may edit that project.
EditableProjectId = Annotated[UUID, Depends(_editable_project_id)]
