"""Uploaded images decode and re-encode the same across Pillow releases.

The fixtures are committed bytes (written by Pillow 12.2.0), not images made
here, so an upgrade is measured on its decoder rather than on what its own
encoder happens to produce. Every expected value holds on Pillow 12.2.0 and on
13.0.0.

The second half sends every path that decodes an upload an image declaring more
pixels than the limit, and pins what the caller is told and what is stored.
DB-free.
"""

from __future__ import annotations

import base64
import io
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException, UploadFile
from fastapi.testclient import TestClient
from PIL import Image, ImageCms
from qontinui_schemas.api.execution import ScreenshotType
from starlette.datastructures import Headers

from app.api.deps import (
    current_active_user,
    get_async_db,
    get_current_active_user_async,
)
from app.api.v1.api import api_router
from app.api.v1.endpoints import execution, images
from app.api.v1.endpoints.project_images import upload_image as shadowed_upload_image
from app.api.v1.endpoints.rag_builder import extract_dimensions_from_data_url
from app.core.config import settings
from app.repositories.project_image import project_screenshot_repository
from app.services import image_processing_service
from app.services.avatar_service import AvatarService
from app.services.execution_screenshot_service import ExecutionScreenshotService
from app.services.image_processing_service import (
    ImageProcessingService,
    _generate_single_thumbnail,
)
from app.services.image_sniff import ImageRefused, sniff_image
from app.services.object_storage import object_storage
from app.services.permission_service import permission_service
from app.services.project_image_service import ProjectImageService
from app.services.screenshot_capture import ScreenshotCapture
from app.services.screenshot_storage_service import ScreenshotStorageService
from app.services.session_repository import SessionRepository
from app.services.storage_service import StorageService
from app.services.template_matcher_service import TemplateMatcherService
from app.utils import permission_utils
from app.utils.png_save import png_thumbnail, save_png
from app.worker.tasks import process_uploaded_image
from tests.test_image_decode_guard import ico_holding, record_decodes
from tests.test_image_sniff import png_header_only

FIXTURES = Path(__file__).parent / "fixtures" / "image_decode"

SIZE = (48, 32)
#: The colour each fixture holds left of its middle column, and right of it.
LEFT, RIGHT = (200, 40, 90), (20, 120, 220)

#: file name -> (Pillow format, mode it opens in, frames)
IMAGES = {
    "two_tone.png": ("PNG", "RGBA", 1),
    "two_tone.jpg": ("JPEG", "RGB", 1),
    "two_tone.webp": ("WEBP", "RGB", 1),
    "two_tone_3_frames.gif": ("GIF", "P", 3),
}


