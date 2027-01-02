"""An uploaded project image is recorded, listed and deletable.

The upload was answered by a second handler that stored the bytes and a
``storage_usage`` row but no ``ProjectImage``, so the list never showed it.
These tests go through HTTP because calling the right handler directly would
pass on that tree.
"""

import asyncio
import io
import struct
import threading
import zlib
from collections.abc import AsyncGenerator, Callable
from pathlib import Path
from unittest.mock import Mock
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import HTTPException
from PIL import Image
from PIL.PngImagePlugin import PngInfo
from sqlalchemy import func, select, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.api.v1.endpoints import project_images
from app.crud import project as project_crud
from app.main import app
from app.models.organization import PermissionLevel, ProjectAccessControl
from app.models.project import Project
from app.models.project_assets import ProjectImage, ProjectScreenshot
from app.models.storage_usage import StorageUsage
from app.models.user import User
from app.services import image_decode_guard
from app.services import project_image_service as project_image_service_module
from app.services.project_image_service import project_image_service
from app.services.storage import object_storage
from app.services.storage.local_backend import LocalBackend
from app.services.storage_service import StorageService

FIXTURES = Path(__file__).parent.parent / "fixtures" / "image_decode"
PNG = (FIXTURES / "two_tone.png").read_bytes()


def _png_with_oversized_text() -> bytes:
    """Pillow refuses this one with a bare ``ValueError``."""
    info = PngInfo()
    info.add_text("k", "a" * (2 * 1024 * 1024), zip=True)
    out = io.BytesIO()
    Image.new("RGB", (4, 4)).save(out, "PNG", pnginfo=info)
    return out.getvalue()


def _png_with_empty_profile_after_pixels() -> bytes:
    """Opens, then Pillow's ``load`` lets a bare ``IndexError`` out."""
    end = PNG.rindex(b"IEND") - 4
    chunk = struct.pack(">I", 0) + b"iCCP" + struct.pack(">I", zlib.crc32(b"iCCP"))
    return PNG[:end] + chunk + PNG[end:]


@pytest_asyncio.fixture
async def project(async_db_session: AsyncSession, test_user: User) -> Project:
    project = Project(name="p", configuration={}, owner_id=test_user.id)
    async_db_session.add(project)
    await async_db_session.flush()
    return project


