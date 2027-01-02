"""
Keeping stored files and the rows that name them in step.

Importing a configuration copies its storage keys, so a file can be named by a
project other than the one it was uploaded to. A path that deletes a project's
files asks here first.

Deleting a project or a user takes many rows with it by cascade, and the files
those rows name have to follow: ``files_going_with`` reads them before the
delete, and ``delete_stored_files`` removes them once it has committed.
"""

import asyncio
import json
from collections.abc import Iterable, Mapping, Sequence
from typing import Any
from uuid import UUID

import structlog
from sqlalchemy import String, cast, func, or_, select, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.automation_screenshot import AutomationScreenshot
from app.models.automation_session import AutomationSession
from app.models.capture import CaptureScreenshot, CaptureSession
from app.models.execution_run import ExecutionRun
from app.models.execution_screenshot import ExecutionScreenshot
from app.models.project import Project
from app.models.project_assets import ProjectImage, ProjectScreenshot
from app.models.project_version import ProjectVersion
from app.models.storage_usage import StorageUsage
from app.models.template_candidate import TemplateCandidate
from app.models.training_job import TrainingJob
from app.services.object_storage import object_storage
from app.services.storage_service import StorageService

logger = structlog.get_logger(__name__)

#: Storage keys, each with the user whose usage row counts the file, or ``None``
#: for a kind of file that nobody's usage counts.
StoredFiles = dict[str, UUID | None]

#: Files deleted at once. A project can have thousands, and the request waits.
_PARALLEL_DELETES = 16

#: The start of a key that does not contain its project's id.
_FOLDERS_WITHOUT_PROJECT = (
    "capture/",
    "execution/",
    "automation/",
    "template-capture/",
)
_KEY_WITHOUT_PROJECT = r"(capture|execution|automation)/[0-9a-f]{8}-|template-capture/"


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
    """The text of every other project's ``configuration``, saved versions
    included, that mentions ``project_id``.

    A key of this project's that appears in it is still in use.
    """
    return await _configurations_naming(db, [project_id], leaving_out=[project_id])


async def _configurations_naming(
    db: AsyncSession,
    project_ids: Iterable[UUID],
    *,
    leaving_out: Iterable[UUID],
    without_project: bool = False,
) -> str:
    """The text of the configurations that mention one of ``project_ids``, and
    ``without_project`` also those that name a file whose key has no project id.

    Saved versions count: restoring one brings its keys back.
    """
    # One pattern for all the ids: a configuration is then converted once.
    ids = "|".join(project_id.hex for project_id in project_ids)
    left_out = list(leaving_out)
    found: list[str] = []
    for column, project in (
        (Project.configuration, Project.id),
        (ProjectVersion.snapshot, ProjectVersion.project_id),
    ):
        text = cast(column, String)
        mentions = []
        if ids:
            # A key spells the id as its upload URL did: any case, hyphens or not.
            plain = func.replace(func.lower(text), "-", "")
            mentions.append(plain.regexp_match(ids))
        if without_project:
            mentions.append(text.regexp_match(_KEY_WITHOUT_PROJECT))
        if not mentions:
            continue
        for configuration in await db.scalars(
            select(column).where(project.not_in(left_out), or_(*mentions))
        ):
            found.append(json.dumps(configuration, ensure_ascii=False))
    return "".join(found)


def _as_id(text: str) -> UUID | None:
    try:
        return UUID(text)
    except ValueError:
        return None


def _project_id_in(key: object) -> UUID | None:
    """The project that ``key`` names a file uploaded to, if it does.

    Uploads are stored at ``<kind>/<user id>/<project id>/...``. Parsed, because
    an upload keys the id as its URL spelled it.
    """
    if not isinstance(key, str) or len(segments := key.split("/")) < 3:
        return None
    return _as_id(segments[2])


def _under(prefix: str, *keys: str | None) -> list[str]:
    """The keys below ``prefix``, the folder of the row that names them.

    A row that names anything else does not own it, so its delete leaves it.
    """
    kept = []
    for key in filter(None, keys):
        if key.startswith(prefix):
            kept.append(key)
        else:
            logger.warning("stored_file_not_this_rows", key=key, folder=prefix)
    return kept


def _key_of_url(url: str | None) -> str | None:
    return object_storage.backend.key_from_object_url(url) if url else None


def capture_screenshot_keys(session_id: UUID, screenshot: Any) -> list[str]:
    """The files of one capture screenshot. Only its own session's objects: a URL
    that names any other key is left alone.
    """
    keys: list[str] = []
    for url in (screenshot.image_url, screenshot.thumbnail_url):
        if not url:
            continue
        key = object_storage.backend.key_from_object_url(url)
        if key is None or not key.startswith(f"capture/{session_id}/"):
            logger.warning(
                "screenshot_file_not_this_sessions",
                session_id=str(session_id),
                screenshot_id=str(screenshot.id),
            )
        else:
            keys.append(key)
    return keys