def read(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def close_to(actual: object, expected: tuple[int, int, int]) -> bool:
    """Within what a lossy encoder moves a flat colour by."""
    assert isinstance(actual, tuple)
    return all(abs(a - e) <= 12 for a, e in zip(actual, expected, strict=True))


def assert_two_tone(image: Image.Image) -> None:
    """The picture is the fixture's: its two colours, on their own sides."""
    rgb = image.convert("RGB")
    width, height = rgb.size
    assert close_to(rgb.getpixel((width // 4, height // 2)), LEFT)
    assert close_to(rgb.getpixel((3 * width // 4, height // 2)), RIGHT)


@pytest.fixture
def project_images() -> ProjectImageService:
    return ProjectImageService()


@pytest.mark.parametrize("name", IMAGES)
def test_project_image_decodes(name: str, project_images: ProjectImageService) -> None:
    fmt, mode, frames = IMAGES[name]
    width, height, image = project_images.get_image_dimensions(read(name))
    assert (width, height, image.format, image.mode) == (*SIZE, fmt, mode)
    for frame in range(frames):
        image.seek(frame)
        image.load()
        assert image.size == SIZE
        assert_two_tone(image)
    with pytest.raises(EOFError):
        image.seek(frames)


@pytest.mark.parametrize("name", IMAGES)
def test_project_image_thumbnail_keeps_the_picture(
    name: str, project_images: ProjectImageService
) -> None:
    _, _, image = project_images.get_image_dimensions(read(name))
    data, width, height = project_images.generate_thumbnail(image)
    with Image.open(io.BytesIO(data)) as thumbnail:
        assert (thumbnail.format, thumbnail.mode) == ("WEBP", "RGB")
        assert thumbnail.size == (width, height) == SIZE
        assert_two_tone(thumbnail)


@pytest.mark.parametrize("name", IMAGES)
def test_project_image_crop_keeps_size_and_mode(
    name: str, project_images: ProjectImageService
) -> None:
    data, width, height, _ = project_images.crop_image(read(name), 8, 4, 32, 20)
    with Image.open(io.BytesIO(data)) as cropped:
        assert (cropped.format, cropped.mode) == ("PNG", IMAGES[name][1])
        assert cropped.size == (width, height) == (32, 20)
        assert_two_tone(cropped)


@pytest.mark.parametrize("name", IMAGES)
@pytest.mark.asyncio
async def test_avatar_upload_re_encodes(
    name: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The name and content type are the client's claim: whatever the bytes
    are, the service decodes them, so every format is uploaded as a PNG."""
    monkeypatch.setattr(settings, "STORAGE_BACKEND", "local")
    monkeypatch.setattr(AvatarService, "UPLOAD_DIR", tmp_path)
    upload = UploadFile(
        io.BytesIO(read(name)),
        filename="me.png",
        headers=Headers({"content-type": "image/png"}),
    )
    url = await AvatarService().save_avatar(upload, uuid4())
    with Image.open(tmp_path / url.rsplit("/", 1)[-1]) as avatar:
        assert (avatar.format, avatar.mode, avatar.size) == ("JPEG", "RGB", (200, 200))
        # The 48x32 picture sits unscaled in the middle of a white square.
        assert close_to(avatar.getpixel((10, 10)), (255, 255, 255))
        assert_two_tone(avatar.crop((76, 84, 124, 116)))


@pytest.mark.parametrize("name", IMAGES)
def test_sniffer_reads_what_pillow_reads(name: str) -> None:
    fmt, _, frames = IMAGES[name]
    sniffed = sniff_image(read(name))
    assert sniffed.format.pillow_name == fmt
    assert (sniffed.width, sniffed.height, sniffed.frames) == (*SIZE, frames)


DEEP_VALUES = [0, 1, 300, 40000, 65535]


def deep_pixels() -> bytes:
    """A 16-bit greyscale PNG, the widest pixels an accepted format holds."""
    image = Image.new("I;16", (5, 1))
    for x, value in enumerate(DEEP_VALUES):
        image.putpixel((x, 0), value)
    png = io.BytesIO()
    image.save(png, format="PNG")
    return png.getvalue()


def png_values(png: bytes) -> list[object]:
    with Image.open(io.BytesIO(png)) as image:
        assert image.format == "PNG"
        return [image.getpixel((x, 0)) for x in range(5)]


def wide_image() -> Image.Image:
    """Mode ``I``, with values a 16-bit PNG cannot hold. Pillow 13 refuses to
    write that mode as PNG; 12.x clipped it."""
    image = Image.new("I", (5, 1))
    for x, value in enumerate((-5, 0, 300, 65535, 70000)):
        image.putpixel((x, 0), value)
    return image


CLIPPED = [0, 0, 300, 65535, 65535]


def test_save_png_clips_a_32_bit_image_to_16_bits() -> None:
    output = io.BytesIO()
    save_png(wide_image(), output)
    assert png_values(output.getvalue()) == CLIPPED


@pytest.fixture
def stored(monkeypatch: pytest.MonkeyPatch) -> dict[str, bytes]:
    """What the screenshot services upload, by key."""
    objects: dict[str, bytes] = {}

    def upload_file(
        file_obj: io.BytesIO,
        key: str,
        content_type: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        objects[key] = file_obj.read()
        return key

    monkeypatch.setattr(object_storage.backend, "upload_file", upload_file)
    return objects


def test_a_16_bit_upload_is_cropped_to_a_16_bit_png(
    project_images: ProjectImageService,
) -> None:
    data, *_ = project_images.crop_image(deep_pixels(), 0, 0, 5, 1)
    assert png_values(data) == DEEP_VALUES


async def execution_thumbnail(content: bytes, width: int, height: int) -> str:
    """Upload an execution screenshot; the key its thumbnail is stored under."""
    repository = AsyncMock()
    repository.create.side_effect = lambda db, screenshot: screenshot
    screenshot = await ExecutionScreenshotService(
        repository, AsyncMock()
    ).upload_screenshot(
        db=AsyncMock(),
        run_id=uuid4(),
        screenshot_id=uuid4(),
        sequence_number=1,
        screenshot_type=ScreenshotType.MANUAL,
        captured_at=datetime.now(UTC),
        width=width,
        height=height,
        content=content,
    )
    assert screenshot.thumbnail_url is not None
    return screenshot.thumbnail_url


async def capture_thumbnail(content: bytes, monkeypatch: pytest.MonkeyPatch) -> str:
    """Upload a capture screenshot; the key its thumbnail is stored under."""
    session = SimpleNamespace(id=uuid4(), project_id=uuid4())
    monkeypatch.setattr(SessionRepository, "get_by_id", AsyncMock(return_value=session))
    monkeypatch.setattr(StorageService, "track_upload", AsyncMock())
    db = AsyncMock()
    db.add = Mock()
    screenshot = await ScreenshotStorageService.upload_screenshot(
        db=db,
        session_id=session.id,
        user_id=uuid4(),
        sequence_number=1,
        file=UploadFile(io.BytesIO(content), filename="shot.png"),
    )
    assert screenshot.thumbnail_url is not None
    return screenshot.thumbnail_url


@pytest.mark.asyncio
async def test_a_16_bit_execution_screenshot_gets_a_thumbnail(
    stored: dict[str, bytes],
) -> None:
    url = await execution_thumbnail(deep_pixels(), 5, 1)
    assert png_values(stored[url]) == DEEP_VALUES


@pytest.mark.asyncio
async def test_a_16_bit_capture_screenshot_gets_a_thumbnail(
    stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = await capture_thumbnail(deep_pixels(), monkeypatch)
    assert png_values(stored[url]) == DEEP_VALUES


@pytest.mark.asyncio
async def test_a_32_bit_screenshot_is_sent_to_the_runner(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent: list[bytes] = []

    async def post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        sent.append(kwargs["files"]["image"][1].read())
        return httpx.Response(200, json={})

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    detected = await TemplateMatcherService.detect_with_api(wide_image(), {})
    assert detected == ([], True)
    [png] = sent
    assert png_values(png) == CLIPPED


def one_pixel(mode: str, value: Any) -> Image.Image:
    if mode == "PA":
        image = Image.new("P", (1, 1), 0)
        image.putpalette(LEFT)
        image = image.convert("PA")
        image.putpixel((0, 0), value)
        return image
    return Image.new(mode, (1, 1), value)


def saved(image: Image.Image) -> Image.Image:
    png = io.BytesIO()
    save_png(image, png)
    reopened = Image.open(png)
    assert reopened.format == "PNG"
    reopened.load()
    return reopened


#: Every mode Pillow cannot write as PNG itself, besides ``I`` (above):
#: mode -> (pixel in, mode of the PNG, pixel out, difference allowed)
CONVERTED: dict[str, tuple[Any, str, Any, int]] = {
    "CMYK": ((55, 215, 165, 0), "RGB", (200, 40, 90), 1),
    "YCbCr": ((94, 125, 203), "RGB", (199, 41, 88), 1),
    "HSV": ((242, 204, 200), "RGB", (200, 40, 89), 1),
    "LAB": ((128, 150, 100), "RGB", (138, 107, 168), 1),
    "RGBX": ((200, 40, 90, 0), "RGB", (200, 40, 90), 1),
    "PA": ((0, 128), "RGBA", (200, 40, 90, 128), 0),
    "RGBa": ((100, 20, 45, 128), "RGBA", (199, 39, 89, 128), 1),
    "La": ((100, 128), "LA", (199, 128), 1),
    "F": (300.7, "I;16", 300, 0),
    "I;16L": (300, "I;16", 300, 0),
    # Pillow 12.2.0 clips this mode at 255, so a larger value differs by release.
    "I;16N": (200, "I;16", 200, 0),
}


@pytest.mark.parametrize("mode", CONVERTED)
def test_a_mode_png_cannot_store_is_converted(mode: str) -> None:
    value, png_mode, expected, tolerance = CONVERTED[mode]
    image = one_pixel(mode, value)
    png = saved(image)
    assert png.mode == png_mode
    actual = png.getpixel((0, 0))
    if isinstance(expected, tuple):
        assert isinstance(actual, tuple)
        assert all(
            abs(a - e) <= tolerance for a, e in zip(actual, expected, strict=True)
        ), actual
    else:
        assert actual == expected
    assert image.mode == mode


@pytest.mark.parametrize("mode", Image.MODES)
def test_every_pillow_mode_saves_as_png(mode: str) -> None:
    """Goes red when a Pillow upgrade adds a mode PNG cannot store."""
    assert saved(Image.new(mode, (1, 1))).size == (1, 1)


def srgb_profile() -> bytes:
    return ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()


def test_a_cmyk_upload_is_cropped_to_rgb_without_its_cmyk_profile(
    project_images: ProjectImageService,
) -> None:
    """``convert`` copies the profile, which would describe the wrong colours."""
    jpeg = io.BytesIO()
    Image.new("CMYK", SIZE, (55, 215, 165, 0)).save(
        jpeg, format="JPEG", quality=95, icc_profile=srgb_profile()
    )
    with Image.open(io.BytesIO(jpeg.getvalue())) as upload:
        assert upload.mode == "CMYK"
        assert upload.info["icc_profile"]
    data, *_, cropped = project_images.crop_image(jpeg.getvalue(), 8, 4, 32, 20)
    with Image.open(io.BytesIO(data)) as png:
        assert (png.format, png.mode, png.size) == ("PNG", "RGB", (32, 20))
        assert close_to(png.getpixel((16, 10)), LEFT)
        assert "icc_profile" not in png.info
    # The caller's own image is not touched.
    assert cropped.mode == "CMYK"
    assert cropped.info["icc_profile"]


def test_an_rgb_image_keeps_its_profile() -> None:
    profile = srgb_profile()  # its header says when it was made, to the second
    image = Image.new("RGB", (1, 1), LEFT)
    image.info["icc_profile"] = profile
    assert saved(image).info["icc_profile"] == profile


def test_a_large_palette_image_with_alpha_keeps_its_colours() -> None:
    """Resizing a ``PA`` image drops its palette. No accepted upload format opens
    in that mode, so the thumbnail is made directly."""
    image = Image.new("P", (400, 400), 0)
    image.putpalette((*LEFT, *RIGHT))
    image.paste(1, (200, 0, 400, 400))
    thumbnail = saved(png_thumbnail(image.convert("PA"), (200, 200)))
    assert (thumbnail.mode, thumbnail.size) == ("RGBA", (200, 200))
    assert_two_tone(thumbnail)


@pytest.mark.parametrize("mode", Image.MODES)
def test_every_pillow_mode_gets_a_thumbnail(mode: str) -> None:
    image = Image.new(mode, (1000, 500))
    assert saved(png_thumbnail(image, (200, 200))).size == (200, 100)
    assert (image.mode, image.size) == (mode, (1000, 500))


def deep_image(mode: str) -> Image.Image:
    """Two tones of more than 8 bits, the size of a real screenshot."""
    image = Image.new("I", (1920, 1080), 300)
    image.paste(40000, (960, 0, 1920, 1080))  # pasting into I;16 corrupts it
    return image.convert(mode)


def deep_screenshot() -> bytes:
    """``deep_image`` as a PNG, the accepted format that holds such pixels."""
    png = io.BytesIO()
    deep_image("I;16").save(png, format="PNG")
    with Image.open(io.BytesIO(png.getvalue())) as upload:
        assert upload.mode == "I;16"
    return png.getvalue()


def assert_deep_thumbnail(thumbnail: Image.Image) -> None:
    assert (thumbnail.format, thumbnail.mode) == ("PNG", "I;16")
    assert thumbnail.width == 200
    assert [thumbnail.getpixel((x, 50)) for x in (20, 180)] == [300, 40000]


@pytest.mark.parametrize("mode", ["I;16", "I", "F"])
def test_a_full_size_deep_image_gets_a_thumbnail(mode: str) -> None:
    assert_deep_thumbnail(saved(png_thumbnail(deep_image(mode), (200, 200))))


@pytest.mark.asyncio
async def test_a_full_size_deep_execution_screenshot_gets_a_thumbnail(
    stored: dict[str, bytes],
) -> None:
    url = await execution_thumbnail(deep_screenshot(), 1920, 1080)
    with Image.open(io.BytesIO(stored[url])) as thumbnail:
        assert_deep_thumbnail(thumbnail)


@pytest.mark.asyncio
async def test_a_full_size_deep_capture_screenshot_gets_a_thumbnail(
    stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = await capture_thumbnail(deep_screenshot(), monkeypatch)
    with Image.open(io.BytesIO(stored[url])) as thumbnail:
        assert_deep_thumbnail(thumbnail)


# ── an image over the pixel limit ───────────────────────────────────────

#: 176,890,000 pixels in a few hundred bytes, and what a refusal says of it.
OVER = png_header_only(13_300, 13_300)
REFUSAL = "The image is 13300×13300 (176890000 pixels); at most 89478485 are accepted."


@pytest.fixture(scope="module")
def routes() -> FastAPI:
    """The v1 routes in the order the app mounts them, without its middleware."""
    app = FastAPI()
    app.include_router(api_router)
    return app


@pytest.fixture
def user() -> SimpleNamespace:
    now = datetime.now(UTC)
    return SimpleNamespace(
        id=uuid4(),
        email="me@example.com",
        username="me",
        avatar_url=None,
        created_at=now,
        updated_at=now,
    )


@pytest.fixture
def db() -> AsyncMock:
    session = AsyncMock()
    session.add = Mock()
    session.add_all = Mock()

    async def refresh(row: Any) -> None:
        """Fill in what the database would have."""
        now = datetime.now(UTC)
        for name, value in (("id", uuid4()), ("created_at", now), ("updated_at", now)):
            if getattr(row, name, value) is None:
                setattr(row, name, value)

    session.refresh.side_effect = refresh
    return session


@pytest.fixture
def decoded(monkeypatch: pytest.MonkeyPatch) -> list[tuple[int, int]]:
    return record_decodes(monkeypatch)


@pytest.fixture
def client(
    routes: FastAPI,
    user: SimpleNamespace,
    db: AsyncMock,
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[TestClient]:
    """The routes as ``user``, who may edit every project and session."""
    found = AsyncMock(return_value=SimpleNamespace(id=uuid4(), project_id=uuid4()))
    monkeypatch.setattr(images, "get_project", found)
    monkeypatch.setattr(permission_utils, "get_project", found)
    monkeypatch.setattr(SessionRepository, "get_by_id", found)
    monkeypatch.setattr(
        permission_service, "can_user_access_project", AsyncMock(return_value=True)
    )
    monkeypatch.setattr(StorageService, "track_upload", AsyncMock())
    monkeypatch.setattr(StorageService, "delete_file_record", AsyncMock())
    monkeypatch.setattr(images, "enqueue_task", AsyncMock(return_value="job"))
    routes.dependency_overrides = {
        get_async_db: lambda: db,
        get_current_active_user_async: lambda: user,
        current_active_user: lambda: user,
    }
    yield TestClient(routes)
    routes.dependency_overrides = {}


def png_file(data: bytes = OVER) -> dict[str, tuple[str, bytes, str]]:
    return {"file": ("shot.png", data, "image/png")}


def assert_422(response: httpx.Response, field: str) -> None:
    assert response.status_code == 422, response.text
    detail = response.json()["detail"]
    assert (detail["message"], detail["field"]) == (REFUSAL, field)


def test_over_limit_project_image_is_refused(
    client: TestClient, stored: dict[str, bytes]
) -> None:
    response = client.post(f"/projects/{uuid4()}/images/upload", files=png_file())
    assert_422(response, "file")
    assert stored == {}


@pytest.mark.usefixtures("client")
@pytest.mark.asyncio
async def test_over_limit_project_image_is_refused_by_the_shadowed_handler(
    db: AsyncMock, user: Any, stored: dict[str, bytes]
) -> None:
    """``images.router`` is mounted first and answers this path, so the handler
    is called as a function."""
    with pytest.raises(HTTPException) as excinfo:
        await shadowed_upload_image(
            db=db,
            project_id=str(uuid4()),
            file=UploadFile(
                io.BytesIO(OVER),
                filename="shot.png",
                headers=Headers({"content-type": "image/png"}),
            ),
            current_user=user,
        )
    assert excinfo.value.status_code == 422
    detail: Any = excinfo.value.detail
    assert (detail["message"], detail["field"]) == (REFUSAL, "file")
    assert stored == {}


def test_extracting_from_an_over_limit_screenshot_is_refused(
    client: TestClient, stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
) -> None:
    screenshot = SimpleNamespace(s3_key="old.png", width=13_300, height=13_300)
    monkeypatch.setattr(
        project_screenshot_repository,
        "get_by_project",
        AsyncMock(return_value=screenshot),
    )
    stored["old.png"] = OVER
    monkeypatch.setattr(object_storage.backend, "download_file", stored.__getitem__)
    response = client.post(
        f"/projects/{uuid4()}/images/extract",
        json={
            "screenshot_id": str(uuid4()),
            "region": {"x": 0, "y": 0, "width": 5, "height": 5},
            "name": "button",
        },
    )
    assert_422(response, "screenshot")
    assert list(stored) == ["old.png"]


def test_over_limit_project_screenshot_is_refused(
    client: TestClient, stored: dict[str, bytes]
) -> None:
    response = client.post(
        f"/projects/{uuid4()}/screenshots/upload",
        params={"name": "home"},
        files=png_file(),
    )
    assert_422(response, "file")
    assert stored == {}


def test_over_limit_capture_screenshot_is_refused(
    client: TestClient, stored: dict[str, bytes]
) -> None:
    response = client.post(
        f"/capture/capture-sessions/{uuid4()}/screenshots",
        data={"sequence_number": "1"},
        files=png_file(),
    )
    assert response.status_code == 400
    assert response.json()["detail"] == f"Invalid image file: {REFUSAL}"
    assert stored == {}


OLD_AVATAR = "/uploads/avatars/old.png"


@pytest.fixture
def avatars(
    user: SimpleNamespace, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Path:
    """The avatar directory, holding the avatar ``user`` already has."""
    monkeypatch.setattr(settings, "STORAGE_BACKEND", "local")
    monkeypatch.setattr(AvatarService, "UPLOAD_DIR", tmp_path)
    (tmp_path / "old.png").write_bytes(b"old")
    user.avatar_url = OLD_AVATAR
    return tmp_path


def test_a_refused_avatar_leaves_the_old_one(
    client: TestClient, user: SimpleNamespace, avatars: Path
) -> None:
    response = client.post("/users/me/avatar", files=png_file())
    assert (response.status_code, response.json()["detail"]) == (400, REFUSAL)
    assert user.avatar_url == OLD_AVATAR
    assert [path.name for path in avatars.iterdir()] == ["old.png"]


def test_a_new_avatar_is_saved_before_the_old_one_is_deleted(
    client: TestClient, user: SimpleNamespace, db: AsyncMock, avatars: Path
) -> None:
    at_commit: list[tuple[str, bool]] = []
    db.commit.side_effect = lambda: at_commit.append(
        (user.avatar_url, (avatars / "old.png").exists())
    )
    response = client.post("/users/me/avatar", files=png_file(read("two_tone.png")))
    assert response.status_code == 200
    url = response.json()["avatar_url"]
    assert url == user.avatar_url != OLD_AVATAR
    assert at_commit == [(url, True)]
    assert [path.name for path in avatars.iterdir()] == [url.rsplit("/", 1)[-1]]


def test_over_limit_execution_screenshot_is_stored_without_a_thumbnail(
    client: TestClient,
    routes: FastAPI,
    stored: dict[str, bytes],
    decoded: list[tuple[int, int]],
) -> None:
    repository = AsyncMock()
    repository.create.side_effect = lambda db, screenshot: screenshot
    routes.dependency_overrides |= {
        execution.get_execution_run_repository: lambda: AsyncMock(),
        execution.get_screenshot_service: lambda: ExecutionScreenshotService(
            repository, AsyncMock()
        ),
    }
    run, shot = uuid4(), uuid4()
    response = client.post(
        f"/execution/runs/{run}/screenshots",
        params={
            "screenshot_id": str(shot),
            "sequence_number": 1,
            "screenshot_type": "manual",
            "captured_at": "2026-12-26T00:00:00Z",
            "width": 13_300,
            "height": 13_300,
        },
        files=png_file(),
    )
    assert response.status_code == 201, response.text
    assert not response.json()["thumbnail_url"]
    assert stored == {f"execution/{run}/screenshots/{shot}.png": OVER}
    assert decoded == []


def test_over_limit_template_candidate_is_stored_without_a_thumbnail(
    client: TestClient,
    db: AsyncMock,
    stored: dict[str, bytes],
    decoded: list[tuple[int, int]],
) -> None:
    candidate = str(uuid4())
    box = {"x": 0, "y": 0, "width": 5, "height": 5}
    response = client.post(
        "/template-capture/candidates",
        json=[
            {
                "id": candidate,
                "session_id": "s",
                "click_x": 1,
                "click_y": 1,
                "click_button": "left",
                "timestamp": 1.0,
                "frame_number": 1,
                "primary_boundary": box
                | {"confidence": 0.9, "strategy_used": "contour_based"},
                "confidence_score": 0.9,
                "pixel_data_base64": base64.b64encode(OVER).decode(),
            }
        ],
    )
    assert response.status_code == 201, response.text
    assert response.json() == {"success": True, "created_count": 1}
    key = f"template-capture/sessions/s/candidates/{candidate}/image.png"
    assert stored == {key: OVER}
    [row] = db.add.call_args.args
    assert (row.pixel_data_path, row.thumbnail_url) == (key, None)
    assert decoded == []


@pytest.mark.asyncio
async def test_over_limit_image_fails_the_thumbnail_job_before_any_process_starts(
    stored: dict[str, bytes],
    decoded: list[tuple[int, int]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pool = Mock(side_effect=AssertionError("a process pool was created"))
    monkeypatch.setattr(image_processing_service, "ProcessPoolExecutor", pool)
    monkeypatch.setattr(object_storage.backend, "download_file", lambda key: OVER)
    result = await process_uploaded_image({}, "k.png", str(uuid4()), "p", "i")
    assert result == {
        "status": "failed",
        "error": f"Failed to generate thumbnails: {REFUSAL}",
        "s3_key": "k.png",
    }
    pool.assert_not_called()
    assert decoded == []
    assert stored == {}


@pytest.mark.parametrize(
    "process",
    [
        ImageProcessingService.generate_thumbnails,
        ImageProcessingService.optimize_image,
        lambda data: _generate_single_thumbnail(data, "thumb", 256, 256),
    ],
    ids=["sequential", "optimize", "one-size"],
)
def test_over_limit_image_is_refused_by_every_processing_function(
    process: Any,
    decoded: list[tuple[int, int]],
) -> None:
    with pytest.raises(ImageRefused) as excinfo:
        process(OVER)
    assert excinfo.value.message == REFUSAL
    assert decoded == []


@pytest.fixture
def served(
    stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
) -> dict[str, bytes]:
    """``stored``, answering an upload with the object's URL as the backends
    do, and a download only for the exact key that was uploaded."""
    backend: Any = object_storage.backend
    upload_file = backend.upload_file

    def upload_and_address(*args: Any, **kwargs: Any) -> str:
        return str(backend.object_url(upload_file(*args, **kwargs)))

    monkeypatch.setattr(backend, "upload_file", upload_and_address)
    monkeypatch.setattr(backend, "download_file", stored.__getitem__)
    return stored


async def capture_screenshot(db: AsyncMock, number: int = 1) -> Any:
    """An in-limit screenshot, stored by the service that stores them."""
    return await ScreenshotStorageService.upload_screenshot(
        db=db,
        session_id=uuid4(),
        user_id=uuid4(),
        sequence_number=number,
        file=UploadFile(io.BytesIO(read("two_tone.png")), filename="shot.png"),
    )


def original_key(stored: dict[str, bytes], number: int = 1) -> str:
    [key] = [key for key in stored if f"/screenshots/{number}_" in key]
    return key


@pytest.fixture
def analysed(monkeypatch: pytest.MonkeyPatch) -> list[tuple[int, int]]:
    """The size of every image sent to the runner, which finds one button."""
    sizes: list[tuple[int, int]] = []

    async def detect(image: Image.Image, config: object) -> tuple[list[dict], bool]:
        sizes.append(image.size)
        button = {"element_type": "button", "x": 1, "y": 2, "width": 3, "height": 4}
        return [button | {"confidence": 0.9}], True

    monkeypatch.setattr(TemplateMatcherService, "detect_with_api", detect)
    return sizes


@pytest.mark.asyncio
async def test_elements_are_detected_in_a_stored_screenshot(
    client: TestClient,
    db: AsyncMock,
    served: dict[str, bytes],
    analysed: list[tuple[int, int]],
) -> None:
    screenshot = await capture_screenshot(db)
    db.execute.return_value = Mock(scalar_one_or_none=lambda: screenshot)
    response = client.post(f"/capture/screenshots/{screenshot.id}/detect-elements")
    assert response.status_code == 200, response.text
    assert response.json()["element_count"] == 1
    assert analysed == [SIZE]
    assert screenshot.analysis_status == "completed"


@pytest.mark.asyncio
async def test_detecting_elements_in_an_over_limit_screenshot_is_refused(
    client: TestClient,
    db: AsyncMock,
    served: dict[str, bytes],
    analysed: list[tuple[int, int]],
) -> None:
    """A screenshot stored before the upload was limited."""
    screenshot = await capture_screenshot(db)
    served[original_key(served)] = OVER
    db.execute.return_value = Mock(scalar_one_or_none=lambda: screenshot)
    response = client.post(f"/capture/screenshots/{screenshot.id}/detect-elements")
    assert_422(response, "screenshot")
    assert analysed == []


@pytest.mark.asyncio
async def test_a_screenshot_url_storage_did_not_mint_is_the_existing_500(
    client: TestClient, db: AsyncMock, served: dict[str, bytes]
) -> None:
    screenshot = await capture_screenshot(db)
    screenshot.image_url = "https://elsewhere.example/shot.png"
    db.execute.return_value = Mock(scalar_one_or_none=lambda: screenshot)
    response = client.post(f"/capture/screenshots/{screenshot.id}/detect-elements")
    assert response.status_code == 500
    assert response.json()["detail"] == "Failed to load screenshot"


@pytest.mark.asyncio
async def test_session_detection_marks_an_over_limit_screenshot_and_goes_on(
    client: TestClient,
    db: AsyncMock,
    served: dict[str, bytes],
    analysed: list[tuple[int, int]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    over, fine = await capture_screenshot(db, 1), await capture_screenshot(db, 2)
    served[original_key(served, 1)] = OVER
    monkeypatch.setattr(
        ScreenshotStorageService,
        "get_session_screenshots",
        AsyncMock(return_value=[over, fine]),
    )
    db.execute.side_effect = [
        Mock(scalar_one_or_none=lambda: over),
        Mock(scalar_one_or_none=lambda: fine),
    ]
    response = client.post(f"/capture/capture-sessions/{uuid4()}/detect-elements")
    assert response.status_code == 200, response.text
    assert response.json()["analyzed_screenshots"] == 1
    assert (over.analysis_status, fine.analysis_status) == ("failed", "completed")
    assert analysed == [SIZE]


@pytest.mark.parametrize(
    "data", [OVER, ico_holding(png_header_only(11_000, 11_000))], ids=["png", "ico"]
)
def test_an_over_limit_data_url_has_no_dimensions(
    data: bytes,
    decoded: list[tuple[int, int]],
) -> None:
    url = "data:image/png;base64," + base64.b64encode(data).decode()
    assert extract_dimensions_from_data_url(url) is None
    assert decoded == []


def test_an_over_limit_runner_screenshot_is_not_cached() -> None:
    capture = ScreenshotCapture("run")
    capture.update_from_runner_data(OVER)
    assert capture.get_current_screenshot() is None
