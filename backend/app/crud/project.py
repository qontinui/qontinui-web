from uuid import UUID

import structlog
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.automation_video import AutomationVideo
from app.models.project import Project
from app.schemas.project import ProjectCreate, ProjectUpdate
from app.services.project_directory import ProjectDirectoryManager

logger = structlog.get_logger(__name__)


async def get_project(db: AsyncSession, project_id: UUID) -> Project | None:
    result = await db.execute(select(Project).filter(Project.id == project_id))
    return result.scalar_one_or_none()


async def lock_project(db: AsyncSession, project_id: UUID) -> Project | None:
    """Read the project again under a row lock, held until the transaction ends.

    Code that builds its change from the stored project reads it here, not with
    ``get_project``: another save committed after that read would be overwritten.
    Unsaved changes on an already loaded project are discarded. The lock is ``FOR
    NO KEY UPDATE``: it keeps out every other save and a delete, and not the
    inserts that only refer to the project.
    """
    result = await db.execute(
        select(Project)
        .where(Project.id == project_id)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def get_owned_project(
    db: AsyncSession, project_id: UUID, owner_id: UUID
) -> Project | None:
    """Get a project by ID only if ``owner_id`` owns it."""
    result = await db.execute(
        select(Project).where(
            Project.id == project_id,
            Project.owner_id == owner_id,
        )
    )
    return result.scalar_one_or_none()


async def get_projects_by_owner(
    db: AsyncSession, owner_id: UUID, skip: int = 0, limit: int = 100
) -> list[Project]:
    result = await db.execute(
        select(Project).filter(Project.owner_id == owner_id).offset(skip).limit(limit)
    )
    return list(result.scalars().all())


async def create_project(
    db: AsyncSession,
    project: ProjectCreate,
    owner_id: UUID,
    organization_id: UUID | None = None,
) -> Project:
    db_project = Project(
        name=project.name,
        description=project.description,
        configuration=project.configuration,
        owner_id=owner_id,
        organization_id=organization_id,
    )
    db.add(db_project)
    await db.commit()
    await db.refresh(db_project)

    # Create project directory structure
    try:
        directory_manager = ProjectDirectoryManager()
        directory_manager.create_project_directory(
            project_id=db_project.id,  # type: ignore[arg-type]
            project_name=project.name,
            description=project.description or "",
        )
        logger.info(
            "project_directory_created",
            project_id=db_project.id,
            project_name=project.name,
        )
    except FileExistsError:
        # Directory already exists (shouldn't happen for new projects, but handle gracefully)
        logger.warning(
            "project_directory_already_exists",
            project_id=db_project.id,
        )
    except Exception as e:
        # Log error but don't fail project creation
        # Directory can be created later when first file is uploaded
        logger.error(
            "project_directory_creation_failed",
            project_id=db_project.id,
            error=str(e),
        )

    return db_project


class VersionConflictError(Exception):
    """Raised when expected version doesn't match current version."""

    def __init__(self, expected: int, current: int):
        self.expected = expected
        self.current = current
        super().__init__(f"Version conflict: expected {expected}, got {current}")


class ProjectNotFoundError(ValueError):
    """Raised when the project was deleted before the save could lock it."""


async def update_project(
    db: AsyncSession,
    project: Project,
    project_update: ProjectUpdate,
    expected_version: int | None = None,
) -> Project:
    """
    Update a project and commit.

    The row is locked and read again first, so the comparison and the new version
    are about what is stored now, not about what the caller read.

    Args:
        db: Database session
        project: Project to update
        project_update: Update data
        expected_version: If provided, update only succeeds if current version matches.
                         Raises VersionConflictError on mismatch.

    Returns:
        The project as this update stored it

    Raises:
        VersionConflictError: If expected_version doesn't match current version
        ProjectNotFoundError: If the project no longer exists
    """
    project_id = project.id
    locked = await lock_project(db, project_id)  # type: ignore[arg-type]
    if locked is None:
        raise ProjectNotFoundError(f"Project {project_id} not found")
    project = locked

    if expected_version is not None and project.version != expected_version:
        raise VersionConflictError(expected_version, project.version)  # type: ignore[arg-type]

    update_data = project_update.model_dump(exclude_unset=True)

    for field, value in update_data.items():
        setattr(project, field, value)

    # Increment version on every update
    project.version += 1  # type: ignore[assignment]

    # Refresh before the commit releases the row: afterwards the read could return
    # a later save, and the caller would take that version for its own.
    await db.flush()
    await db.refresh(project)
    await db.commit()
    return project


async def delete_project(db: AsyncSession, project_id: UUID) -> bool:
    project = await get_project(db, project_id)
    if project:
        # A video outlives its project, and its foreign key has no ON DELETE.
        await db.execute(
            update(AutomationVideo)
            .where(AutomationVideo.project_id == project_id)
            .values(project_id=None)
        )
        # Delete project from database
        await db.delete(project)
        await db.commit()

        # Delete project directory
        try:
            directory_manager = ProjectDirectoryManager()
            directory_manager.delete_project_directory(project_id)
            logger.info(
                "project_directory_deleted_with_project",
                project_id=project_id,
            )
        except Exception as e:
            # Log error but don't fail project deletion
            logger.error(
                "project_directory_deletion_failed",
                project_id=project_id,
                error=str(e),
            )

        return True
    return False
