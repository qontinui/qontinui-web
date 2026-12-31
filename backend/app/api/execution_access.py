"""Who may use an execution run, and everything recorded under it.

A run belongs to one project. Its actions, issues, screenshots, tree events and
feedback scores belong to that project through the run. This module finds the
project behind an id and asks ``can_user_access_project``; it decides nothing
itself.

A route takes a CHECKED id (``run_id: ViewableRunId``) in place of a plain
``UUID``, so its handler cannot see an id the caller may not use. A route that
names the project itself calls :func:`require_project`.

The answers follow ``endpoints/devenv.py``: an id the caller cannot view is
``404``, the same as one that does not exist; a caller who may view the project
but not do this gets ``403``.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from typing import Annotated, Literal, cast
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
from app.repositories.action_execution import ActionExecutionRepository
from app.repositories.execution_issue import ExecutionIssueRepository
from app.repositories.execution_run import ExecutionRunRepository
from app.repositories.feedback_score import FeedbackScoreRepository
from app.services.permissions import (
    can_user_access_project,
    get_user_accessible_projects,
)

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


def project_not_accessible(project_id: UUID) -> RefusalHTTPException:
    """The 404 for a project that is missing or hidden from the caller."""
    return _not_accessible(
        f"Project {project_id} not found, or you do not have access to it",
        "project_not_accessible",
    )


def run_not_accessible(run_id: UUID) -> RefusalHTTPException:
    """The 404 for a run that is missing or hidden from the caller."""
    return _not_accessible(
        f"Execution run {run_id} not found, or you do not have access to its project",
        "execution_run_not_accessible",
    )


def issue_not_accessible(issue_id: UUID) -> RefusalHTTPException:
    """The 404 for an issue that is missing or hidden from the caller."""
    return _not_accessible(
        f"Issue {issue_id} not found, or you do not have access to its project",
        "execution_issue_not_accessible",
    )


def action_not_accessible(action_id: UUID) -> RefusalHTTPException:
    """The 404 for a step that is missing or hidden from the caller."""
    return _not_accessible(
        f"Action execution {action_id} not found, "
        "or you do not have access to its project",
        "action_execution_not_accessible",
    )


def score_not_accessible(score_id: UUID) -> RefusalHTTPException:
    """The 404 for a score that is missing or hidden from the caller."""
    return _not_accessible(
        f"Feedback score {score_id} not found, "
        "or you do not have access to its project",
        "feedback_score_not_accessible",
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


async def require_project(
    db: AsyncSession, user: User, project_id: UUID, level: PermissionLevel
) -> None:
    """Refuse unless the project exists and ``user`` has ``level`` on it."""
    # Looked up first: the access check says yes to a superuser for any id.
    if await get_project(db, project_id) is None:
        raise project_not_accessible(project_id)
    await _require_level(
        db, user, project_id, level, project_not_accessible(project_id)
    )


async def _require_run_of(
    db: AsyncSession,
    user: User,
    run_id: UUID,
    level: PermissionLevel,
    not_accessible: RefusalHTTPException,
) -> UUID:
    """The project of the run; ``not_accessible`` is what a refused caller reads."""
    run = await ExecutionRunRepository.get_by_id(db, run_id)
    if run is None:
        raise not_accessible
    await _require_level(db, user, run.project_id, level, not_accessible)
    return run.project_id


async def require_run(
    db: AsyncSession, user: User, run_id: UUID, level: PermissionLevel
) -> UUID:
    """Refuse unless ``user`` has ``level`` on the run's project; return its id."""
    return await _require_run_of(db, user, run_id, level, run_not_accessible(run_id))


async def require_issue(
    db: AsyncSession, user: User, issue_id: UUID, level: PermissionLevel
) -> None:
    """Refuse unless ``user`` has ``level`` on the project of the issue's run."""
    not_accessible = issue_not_accessible(issue_id)
    issue = await ExecutionIssueRepository.get_by_id(db, issue_id)
    if issue is None:
        raise not_accessible
    await _require_run_of(db, user, issue.run_id, level, not_accessible)