@pytest_asyncio.fixture
async def editor(
    async_db_session: AsyncSession, project: Project, test_user: User
) -> User:
    """A second user with EDIT on ``project``."""
    user = User(
        email=f"editor_{uuid4()}@example.com",
        username=f"editor_{uuid4().hex[:8]}",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.flush()
    async_db_session.add(
        ProjectAccessControl(
            project_id=project.id,
            user_id=user.id,
            permission_level=PermissionLevel.EDIT,
            created_by=test_user.id,
        )
    )
    await async_db_session.flush()
    return user


@pytest_asyncio.fixture
async def act_as(
    async_db_session: AsyncSession, test_user: User
) -> AsyncGenerator[Callable[[User], None], None]:
    def become(user: User) -> None:
        app.dependency_overrides[get_current_active_user_async] = lambda: user

    app.dependency_overrides[get_async_db] = lambda: async_db_session
    become(test_user)
    try:
        yield become
    finally:
        app.dependency_overrides.pop(get_async_db, None)
        app.dependency_overrides.pop(get_current_active_user_async, None)


@pytest_asyncio.fixture
async def client(
    act_as: Callable[[User], None], tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncGenerator[httpx.AsyncClient, None]:
    monkeypatch.setattr(object_storage, "backend", LocalBackend(base_path=tmp_path))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as http:
        yield http


async def _upload(
    client: httpx.AsyncClient,
    project_id: UUID,
    data: bytes = PNG,
    filename: str = "i.png",
) -> httpx.Response:
    return await client.post(
        f"/api/v1/projects/{project_id}/images/upload",
        files={"file": (filename, data, "image/png")},
    )


async def _listed(client: httpx.AsyncClient, project_id: UUID) -> list[str]:
    response = await client.get(f"/api/v1/projects/{project_id}/images")
    assert response.status_code == 200, response.text
    return [image["id"] for image in response.json()["images"]]


async def _count(db: AsyncSession, model: type) -> int:
    return (await db.execute(select(func.count()).select_from(model))).scalar_one()


async def _add_screenshot(
    db: AsyncSession, project: Project, owner: User
) -> ProjectScreenshot:
    """A screenshot row and its usage; no file is stored."""
    key = f"screenshots/{owner.id}/{project.id}/s.png"
    screenshot = ProjectScreenshot(
        id=uuid4(),
        project_id=project.id,
        user_id=owner.id,
        name="s",
        s3_key=key,
        width=1,
        height=1,
        size_bytes=1,
        source="manual_upload",
    )
    usage = StorageUsage(
        user_id=owner.id, file_type="screenshot", file_path=key, file_size=1
    )
    db.add_all([screenshot, usage])
    await db.flush()
    return screenshot


def _stored_files(root: Path) -> list[Path]:
    return [path for path in root.rglob("*") if path.is_file()]


@pytest.mark.asyncio
async def test_an_uploaded_image_is_listed_until_it_is_deleted(
    client: httpx.AsyncClient, project: Project, test_user: User, tmp_path: Path
) -> None:
    upload = await _upload(client, project.id)
    assert upload.status_code == 200, upload.text
    body = upload.json()
    image_id = body["image_id"]
    assert body.keys() == {
        "image_id",
        "s3_key",
        "presigned_url",
        "size",
        "content_type",
        "created_at",
        "status",
    }
    assert body["s3_key"] == (
        f"images/{test_user.id}/{project.id}/originals/{image_id}.png"
    )
    assert (body["size"], body["content_type"]) == (len(PNG), "image/png")
    assert body["status"] == "completed"
    assert body["presigned_url"].startswith(("http", "/")), body["presigned_url"]
    assert (tmp_path / body["s3_key"]).read_bytes() == PNG

    [image] = (await client.get(f"/api/v1/projects/{project.id}/images")).json()[
        "images"
    ]
    assert image["id"] == image_id
    assert image["thumbnail_url"]
    assert (
        tmp_path / f"thumbnails/{test_user.id}/{project.id}/{image_id}.webp"
    ).exists()

    deleted = await client.delete(f"/api/v1/projects/{project.id}/images/{image_id}")
    assert deleted.status_code == 204, deleted.text
    assert await _listed(client, project.id) == []
    assert _stored_files(tmp_path) == []


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("data", "message"),
    [
        pytest.param(
            b"\x89PNG\r\n\x1a\n" + b"0" * 100,
            "The file is not a readable image",
            id="signature-then-junk",
        ),
        pytest.param(
            _png_with_empty_profile_after_pixels(),
            "File content does not match image/png format",
            id="empty-profile-after-pixels",
        ),
        pytest.param(
            _png_with_oversized_text(),
            "The file is not a readable image",
            id="oversized-text-chunk",
        ),
    ],
)
async def test_an_undecodable_image_is_refused_and_nothing_is_stored(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    tmp_path: Path,
    data: bytes,
    message: str,
) -> None:
    response = await _upload(client, project.id, data)
    assert response.status_code == 422, response.text
    assert message in response.text
    assert await _count(async_db_session, ProjectImage) == 0
    assert await _count(async_db_session, StorageUsage) == 0
    assert _stored_files(tmp_path) == []


@pytest.mark.asyncio
async def test_a_truncated_image_is_refused_and_nothing_is_stored(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    tmp_path: Path,
) -> None:
    """Its header is intact, so only decoding the pixels shows the damage."""
    response = await _upload(client, project.id, PNG[: len(PNG) // 2])
    assert response.status_code == 422, response.text
    assert "File content does not match image/png format" in response.text
    assert await _count(async_db_session, ProjectImage) == 0
    assert await _count(async_db_session, StorageUsage) == 0
    assert _stored_files(tmp_path) == []


@pytest.mark.asyncio
async def test_a_decompression_bomb_is_refused(
    client: httpx.AsyncClient,
    project: Project,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 100)
    response = await _upload(client, project.id)
    assert response.status_code == 422, response.text
    assert _stored_files(tmp_path) == []


@pytest.mark.asyncio
async def test_an_image_pillow_would_still_decode_is_refused_for_its_size(
    client: httpx.AsyncClient,
    project: Project,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(image_decode_guard, "MAX_IMAGE_PIXELS", 100)
    response = await _upload(client, project.id)
    assert response.status_code == 422, response.text
    assert "at most 100 are accepted" in response.json()["message"]
    assert _stored_files(tmp_path) == []


@pytest.mark.asyncio
async def test_images_cropped_from_one_screenshot_keep_their_own_thumbnails(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    test_user: User,
    tmp_path: Path,
) -> None:
    screenshot = await _add_screenshot(async_db_session, project, test_user)
    stored = tmp_path / screenshot.s3_key
    stored.parent.mkdir(parents=True)
    stored.write_bytes(PNG)
    images = f"/api/v1/projects/{project.id}/images"
    crop = {
        "screenshot_id": str(screenshot.id),
        "region": {"x": 0, "y": 0, "width": 1, "height": 1},
    }
    first, second = [
        (await client.post(f"{images}/extract", json={**crop, "name": name})).json()
        for name in ("a", "b")
    ]
    deleted = await client.delete(f"{images}/{first['id']}")
    assert deleted.status_code == 204, deleted.text
    [thumbnail] = (tmp_path / "thumbnails").rglob("*.webp")
    assert thumbnail.stem == second["id"]


@pytest.mark.asyncio
@pytest.mark.parametrize("batch", [False, True])
async def test_deleting_another_users_image_clears_their_usage(
    client: httpx.AsyncClient,
    act_as: Callable[[User], None],
    async_db_session: AsyncSession,
    project: Project,
    editor: User,
    batch: bool,
) -> None:
    upload = await _upload(client, project.id)
    assert upload.status_code == 200, upload.text
    image_id = upload.json()["image_id"]
    assert await _count(async_db_session, StorageUsage) == 1, "control: usage recorded"

    act_as(editor)
    images = f"/api/v1/projects/{project.id}/images"
    if batch:
        response = await client.post(
            f"{images}/batch-delete", json={"image_ids": [image_id]}
        )
        assert response.json()["deleted_count"] == 1, response.text
    else:
        response = await client.delete(f"{images}/{image_id}")
        assert response.status_code == 204, response.text

    assert await _listed(client, project.id) == []
    assert await _count(async_db_session, StorageUsage) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("batch", [False, True])
async def test_deleting_another_users_screenshot_clears_their_usage(
    client: httpx.AsyncClient,
    act_as: Callable[[User], None],
    async_db_session: AsyncSession,
    project: Project,
    test_user: User,
    editor: User,
    batch: bool,
) -> None:
    screenshot = await _add_screenshot(async_db_session, project, test_user)

    act_as(editor)
    screenshots = f"/api/v1/projects/{project.id}/screenshots"
    if batch:
        response = await client.post(
            f"{screenshots}/batch-delete",
            json={"screenshot_ids": [str(screenshot.id)]},
        )
        assert response.json()["deleted_count"] == 1, response.text
    else:
        response = await client.delete(f"{screenshots}/{screenshot.id}")
        assert response.status_code == 204, response.text

    assert await _count(async_db_session, ProjectScreenshot) == 0
    assert await _count(async_db_session, StorageUsage) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["image", "screenshot"])
async def test_a_recorded_upload_is_answered_when_its_usage_cannot_be_tracked(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
) -> None:
    """A 500 here would make the browser retry and store the image twice."""
    model: type = ProjectImage if kind == "image" else ProjectScreenshot
    recorded: list[int] = []

    async def fail_in_the_database(db: AsyncSession, **_: object) -> None:
        recorded.append(await _count(db, model))
        db.add(StorageUsage(file_path=None))
        await db.commit()

    monkeypatch.setattr(StorageService, "track_upload", fail_in_the_database)
    response = await client.post(
        f"/api/v1/projects/{project.id}/{kind}s/upload",
        files={"file": ("i.png", PNG, "image/png")},
        params={"name": "a"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["created_at"]
    assert recorded == [1]
    # The failed statement was rolled back, so the session still answers.
    assert (await async_db_session.execute(select(1))).scalar_one() == 1


@pytest.mark.asyncio
async def test_an_edit_of_an_images_metadata_is_saved(
    client: httpx.AsyncClient, async_db_session: AsyncSession, project: Project
) -> None:
    image_id = (await _upload(client, project.id)).json()["image_id"]
    url = f"/api/v1/projects/{project.id}/images/{image_id}"

    edit = {"description": "d", "tags": ["t"], "metadata": {"purpose": "p"}}
    response = await client.patch(url, json=edit)
    assert response.status_code == 200, response.text
    # Read from the stored row, not from the object the edit changed.
    async_db_session.expunge_all()

    image = (await client.get(url)).json()
    assert (image["description"], image["tags"]) == ("d", ["t"])
    assert image["metadata"]["purpose"] == "p"
    assert image["metadata"]["mime_type"] == "image/png"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "edit",
    [
        {"image_type": None},
        {"name": None},
        {"metadata": {"image_type": "x"}},
        {"metadata": {"description": 5}},
        {"metadata": {"tags": "x"}},
        {"metadata": {"mime_type": None}},
    ],
    ids=lambda edit: "-".join([*edit, *(next(iter(edit.values())) or [])]),
)
@pytest.mark.parametrize("kind", ["image", "screenshot"])
async def test_an_edit_cannot_make_the_list_unreadable(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    kind: str,
    edit: dict[str, object],
) -> None:
    assets = f"/api/v1/projects/{project.id}/{kind}s"
    upload = await client.post(
        f"{assets}/upload",
        files={"file": ("i.png", PNG, "image/png")},
        params={"name": "a"},
    )
    assert upload.status_code == 200, upload.text
    [before] = (await client.get(assets)).json()[f"{kind}s"]

    response = await client.patch(f"{assets}/{before['id']}", json=edit)
    assert response.status_code == 200, response.text
    async_db_session.expunge_all()

    listed = await client.get(assets)
    assert listed.status_code == 200, listed.text
    [after] = listed.json()[f"{kind}s"]
    for field in ["name", "description", "image_type", "tags", "content_type"]:
        assert after.get(field) == before.get(field)


@pytest.mark.asyncio
async def test_a_failed_upload_leaves_no_file(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(**_: object) -> None:
        raise OSError("storage is down")

    monkeypatch.setattr(project_image_service, "upload_image", refuse)
    response = await _upload(client, project.id)
    assert response.status_code == 500, response.text
    assert await _count(async_db_session, ProjectImage) == 0
    assert _stored_files(tmp_path) == []


@pytest.mark.asyncio
async def test_an_image_that_cannot_be_recorded_leaves_no_file(
    client: httpx.AsyncClient,
    project: Project,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(project_images, "MAX_NAME_LENGTH", 1000)
    with pytest.raises(DBAPIError):
        await _upload(client, project.id, filename="n" * 300 + ".png")
    assert _stored_files(tmp_path) == []


@pytest.mark.asyncio
async def test_a_long_file_name_is_cut_to_the_column(
    client: httpx.AsyncClient, async_db_session: AsyncSession, project: Project
) -> None:
    response = await _upload(client, project.id, filename="n" * 300 + ".png")
    assert response.status_code == 200, response.text
    [image] = (await async_db_session.execute(select(ProjectImage))).scalars()
    assert image.name == "n" * 255
    assert image.s3_key.endswith(".png")


@pytest.mark.asyncio
@pytest.mark.parametrize("batch", [False, True])
@pytest.mark.parametrize("kind", ["image", "screenshot"])
async def test_a_file_storage_will_not_delete_keeps_its_row_and_usage(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    test_user: User,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    batch: bool,
) -> None:
    if kind == "image":
        model: type = ProjectImage
        asset_id = (await _upload(client, project.id)).json()["image_id"]
    else:
        model = ProjectScreenshot
        screenshot = await _add_screenshot(async_db_session, project, test_user)
        asset_id = str(screenshot.id)
        stored = tmp_path / screenshot.s3_key
        stored.parent.mkdir(parents=True)
        stored.write_bytes(PNG)
    monkeypatch.setattr(object_storage.backend, "delete_file", lambda key: False)

    assets = f"/api/v1/projects/{project.id}/{kind}s"
    if batch:
        response = await client.post(
            f"{assets}/batch-delete", json={f"{kind}_ids": [asset_id]}
        )
        assert response.json()["deleted_count"] == 0, response.text
        assert response.json()["failed_ids"] == [asset_id]
    else:
        response = await client.delete(f"{assets}/{asset_id}")
        assert response.status_code == 502, response.text
    assert await _count(async_db_session, model) == 1
    assert await _count(async_db_session, StorageUsage) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "route", ["images/upload", "images/extract", "screenshots/upload"]
)
async def test_files_are_removed_when_their_row_is_refused(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    test_user: User,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    route: str,
) -> None:
    """As when the project is deleted between storing the file and its row."""
    source = await _add_screenshot(async_db_session, project, test_user)
    (tmp_path / source.s3_key).parent.mkdir(parents=True)
    (tmp_path / source.s3_key).write_bytes(PNG)
    before = _stored_files(tmp_path)
    url = f"/api/v1/projects/{project.id}/{route}"
    stored: list[Path] = []

    async def refuse() -> None:
        stored.extend(_stored_files(tmp_path))
        raise RuntimeError("row refused")

    monkeypatch.setattr(async_db_session, "flush", refuse)
    with pytest.raises(RuntimeError, match="row refused"):
        if route == "images/extract":
            region = {"x": 0, "y": 0, "width": 1, "height": 1}
            await client.post(
                url,
                json={"screenshot_id": str(source.id), "name": "a", "region": region},
            )
        else:
            await client.post(
                url,
                files={"file": ("i.png", PNG, "image/png")},
                params={"name": "a"},
            )

    assert len(stored) > len(before)
    assert _stored_files(tmp_path) == before


@pytest.mark.asyncio
async def test_an_uploaded_screenshot_is_listed_with_its_metadata(
    client: httpx.AsyncClient, async_db_session: AsyncSession, project: Project
) -> None:
    base = f"/api/v1/projects/{project.id}/screenshots"
    upload = await client.post(
        f"{base}/upload",
        files={"file": ("i.png", PNG, "image/png")},
        params={"name": "a"},
    )
    assert upload.status_code == 200, upload.text
    # Listed from the stored row, not from the object the upload made.
    async_db_session.expunge_all()

    response = await client.get(base)

    assert response.status_code == 200, response.text
    [screenshot] = response.json()["screenshots"]
    assert screenshot["metadata"] == {
        "original_filename": "i.png",
        "mime_type": "image/png",
    }

    update = await client.patch(
        f"{base}/{screenshot['id']}", json={"metadata": {"window": "w"}}
    )
    assert update.status_code == 200, update.text
    async_db_session.expunge_all()
    [screenshot] = (await client.get(base)).json()["screenshots"]
    assert screenshot["metadata"] == {
        "original_filename": "i.png",
        "mime_type": "image/png",
        "window": "w",
    }


@pytest.mark.asyncio
async def test_deleting_a_project_removes_every_file_its_rows_name(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    editor: User,
    act_as: Callable[[User], None],
    test_user: User,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(project_crud, "ProjectDirectoryManager", Mock())
    act_as(editor)
    assert (await _upload(client, project.id)).status_code == 200
    # Its usage row names no project, so the project's delete does not cascade to it.
    screenshot = await _add_screenshot(async_db_session, project, editor)
    (tmp_path / screenshot.s3_key).parent.mkdir(parents=True)
    (tmp_path / screenshot.s3_key).write_bytes(PNG)
    mask_key = f"masks/{editor.id}/{project.id}/m.png"
    (tmp_path / mask_key).parent.mkdir(parents=True)
    (tmp_path / mask_key).write_bytes(PNG)
    await async_db_session.execute(update(ProjectImage).values(mask_s3_key=mask_key))
    stored = [p for p in _stored_files(tmp_path) if p.suffix != ".json"]
    assert len(stored) == 4  # the original, its thumbnail, its mask, the screenshot
    assert await _count(async_db_session, StorageUsage) == 2

    act_as(test_user)
    response = await client.delete(f"/api/v1/projects/{project.id}")

    assert response.status_code == 200, response.text
    assert _stored_files(tmp_path) == []
    assert await _count(async_db_session, StorageUsage) == 0


@pytest.mark.asyncio
async def test_deleting_a_project_removes_files_keyed_by_an_uppercase_id(
    client: httpx.AsyncClient, project: Project, tmp_path: Path
) -> None:
    upload = await client.post(
        f"/api/v1/projects/{str(project.id).upper()}/images/upload",
        files={"file": ("i.png", PNG, "image/png")},
    )
    assert upload.status_code == 200, upload.text

    response = await client.delete(f"/api/v1/projects/{project.id}")

    assert response.status_code == 200, response.text
    assert _stored_files(tmp_path) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("original", [False, True], ids=["thumb", "both"])
@pytest.mark.parametrize(
    "spell", [str, lambda i: str(i).upper(), lambda i: i.hex], ids=["own", "up", "hex"]
)
async def test_deleting_a_project_keeps_a_file_another_project_names(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    test_user: User,
    tmp_path: Path,
    spell: Callable[[UUID], str],
    original: bool,
) -> None:
    upload = await client.post(
        f"/api/v1/projects/{spell(project.id)}/images/upload",
        files={"file": ("i.png", PNG, "image/png")},
    )
    assert upload.status_code == 200, upload.text
    key, thumbnail_key = (
        await async_db_session.execute(
            select(ProjectImage.s3_key, ProjectImage.thumbnail_s3_key)
        )
    ).one()
    kept = [key, thumbnail_key] if original else [thumbnail_key]
    async_db_session.add(
        Project(
            name="copy",
            configuration={"images": [{"s3_key": k} for k in kept]},
            owner_id=test_user.id,
        )
    )
    await async_db_session.flush()

    response = await client.delete(f"/api/v1/projects/{project.id}")

    assert response.status_code == 200, response.text
    stored = [p for p in _stored_files(tmp_path) if p.suffix != ".json"]
    assert {p.relative_to(tmp_path).as_posix() for p in stored} == set(kept)
    # The original is the file whose size is counted.
    assert await _count(async_db_session, StorageUsage) == int(original)


@pytest.mark.asyncio
@pytest.mark.parametrize("batch", [False, True], ids=["single", "batch"])
async def test_deleting_an_image_keeps_a_file_another_project_names(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    test_user: User,
    tmp_path: Path,
    batch: bool,
) -> None:
    upload = await _upload(client, project.id)
    assert upload.status_code == 200, upload.text
    image_id, key = (
        await async_db_session.execute(select(ProjectImage.id, ProjectImage.s3_key))
    ).one()
    async_db_session.add(
        Project(
            name="copy",
            configuration={"images": [{"s3_key": key}]},
            owner_id=test_user.id,
        )
    )
    await async_db_session.flush()

    base = f"/api/v1/projects/{project.id}/images"
    if batch:
        response = await client.post(
            f"{base}/batch-delete", json={"image_ids": [str(image_id)]}
        )
        assert response.status_code == 200, response.text
        assert response.json()["deleted_count"] == 1
    else:
        response = await client.delete(f"{base}/{image_id}")
        assert response.status_code == 204, response.text

    stored = [p for p in _stored_files(tmp_path) if p.suffix != ".json"]
    assert [p.relative_to(tmp_path).as_posix() for p in stored] == [key]
    assert await _count(async_db_session, ProjectImage) == 0

    # Nor does the count go when the project it was uploaded to does.
    response = await client.delete(f"/api/v1/projects/{project.id}")
    assert response.status_code == 200, response.text
    assert await _count(async_db_session, StorageUsage) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("batch", [False, True], ids=["single", "batch"])
async def test_deleting_a_screenshot_keeps_a_file_another_project_names(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    test_user: User,
    tmp_path: Path,
    batch: bool,
) -> None:
    await _add_screenshot(async_db_session, project, test_user)
    screenshot_id, key = (
        await async_db_session.execute(
            select(ProjectScreenshot.id, ProjectScreenshot.s3_key)
        )
    ).one()
    (tmp_path / key).parent.mkdir(parents=True)
    (tmp_path / key).write_bytes(PNG)
    async_db_session.add(
        Project(
            name="copy",
            configuration={"screenshots": [{"s3_key": key}]},
            owner_id=test_user.id,
        )
    )
    await async_db_session.flush()

    base = f"/api/v1/projects/{project.id}/screenshots"
    if batch:
        response = await client.post(
            f"{base}/batch-delete", json={"screenshot_ids": [str(screenshot_id)]}
        )
        assert response.status_code == 200, response.text
        assert response.json()["deleted_count"] == 1
    else:
        response = await client.delete(f"{base}/{screenshot_id}")
        assert response.status_code == 204, response.text

    assert (tmp_path / key).is_file()
    assert await _count(async_db_session, ProjectScreenshot) == 0
    assert await _count(async_db_session, StorageUsage) == 1


@pytest.mark.asyncio
async def test_a_cancelled_upload_keeps_its_budget_until_the_thread_ends() -> None:
    started, finish = threading.Event(), threading.Event()

    def slow(image: Image.Image) -> None:
        started.set()
        finish.wait(10)

    async def upload() -> None:
        async with project_image_service.decoded_upload(PNG, "image/png") as decoded:
            await decoded.in_thread(slow)

    task = asyncio.create_task(upload())
    await asyncio.to_thread(started.wait, 10)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert project_image_service._decoding_pixels > 0

    finish.set()
    async with asyncio.timeout(10):
        while project_image_service._decoding_pixels:
            await asyncio.sleep(0.01)


@pytest.mark.asyncio
async def test_an_upload_over_the_decode_budget_is_refused_until_there_is_room(
    client: httpx.AsyncClient,
    async_db_session: AsyncSession,
    project: Project,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with Image.open(io.BytesIO(PNG)) as image:
        pixels = image.width * image.height
    monkeypatch.setattr(project_image_service_module, "DECODE_PIXEL_BUDGET", pixels)

    async with project_image_service.decoded_upload(PNG, "image/png"):
        refused = await _upload(client, project.id)

    assert refused.status_code == 503, refused.text
    assert refused.headers["retry-after"] == "5"
    assert refused.json()["refusal"]["discriminator"] == "image_decode_budget_full"
    assert _stored_files(tmp_path) == []
    assert await _count(async_db_session, ProjectImage) == 0
    assert (await _upload(client, project.id)).status_code == 200


@pytest.mark.asyncio
async def test_a_refused_decode_gives_its_budget_back(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with Image.open(io.BytesIO(PNG)) as image:
        pixels = image.width * image.height
    monkeypatch.setattr(project_image_service_module, "DECODE_PIXEL_BUDGET", pixels)

    with pytest.raises(HTTPException) as refused:
        async with project_image_service.decoded_upload(
            _png_with_empty_profile_after_pixels(), "image/png"
        ):
            pass

    assert refused.value.status_code == 422
    async with project_image_service.decoded_upload(PNG, "image/png"):
        pass