def _candidate_keys(candidate: Any) -> list[str]:
    """The files of one template candidate; its thumbnail is beside its image."""
    image = candidate.pixel_data_path
    thumbnail = (
        f"{image.rsplit('/', 1)[0]}/thumbnail.webp"
        if image and candidate.thumbnail_url
        else None
    )
    folder = f"template-capture/sessions/{candidate.session_id}/candidates/"
    return [
        key
        for key in _under(folder, image, thumbnail, candidate.mask_path)
        # Keyed as the client spelled the id, so parsed.
        if _as_id(key.removeprefix(folder).split("/")[0]) == candidate.id
    ]


def _listed_files(project: Project) -> list[str]:
    """The project's files that its ``configuration`` lists as images.

    It is JSON that clients write, so its shape is not taken for granted, and a
    key has to be this project's: it could name another project's file.
    """
    config: dict[str, Any] = dict(project.configuration or {})
    images = config.get("images")
    return [
        image["s3_key"]
        for image in (images if isinstance(images, list) else [])
        if isinstance(image, dict) and _project_id_in(image.get("s3_key")) == project.id
    ]


async def _asset_files(db: AsyncSession, images: Any, screenshots: Any) -> StoredFiles:
    """The files of the image and screenshot rows that match, with their uploader."""
    rows = [
        *await db.execute(
            select(
                ProjectImage.project_id,
                ProjectImage.user_id,
                ProjectImage.s3_key,
                ProjectImage.thumbnail_s3_key,
                ProjectImage.mask_s3_key,
            ).where(images)
        ),
        *await db.execute(
            select(
                ProjectScreenshot.project_id,
                ProjectScreenshot.user_id,
                ProjectScreenshot.s3_key,
            ).where(screenshots)
        ),
    ]
    return {
        key: uploader
        for project_id, uploader, *keys in rows
        for key in keys
        if key and _project_id_in(key) == project_id
    }


async def _capture_files(db: AsyncSession, where: Any) -> StoredFiles:
    """The files of every capture session that matches ``where``."""
    # Held, so no screenshot joins a session between this read and the delete.
    await db.execute(select(CaptureSession.id).where(where).with_for_update())
    screenshots = await db.execute(
        select(
            CaptureScreenshot.id,
            CaptureScreenshot.session_id,
            CaptureSession.user_id,
            CaptureScreenshot.image_url,
            CaptureScreenshot.thumbnail_url,
        )
        .join(CaptureSession, CaptureSession.id == CaptureScreenshot.session_id)
        .where(where)
    )
    return {
        key: row.user_id
        for row in screenshots
        for key in capture_screenshot_keys(row.session_id, row)
    }


async def _files_of_projects(
    db: AsyncSession, project_ids: Sequence[UUID]
) -> StoredFiles:
    """The files that rows going with these projects name.

    Not recording frames: ``project.recordings`` is the runner's table, which has
    no project, so the ``Recording`` model cannot be read from it.
    """
    files = await _asset_files(
        db,
        ProjectImage.project_id.in_(project_ids),
        ProjectScreenshot.project_id.in_(project_ids),
    )
    files |= await _capture_files(db, CaptureSession.project_id.in_(project_ids))

    uncounted: list[str] = []
    runs = ExecutionRun.project_id.in_(project_ids)
    # Held for the same reason as the capture sessions.
    await db.execute(select(ExecutionRun.id).where(runs).with_for_update())
    for run_id, path, thumbnail_url in await db.execute(
        select(
            ExecutionScreenshot.run_id,
            ExecutionScreenshot.storage_path,
            ExecutionScreenshot.thumbnail_url,
        )
        .join(ExecutionRun, ExecutionRun.id == ExecutionScreenshot.run_id)
        .where(runs)
    ):
        uncounted += _under(f"execution/{run_id}/", path, _key_of_url(thumbnail_url))
    for candidate in await db.execute(
        select(
            TemplateCandidate.id,
            TemplateCandidate.session_id,
            TemplateCandidate.pixel_data_path,
            TemplateCandidate.thumbnail_url,
            TemplateCandidate.mask_path,
        ).where(TemplateCandidate.project_id.in_(project_ids))
    ):
        uncounted += _candidate_keys(candidate)
    for job_id, project_id, key in await db.execute(
        # Held: a job that ends meanwhile waits, and then finds its row gone.
        select(TrainingJob.id, TrainingJob.project_id, TrainingJob.output_path)
        .where(TrainingJob.project_id.in_(project_ids))
        .with_for_update()
    ):
        uncounted += _under(f"models/{project_id}/{job_id}/", key)
    return files | dict.fromkeys(uncounted)


