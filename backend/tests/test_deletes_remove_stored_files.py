# ruff: noqa: F401, F811 -- imported fixtures, used by name
"""Deleting a project or a user removes the files that only its rows named.

Through the routes, on the migrated schema, over a storage that holds its files in
memory: each file exists before the delete.
"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.models.ai_prompt import AIPromptTemplate
from app.models.automation_screenshot import AutomationScreenshot
from app.models.automation_session import AutomationSession
from app.models.capture import CaptureScreenshot, CaptureSession
from app.models.execution_screenshot import (
    ExecutionScreenshot,
    ExecutionScreenshotType,
)
from app.models.organization import Organization
from app.models.project import Project
from app.models.project_assets import ProjectImage, ProjectScreenshot
from app.models.project_version import ProjectVersion
from app.models.shared_file import SharedFile
from app.models.storage_usage import StorageUsage
from app.models.template_candidate import TemplateCandidate
from app.models.training_job import TrainingJob, TrainingJobStatus
from app.models.user import User
from app.repositories.organization import organization_repo
from app.services import avatar_service as avatar_module
from app.services import project_file_references
from app.services.project_file_references import delete_files
from app.worker.tasks import _tasks_module
from tests.test_deletes_on_migrated_schema import (
    SessionFactory,
    _add,
    _add_execution_run,
    _add_project,
    _add_user,
    _delete_over_http,
    _exists,
    _no_project_directories,
)

STORAGE = "https://objects.example/"
NOW = datetime(2027, 1, 2, tzinfo=UTC)


class _Storage:
    """Object storage in memory."""

    def __init__(self) -> None:
        self.files: set[str] = set()
        self.backend = SimpleNamespace(key_from_object_url=self._key)

    @staticmethod
    def _key(url: str) -> str | None:
        return url.removeprefix(STORAGE) if url.startswith(STORAGE) else None

    def delete_file(self, key: str) -> bool:
        if key not in self.files:
            return False
        self.files.remove(key)
        return True


@pytest.fixture
def storage(monkeypatch: pytest.MonkeyPatch) -> _Storage:
    memory = _Storage()
    monkeypatch.setattr(project_file_references, "object_storage", memory)
    monkeypatch.setattr(avatar_module, "object_storage", memory)
    return memory


# --- One row of each kind, and the keys it names -----------------------------
#
# ``stray`` is a key outside the row's own folder. No delete may follow it.


async def _images(
    factory: SessionFactory, project: Project, user: User, stray: str | None = None
) -> set[str]:
    folder = f"images/{user.id}/{project.id}"
    image, thumbnail, mask, shot = (f"{folder}/{n}" for n in ("i", "t", "m", "s"))
    size = {"width": 1, "height": 1, "size_bytes": 1}
    await _add(
        factory,
        ProjectImage(
            project_id=project.id,
            user_id=user.id,
            name="image",
            s3_key=stray or image,
            thumbnail_s3_key=thumbnail,
            mask_s3_key=mask,
            source="uploaded",
            **size,
        ),
        ProjectScreenshot(
            project_id=project.id,
            user_id=user.id,
            name="screenshot",
            s3_key=stray or shot,
            source="uploaded",
            **size,
        ),
    )
    return {thumbnail, mask} if stray else {image, thumbnail, mask, shot}


async def _capture(
    factory: SessionFactory, project: Project, user: User, stray: str | None = None
) -> set[str]:
    session = CaptureSession(
        id=uuid.uuid4(), project_id=project.id, user_id=user.id, name="session"
    )
    await _add(factory, session)
    image = f"capture/{session.id}/screenshots/1.png"
    thumbnail = f"capture/{session.id}/thumbnails/1_thumb.png"
    await _add(
        factory,
        CaptureScreenshot(
            session_id=session.id,
            sequence_number=1,
            image_url=STORAGE + (stray or image),
            thumbnail_url=STORAGE + thumbnail,
            width=1,
            height=1,
        ),
    )
    return {thumbnail} if stray else {image, thumbnail}


async def _execution(
    factory: SessionFactory, project: Project, user: User, stray: str | None = None
) -> set[str]:
    run = await _add_execution_run(factory, project)
    image = f"execution/{run.id}/screenshots/1.png"
    thumbnail = f"execution/{run.id}/screenshots/1_thumb.png"
    await _add(
        factory,
        ExecutionScreenshot(
            run_id=run.id,
            sequence_number=1,
            screenshot_type=list(ExecutionScreenshotType)[0],
            storage_path=stray or image,
            image_url=STORAGE + image,
            thumbnail_url=STORAGE + thumbnail,
            width=1,
            height=1,
            file_size_bytes=1,
            captured_at=NOW,
        ),
    )
    return {thumbnail} if stray else {image, thumbnail}


async def _candidate(
    factory: SessionFactory, project: Project, user: User, stray: str | None = None
) -> set[str]:
    candidate_id = uuid.uuid4()
    # The runner spells the id, and its files are keyed as it did.
    folder = f"template-capture/sessions/s1/candidates/{str(candidate_id).upper()}"
    await _add(
        factory,
        TemplateCandidate(
            id=candidate_id,
            session_id="s1",
            project_id=project.id,
            click_x=1,
            click_y=1,
            timestamp=1.0,
            frame_number=1,
            primary_boundary={},
            pixel_data_path=f"{folder}/image.png",
            thumbnail_url="https://signed.example/thumbnail.webp?expires=1",
            mask_path=stray or f"{folder}/mask.png",
        ),
    )
    files = {f"{folder}/image.png", f"{folder}/thumbnail.webp"}
    return files if stray else files | {f"{folder}/mask.png"}


async def _training(
    factory: SessionFactory, project: Project, user: User, stray: str | None = None
) -> set[str]:
    job_id = uuid.uuid4()
    model = f"models/{project.id}/{job_id}/best.pt"
    await _add(
        factory,
        TrainingJob(
            id=job_id,
            project_id=project.id,
            user_id=user.id,
            model_type="detection",
            output_path=stray or model,
        ),
    )
    return set() if stray else {model}


AddRows = Callable[..., Awaitable[set[str]]]
KINDS = [_images, _capture, _execution, _candidate, _training]
every_kind = pytest.mark.parametrize("add_rows", KINDS, ids=lambda f: f.__name__[1:])


async def _list_image(factory: SessionFactory, project: Project, key: str) -> None:
    """Name ``key`` in the project's ``configuration``, as an import does."""
    async with factory() as db:
        stored = await db.get(Project, project.id)
        assert stored is not None
        stored.configuration = {"images": [{"s3_key": key}]}  # type: ignore[assignment]
        await db.commit()