async def _require_action_of(
    db: AsyncSession,
    user: User,
    action_id: UUID,
    level: PermissionLevel,
    not_accessible: RefusalHTTPException,
) -> None:
    action = await ActionExecutionRepository.get_by_id(db, action_id)
    if action is None:
        raise not_accessible
    await _require_run_of(db, user, action.run_id, level, not_accessible)


async def require_action(
    db: AsyncSession, user: User, action_id: UUID, level: PermissionLevel
) -> None:
    """Refuse unless ``user`` has ``level`` on the project of the step's run."""
    await _require_action_of(
        db, user, action_id, level, action_not_accessible(action_id)
    )


async def require_score(
    db: AsyncSession, user: User, score_id: UUID, level: PermissionLevel
) -> None:
    """Refuse unless ``user`` has ``level`` on the project of what was scored."""
    not_accessible = score_not_accessible(score_id)
    score = await FeedbackScoreRepository.get_by_id(db, score_id)
    if score is not None and score.run_id is not None:
        await _require_run_of(db, user, score.run_id, level, not_accessible)
    elif score is not None and score.action_execution_id is not None:
        await _require_action_of(
            db, user, score.action_execution_id, level, not_accessible
        )
    else:
        raise not_accessible


async def require_score_target(
    db: AsyncSession,
    user: User,
    target_type: Literal["run", "action"],
    target_id: UUID,
    level: PermissionLevel,
) -> None:
    """Refuse unless ``user`` has ``level`` on the project of a score's target."""
    if target_type == "run":
        await require_run(db, user, target_id, level)
    else:
        await require_action(db, user, target_id, level)


async def listed_project_ids(
    db: AsyncSession,
    user: User,
    project_id: UUID | None,
    run_id: UUID | None = None,
) -> list[UUID]:
    """The projects a list may read: the one the request names, else the caller's.

    A project or run that is named must be viewable, or the request is refused.
    A superuser's own list is no wider than anyone's: they name the project.
    """
    run_project_id = None
    if run_id is not None:
        run_project_id = await require_run(db, user, run_id, PermissionLevel.VIEW)
    if project_id is not None:
        await require_project(db, user, project_id, PermissionLevel.VIEW)
        return [project_id]
    if run_project_id is not None:
        return [run_project_id]
    projects = await get_user_accessible_projects(db, user.id)
    return [cast(UUID, project.id) for project in projects]


def _run_id_at(level: PermissionLevel) -> Callable[..., Awaitable[UUID]]:
    async def checked_run_id(
        run_id: UUID,
        db: AsyncSession = Depends(get_async_db),
        current_user: User = Depends(current_active_user),
    ) -> UUID:
        await require_run(db, current_user, run_id, level)
        return run_id

    return checked_run_id


def _issue_id_at(level: PermissionLevel) -> Callable[..., Awaitable[UUID]]:
    async def checked_issue_id(
        issue_id: UUID,
        db: AsyncSession = Depends(get_async_db),
        current_user: User = Depends(current_active_user),
    ) -> UUID:
        await require_issue(db, current_user, issue_id, level)
        return issue_id

    return checked_issue_id


async def _viewable_action_id(
    action_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(current_active_user),
) -> UUID:
    await require_action(db, current_user, action_id, PermissionLevel.VIEW)
    return action_id


async def _editable_score_id(
    score_id: UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(current_active_user),
) -> UUID:
    await require_score(db, current_user, score_id, PermissionLevel.EDIT)
    return score_id


ViewableRunId = Annotated[UUID, Depends(_run_id_at(PermissionLevel.VIEW))]
EditableRunId = Annotated[UUID, Depends(_run_id_at(PermissionLevel.EDIT))]
#: ADMIN: nothing brings back a deleted run and what was recorded under it.
DeletableRunId = Annotated[UUID, Depends(_run_id_at(PermissionLevel.ADMIN))]
ViewableIssueId = Annotated[UUID, Depends(_issue_id_at(PermissionLevel.VIEW))]
EditableIssueId = Annotated[UUID, Depends(_issue_id_at(PermissionLevel.EDIT))]
ViewableActionId = Annotated[UUID, Depends(_viewable_action_id)]
EditableScoreId = Annotated[UUID, Depends(_editable_score_id)]