async def _files_of_user(db: AsyncSession, user_id: UUID) -> StoredFiles:
    """The files that the user's own rows name, in anybody's project."""
    files = await _asset_files(
        db, ProjectImage.user_id == user_id, ProjectScreenshot.user_id == user_id
    )
    files |= await _capture_files(db, CaptureSession.user_id == user_id)
    paths = await db.scalars(
        select(AutomationScreenshot.storage_path)
        .join(
            AutomationSession, AutomationSession.id == AutomationScreenshot.session_id
        )
        .where(AutomationSession.user_id == user_id)
    )
    return files | dict.fromkeys(_under(f"automation/{user_id}/", *paths))


async def _named_by_rows_that_stay(
    db: AsyncSession,
    keys: Sequence[str],
    project_ids: Sequence[UUID],
    user_id: UUID | None,
) -> set[str]:
    """Which of ``keys`` an image or screenshot row outside the delete names."""
    wanted = func.any(cast(keys, ARRAY(String)))
    named: set[str] = set()
    for model, columns in (
        (
            ProjectImage,
            (
                ProjectImage.s3_key,
                ProjectImage.thumbnail_s3_key,
                ProjectImage.mask_s3_key,
            ),
        ),
        (ProjectScreenshot, (ProjectScreenshot.s3_key,)),
    ):
        stays: list[Any] = [model.project_id.not_in(project_ids)]
        if user_id is not None:
            stays.append(model.user_id != user_id)
        for row in await db.execute(
            select(*columns).where(
                *stays, or_(*(column == wanted for column in columns))
            )
        ):
            named.update(row)
    return named.intersection(keys)


async def files_going_with(
    db: AsyncSession,
    projects: Sequence[Project],
    *,
    listed_for: UUID,
    user_id: UUID | None = None,
) -> StoredFiles:
    """The files to delete once these projects, and this user, are deleted.

    Lock the projects, and the user, first. Most rows that name a file need one of
    them, and the rest need a session, run or job that is held here, so none can be
    added between this read and the delete. Automation sessions are not held:
    nothing in this service adds their screenshots.

    A file that another project's ``configuration`` or another row still names is
    left out. It stays stored and so stays counted: its usage row is detached here
    from the project it would go with. ``listed_for`` is whose usage counts a file
    that only ``configuration`` names.
    """
    project_ids: list[UUID] = [project.id for project in projects]  # type: ignore[misc]
    # Each file once, the ones ``configuration`` lists first.
    files: StoredFiles = {
        key: listed_for for project in projects for key in _listed_files(project)
    }
    files |= await _files_of_projects(db, project_ids)
    mentioned = set(project_ids)
    if user_id is not None:
        users = await _files_of_user(db, user_id)
        mentioned.update(filter(None, map(_project_id_in, users)))
        files |= users

    # Read from the usage rows too: an image may have been deleted from its
    # project before, and another project's configuration still name the file.
    counted = list(
        await db.scalars(
            select(StorageUsage.file_path).where(
                StorageUsage.project_id.in_(project_ids)
            )
        )
    )
    configurations = await _configurations_naming(
        db,
        mentioned,
        leaving_out=project_ids,
        without_project=any(
            key.startswith(_FOLDERS_WITHOUT_PROJECT) for key in (*files, *counted)
        ),
    )
    in_rows = await _named_by_rows_that_stay(db, list(files), project_ids, user_id)
    in_use = {
        key for key in {*files, *counted} if key in in_rows or key in configurations
    }
    await db.execute(
        update(StorageUsage)
        .where(
            StorageUsage.project_id.in_(project_ids),
            StorageUsage.file_path.in_([path for path in counted if path in in_use]),
        )
        .values(project_id=None)
    )
    return {key: owner for key, owner in files.items() if key not in in_use}


async def delete_files(keys: Iterable[str]) -> list[str]:
    """Delete stored files, several at once; the ones that are gone, in order.

    Each in a worker thread. One that cannot be deleted is logged, and does not
    stop the others.
    """
    limit = asyncio.Semaphore(_PARALLEL_DELETES)

    async def deleted(key: str) -> bool:
        async with limit:
            try:
                # The backends report a failed delete by returning False.
                if await asyncio.to_thread(object_storage.delete_file, key):
                    return True
                logger.error("stored_file_not_deleted", key=key, error="not deleted")
            except Exception as e:
                logger.error("stored_file_not_deleted", key=key, error=str(e))
        return False

    wanted = list(keys)
    outcomes = await asyncio.gather(*(deleted(key) for key in wanted))
    return [key for key, gone in zip(wanted, outcomes, strict=True) if gone]


async def delete_stored_files(
    db: AsyncSession, files: Mapping[str, UUID | None]
) -> int:
    """Delete the files and stop counting them. Call it after the commit that
    deleted their rows: a refused delete must not leave rows without files.
    """
    gone = await delete_files(files)
    for key in gone:
        owner = files[key]
        if owner is None:
            continue
        try:
            await StorageService.delete_file_record(db, key, owner)
        except Exception as e:
            logger.error("storage_record_not_deleted", key=key, error=str(e))
            # A failed statement aborts the transaction; clear it so the next
            # record can still be deleted.
            await db.rollback()
    return len(gone)
