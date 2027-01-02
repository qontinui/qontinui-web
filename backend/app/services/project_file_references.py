"""
Which stored files a project still shares with another one.

Importing a configuration copies its storage keys, so a file can be named by a
project other than the one it was uploaded to. A path that deletes a project's
files asks here first.
"""

import json
from uuid import UUID

from sqlalchemy import String, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import Project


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