def _version(project: Project, *keys: str) -> ProjectVersion:
    images = [{"s3_key": key} for key in keys]
    return ProjectVersion(
        project_id=project.id,
        version_number=1,
        snapshot={"configuration": {"images": images}},
    )


def _block_project(project: Project, owner: User) -> AIPromptTemplate:
    """A row whose foreign key refuses the delete."""
    return AIPromptTemplate(
        id=uuid.uuid4().hex,
        name="prompt",
        prompt="text",
        project_id=project.id,
        created_by=owner.id,
    )


# --- Projects -----------------------------------------------------------------


@pytest.mark.asyncio
@every_kind
async def test_a_deleted_projects_files_go_with_it(
    session_factory: SessionFactory, storage: _Storage, add_rows: AddRows
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    other = await _add_project(session_factory, owner)
    theirs = await add_rows(session_factory, other, owner)
    mine = await add_rows(session_factory, project, owner)
    storage.files = mine | theirs

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert mine and storage.files == theirs


@pytest.mark.asyncio
@every_kind
async def test_a_row_cannot_take_a_file_that_is_not_its_own(
    session_factory: SessionFactory, storage: _Storage, add_rows: AddRows
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    stray = f"images/{uuid.uuid4()}/{uuid.uuid4()}/theirs.png"
    mine = await add_rows(session_factory, project, owner, stray)
    storage.files = mine | {stray}

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert storage.files == {stray}


@pytest.mark.asyncio
async def test_a_refused_project_delete_removes_no_file(
    session_factory: SessionFactory, storage: _Storage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    files: set[str] = set()
    for add_rows in KINDS:
        files |= await add_rows(session_factory, project, owner)
    await _add(session_factory, _block_project(project, owner))
    storage.files = set(files)

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 409, response.text
    assert storage.files == files


@pytest.mark.asyncio
@every_kind
async def test_a_file_another_project_lists_stays_and_stays_counted(
    session_factory: SessionFactory, storage: _Storage, add_rows: AddRows
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    other = await _add_project(session_factory, await _add_user(session_factory))
    files = await add_rows(session_factory, project, owner)
    shared = min(files)
    await _list_image(session_factory, other, shared)
    usage = {
        key: StorageUsage(
            user_id=owner.id,
            project_id=project.id,
            file_type="file",
            file_size=1,
            file_path=key,
        )
        for key in files
    }
    await _add(session_factory, *usage.values())
    storage.files = set(files)

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert storage.files == {shared}
    counted = {
        key
        for key, row in usage.items()
        if await _exists(session_factory, StorageUsage, row.id)
    }
    assert counted == {shared}


@pytest.mark.asyncio
async def test_a_file_another_projects_row_names_stays(
    session_factory: SessionFactory, storage: _Storage
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    other = await _add_project(session_factory, owner)
    files = await _images(session_factory, project, owner)
    shared = min(files)
    await _images(session_factory, other, owner, stray=shared)
    storage.files = set(files)

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert storage.files == {shared}


@pytest.mark.asyncio
async def test_a_file_another_projects_saved_version_lists_stays(
    session_factory: SessionFactory, storage: _Storage
) -> None:
    """Restoring the version brings the key back."""
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    other = await _add_project(session_factory, owner)
    files = await _images(session_factory, project, owner)
    saved = min(files)
    await _add(session_factory, _version(other, saved), _version(project, *files))
    storage.files = set(files)

    response = await _delete_over_http(
        session_factory, f"/api/v1/projects/{project.id}", owner
    )

    assert response.status_code == 200, response.text
    assert storage.files == {saved}


@pytest.mark.asyncio
@pytest.mark.parametrize("deleted", [False, True])
async def test_a_model_trained_for_a_deleted_job_is_removed(
    session_factory: SessionFactory, storage: _Storage, deleted: bool
) -> None:
    owner = await _add_user(session_factory)
    project = await _add_project(session_factory, owner)
    job_id = uuid.uuid4()
    if not deleted:
        await _add(
            session_factory,
            TrainingJob(id=job_id, project_id=project.id, model_type="detection"),
        )
    model = f"models/{project.id}/{job_id}/best.pt"
    storage.files = {model}

    async with session_factory() as db:
        await _tasks_module._record_training_result(
            db,
            job_id,
            status=TrainingJobStatus.COMPLETED.value,
            error=None,
            storage_key=model,
            presigned_url=None,
        )

    assert storage.files == (set() if deleted else {model})
    async with session_factory() as db:
        job = await db.get(TrainingJob, job_id)
        assert (job and job.output_path) == (None if deleted else model)


@pytest.mark.asyncio
async def test_every_file_is_tried_and_the_deleted_ones_are_named(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def delete(key: str) -> bool:
        if key == "broken":
            raise RuntimeError("storage is down")
        return key != "denied"

    monkeypatch.setattr(
        project_file_references, "object_storage", SimpleNamespace(delete_file=delete)
    )
    keys = [str(n) for n in range(40)]

    assert await delete_files(["broken", *keys, "denied"]) == keys


# --- Users --------------------------------------------------------------------


async def _automation(factory: SessionFactory, user: User, key: str) -> None:
    session = AutomationSession(
        id=uuid.uuid4(),
        user_id=user.id,
        runner_version="1",
        runner_os="linux",
        runner_hostname="host",
        configuration_snapshot={},
    )
    await _add(factory, session)
    await _add(
        factory,
        AutomationScreenshot(
            session_id=session.id,
            name="s",
            storage_path=key,
            width=1,
            height=1,
            timestamp=NOW,
        ),
    )


def _shared_file(user: User, path: Path) -> SharedFile:
    path.parent.mkdir(exist_ok=True)
    path.write_text("shared")
    return SharedFile(
        user_id=user.id,
        source_device_id="device",
        filename=path.name,
        content_type="text/plain",
        size_bytes=6,
        storage_path=str(path),
    )


async def _set_avatar(factory: SessionFactory, user: User, url: str) -> None:
    async with factory() as db:
        stored = await db.get(User, user.id)
        assert stored is not None
        stored.avatar_url = url
        await db.commit()


@pytest.mark.asyncio
async def test_a_deleted_users_files_go_with_them(
    session_factory: SessionFactory, storage: _Storage, tmp_path: Path
) -> None:
    """Their projects' files, whoever put them there, and their own elsewhere."""
    admin = await _add_user(session_factory)
    target = await _add_user(session_factory)
    own = await _add_project(session_factory, target)
    elsewhere = await _add_project(session_factory, admin)
    gone: set[str] = set()
    for add_rows in (_images, _capture, _execution, _candidate, _training):
        gone |= await add_rows(session_factory, own, target)
    gone |= await _images(session_factory, own, admin)
    gone |= await _images(session_factory, elsewhere, target)
    gone |= await _capture(session_factory, elsewhere, target)
    automation = f"automation/{target.id}/{uuid.uuid4()}/1.png"
    await _automation(session_factory, target, automation)
    gone.add(automation)
    kept = await _images(session_factory, elsewhere, admin)
    kept |= await _capture(session_factory, elsewhere, admin)
    stray = f"automation/{admin.id}/{uuid.uuid4()}/1.png"
    await _automation(session_factory, target, stray)
    kept.add(stray)
    storage.files = gone | kept

    mine = tmp_path / str(target.id) / "a.txt"
    theirs = tmp_path / str(admin.id) / "b.txt"
    await _add(
        session_factory, _shared_file(target, mine), _shared_file(target, theirs)
    )

    response = await _delete_over_http(
        session_factory, f"/api/v1/users/{target.id}", admin
    )

    assert response.status_code == 200, response.text
    assert not await _exists(session_factory, User, target.id)
    assert storage.files == kept
    assert not mine.parent.exists()
    assert theirs.exists()


@pytest.mark.asyncio
async def test_a_refused_user_delete_removes_no_file(
    session_factory: SessionFactory, storage: _Storage, tmp_path: Path
) -> None:
    admin = await _add_user(session_factory)
    target = await _add_user(session_factory)
    project = await _add_project(session_factory, target)
    files = await _images(session_factory, project, target)
    storage.files = set(files)
    path = tmp_path / str(target.id) / "a.txt"
    await _add(
        session_factory,
        _shared_file(target, path),
        Organization(
            name="personal", slug=uuid.uuid4().hex, owner_id=target.id, settings={}
        ),
    )

    response = await _delete_over_http(
        session_factory, f"/api/v1/users/{target.id}", admin
    )

    assert response.status_code == 409, response.text
    assert await _exists(session_factory, User, target.id)
    assert storage.files == files
    assert path.exists()


@pytest.mark.asyncio
async def test_a_refused_user_delete_does_not_wait_for_a_member_change(
    session_factory: SessionFactory, storage: _Storage
) -> None:
    """A member change holds the organization, then needs its actor's user row. A
    delete that holds the user and waits for the organization would deadlock.
    """
    admin = await _add_user(session_factory)
    target = await _add_user(session_factory)
    organization = Organization(
        id=uuid.uuid4(),
        name="personal",
        slug=uuid.uuid4().hex,
        owner_id=target.id,
        settings={},
    )
    await _add(session_factory, organization)

    async with session_factory() as db:
        await organization_repo.lock(db, organization.id)
        response = await asyncio.wait_for(
            _delete_over_http(session_factory, f"/api/v1/users/{target.id}", admin),
            timeout=30,
        )

    assert response.status_code == 409, response.text


@pytest.mark.asyncio
async def test_a_file_the_remaining_project_lists_outlives_its_uploader(
    session_factory: SessionFactory, storage: _Storage
) -> None:
    admin = await _add_user(session_factory)
    target = await _add_user(session_factory)
    project = await _add_project(session_factory, admin)
    files = await _images(session_factory, project, target)
    listed = min(files)
    await _list_image(session_factory, project, listed)
    storage.files = set(files)

    response = await _delete_over_http(
        session_factory, f"/api/v1/users/{target.id}", admin
    )

    assert response.status_code == 200, response.text
    assert storage.files == {listed}


@pytest.mark.asyncio
async def test_a_file_the_remaining_projects_saved_version_lists_stays(
    session_factory: SessionFactory, storage: _Storage
) -> None:
    admin = await _add_user(session_factory)
    target = await _add_user(session_factory)
    project = await _add_project(session_factory, admin)
    files = await _images(session_factory, project, target)
    saved = min(files)
    await _add(session_factory, _version(project, saved))
    storage.files = set(files)

    response = await _delete_over_http(
        session_factory, f"/api/v1/users/{target.id}", admin
    )

    assert response.status_code == 200, response.text
    assert storage.files == {saved}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("avatar", "also_admins", "removed"),
    [
        (STORAGE + "avatars/{name}.jpg", False, True),
        (STORAGE + "avatars/{name}.jpg", True, False),
        ("https://pictures.example/photos/{name}.jpg", False, False),
    ],
    ids=["theirs", "shared", "provider"],
)
async def test_a_deleted_users_avatar_goes_when_it_is_only_theirs(
    session_factory: SessionFactory,
    storage: _Storage,
    monkeypatch: pytest.MonkeyPatch,
    avatar: str,
    also_admins: bool,
    removed: bool,
) -> None:
    monkeypatch.setattr(avatar_module.settings, "STORAGE_BACKEND", "s3")
    admin = await _add_user(session_factory)
    target = await _add_user(session_factory)
    avatar = avatar.format(name=uuid.uuid4())
    await _set_avatar(session_factory, target, avatar)
    if also_admins:
        await _set_avatar(session_factory, admin, avatar)
    key = "/".join(avatar.split("/")[-2:])
    storage.files = {key}

    response = await _delete_over_http(
        session_factory, f"/api/v1/users/{target.id}", admin
    )

    assert response.status_code == 200, response.text
    assert (storage.files == set()) is removed
