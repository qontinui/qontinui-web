"""Who may use an extraction session.

A session belongs to one project. This module finds the project behind an id and
asks ``can_user_access_project``; it decides nothing itself.

A route takes a CHECKED id (``extraction_id: ViewableExtractionId``) in place of a
plain ``str``, so its handler cannot see an id the caller may not use.

The answers follow ``endpoints/devenv.py``: an id the caller cannot view is
``404``, the same as one that does not exist; a caller who may view the project
but not do this gets ``403``. An id that is not a UUID is ``400``.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Annotated, cast
from uuid import UUID

from fastapi import Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_active_user, get_async_db
from app.core.refusal import (
    NextActionKind,
    RefusalCode,
    RefusalHTTPException,
    refusal_error,
)
from app.crud.project import get_project
from app.models.extraction import ExtractionSession
from app.models.organization import PermissionLevel
from app.models.user import User
from app.services.permissions import can_user_access_project

_WHO_GRANTS_ACCESS = "a project admin"


def _not_accessible(message: str, discriminator: str) -> RefusalHTTPException:
    return refusal_error(
        status.HTTP_404_NOT_FOUND,
        RefusalCode.not_found,
        NextActionKind.request_access,
        message,
        discriminator=discriminator,
        target=_WHO_GRANTS_ACCESS,
    )


def _project_not_accessible(project_id: UUID) -> RefusalHTTPException:
    """The 404 for a project that is missing or hidden from the caller."""
    return _not_accessible(
        f"Project {project_id} not found, or you do not have access to it",
        "project_not_accessible",
    )


def _session_not_accessible(extraction_id: UUID) -> RefusalHTTPException:
    """The 404 for a session that is missing or hidden from the caller."""
    return _not_accessible(
        f"Extraction session {extraction_id} not found, "
        "or you do not have access to its project",
        "extraction_session_not_accessible",
    )


async def _require_level(
    db: AsyncSession,
    user: User,
    project_id: UUID,
    level: PermissionLevel,
    not_accessible: RefusalHTTPException,
) -> None:
    """Raise ``not_accessible`` for an outsider, a 403 for a member below ``level``."""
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
    raise not_accessible


async def _require_project(
    db: AsyncSession, user: User, project_id: UUID, level: PermissionLevel
) -> None:
    """Refuse unless the project exists and ``user`` has ``level`` on it."""
    not_accessible = _project_not_accessible(project_id)
    # Looked up first: the access check says yes to a superuser for any id.
    if await get_project(db, project_id) is None:
        raise not_accessible
    await _require_level(db, user, project_id, level, not_accessible)


async def _require_session(
    db: AsyncSession, user: User, extraction_id: UUID, level: PermissionLevel
) -> None:
    """Refuse unless the session exists and ``user`` has ``level`` on its project."""
    not_accessible = _session_not_accessible(extraction_id)
    session = await db.scalar(
        select(ExtractionSession).where(ExtractionSession.id == extraction_id)
    )
    if session is None:
        raise not_accessible
    await _require_level(
        db, user, cast(UUID, session.project_id), level, not_accessible
    )


def _parse_id(raw_id: str, name: str) -> UUID:
    try:
        return UUID(raw_id)
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid {name} ID format",
        ) from None


def _project_id_at(level: PermissionLevel) -> Callable[..., Awaitable[UUID]]:
    async def checked_project_id(
        project_id: str,
        db: AsyncSession = Depends(get_async_db),
        current_user: User = Depends(current_active_user),
    ) -> UUID:
        parsed_id = _parse_id(project_id, "project")
        await _require_project(db, current_user, parsed_id, level)
        return parsed_id

    return checked_project_id


def _extraction_id_at(level: PermissionLevel) -> Callable[..., Awaitable[UUID]]:
    async def checked_extraction_id(
        extraction_id: str,
        db: AsyncSession = Depends(get_async_db),
        current_user: User = Depends(current_active_user),
    ) -> UUID:
        parsed_id = _parse_id(extraction_id, "extraction")
        await _require_session(db, current_user, parsed_id, level)
        return parsed_id

    return checked_extraction_id


ViewableProjectId = Annotated[UUID, Depends(_project_id_at(PermissionLevel.VIEW))]
EditableProjectId = Annotated[UUID, Depends(_project_id_at(PermissionLevel.EDIT))]
ViewableExtractionId = Annotated[UUID, Depends(_extraction_id_at(PermissionLevel.VIEW))]
EditableExtractionId = Annotated[UUID, Depends(_extraction_id_at(PermissionLevel.EDIT))]
