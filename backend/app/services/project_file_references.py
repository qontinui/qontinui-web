"""
Keeping stored files and the rows that name them in step.

Importing a configuration copies its storage keys, so a file can be named by a
project other than the one it was uploaded to. A path that deletes a project's
files asks here first.
"""

import json
from uuid import UUID

import structlog
from sqlalchemy import String, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import Project
from app.services.object_storage import object_storage

logger = structlog.get_logger(__name__)


async def flush_row_or_delete_files(db: AsyncSession, *keys: str | None) -> None:
    """Write the pending row that names ``keys``; if it is refused, delete them.

    Files are stored before their row, and the project may be deleted in between.
    Not for the commit: one that reports an error may still have recorded the row,
    and the row needs its files.
    """
    try:
        await db.flush()
    except Exception:
        for key in filter(None, keys):
            try:
                deleted = object_storage.delete_file(key)
            except Exception as e:
                logger.error("unrecorded_file_kept", key=key, error=str(e))
            else:
                if not deleted:
                    logger.error("unrecorded_file_kept", key=key, error="not deleted")
        raise


async def other_configurations_naming(db: AsyncSession, project_id: UUID) -> str:
    """The text of every other ``configuration`` that mentions ``project_id``.

    A key of this project's that appears in it is still in use.
    """
    configurations = await db.execute(
        select(Project.configuration).where(
            Project.id != project_id,
            # A key spells the id as its upload URL did: any case, hyphens or not.
            func.replace(
                func.lower(cast(Project.configuration, String)), "-", ""
            ).contains(project_id.hex),
        )
    )
    return "".join(
        json.dumps(configuration, ensure_ascii=False)
        for configuration in configurations.scalars()
    )
