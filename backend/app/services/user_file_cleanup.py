"""Deleting the stored files that only a deleted user's rows named.

The database removes the user's rows by cascade, and with them the last record of
where their files are. ``collect_user_files`` reads that record before the delete;
``delete_user_files`` acts on it after the commit, so a refused delete removes
nothing.
"""

import asyncio
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID

import structlog
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud.project import delete_project_directory
from app.models.organization import Organization
from app.models.project import Project
from app.models.shared_file import SharedFile
from app.models.user import User
from app.services.avatar_service import avatar_service
from app.services.project_file_references import (
    StoredFiles,
    delete_stored_files,
    files_going_with,
)

logger = structlog.get_logger(__name__)


@dataclass(frozen=True)
class UserFiles:
    """What to remove once the user is deleted."""

    stored: StoredFiles
    #: The user's own projects, each with a directory on this server's disk.
    project_ids: list[UUID]
    #: Paths on this server's disk, not storage keys.
    shared_paths: list[str]
    avatar_url: str | None


async def collect_user_files(db: AsyncSession, user_id: UUID) -> UserFiles:
    """Read where the user's files are, and hold the user until the commit.

    See ``files_going_with`` for what holding the user and the projects prevents.
    """
    avatar_url = await db.scalar(
        select(User.avatar_url).where(User.id == user_id).with_for_update()  # type: ignore[call-overload]
    )
    # An organization refuses the delete of its owner. Held, it still will after
    # this read, so there is nothing to look for. Held as weakly as its foreign key
    # does: a member change locks the organization and then needs its actor's row.
    if await db.scalar(
        select(Organization.id)
        .where(Organization.owner_id == user_id)
        .limit(1)
        .with_for_update(read=True, key_share=True)
    ):
        return UserFiles(stored={}, project_ids=[], shared_paths=[], avatar_url=None)
    projects = (
        await db.scalars(
            select(Project)
            .where(Project.owner_id == user_id)
            .order_by(Project.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()
    stored = await files_going_with(db, projects, listed_for=user_id, user_id=user_id)
    shared_paths = await db.scalars(
        select(SharedFile.storage_path).where(SharedFile.user_id == user_id)
    )
    if avatar_url and not await _is_only_theirs(db, avatar_url, user_id):
        avatar_url = None
    return UserFiles(
        stored=stored,
        project_ids=[project.id for project in projects],  # type: ignore[misc]
        shared_paths=list(shared_paths),
        avatar_url=avatar_url,
    )


async def _is_only_theirs(db: AsyncSession, avatar_url: str, user_id: UUID) -> bool:
    """Whether the URL is an upload of ours that no other user's profile shows.

    An uploaded avatar is stored in the ``avatars`` folder. A URL of any other
    form, such as a sign-in provider's picture, names no file of ours.
    """
    if avatar_url.split("/")[-2:-1] != ["avatars"]:
        return False
    other = await db.scalar(
        select(User.id)  # type: ignore[call-overload]
        .where(User.avatar_url == avatar_url, User.id != user_id)
        .limit(1)
    )
    return other is None


def _delete_shared_files(user_id: UUID, paths: list[str]) -> None:
    """Delete the user's shared files, and their folder once it is empty."""
    for name in paths:
        path = Path(name)
        if path.parent.name != str(user_id):
            logger.warning("shared_file_not_this_users", path=name)
            continue
        try:
            path.unlink(missing_ok=True)
        except OSError as e:
            logger.error("shared_file_not_deleted", path=name, error=str(e))
            continue
        try:
            path.parent.rmdir()
        except OSError:
            # Not empty yet, or gone already.
            pass


async def delete_user_files(db: AsyncSession, user_id: UUID, files: UserFiles) -> None:
    """Remove the files. Call it after the commit that deleted the user.

    Nothing here raises: the user is gone, and a file that stays is logged.
    """
    # The user's own usage rows went with the user.
    stored: StoredFiles = {
        key: None if owner == user_id else owner for key, owner in files.stored.items()
    }
    deleted_count = await delete_stored_files(db, stored)
    await asyncio.to_thread(_delete_shared_files, user_id, files.shared_paths)
    for project_id in files.project_ids:
        await asyncio.to_thread(delete_project_directory, project_id)
    if files.avatar_url and not await avatar_service.delete_avatar(files.avatar_url):
        logger.error("avatar_not_deleted", user_id=str(user_id))
    logger.info(
        "user_files_deleted",
        user_id=str(user_id),
        deleted_count=deleted_count,
        kept_count=len(stored) - deleted_count,
        shared_count=len(files.shared_paths),
    )
