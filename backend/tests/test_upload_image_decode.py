"""Uploaded images decode and re-encode the same across Pillow releases.

The fixtures are committed bytes (written by Pillow 12.2.0), not images made
here, so an upgrade is measured on its decoder rather than on what its own
encoder happens to produce. Every expected value holds on Pillow 12.2.0 and on
13.0.0. DB-free.
"""

from __future__ import annotations

import io
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import httpx
import pytest
from fastapi import UploadFile
from PIL import Image
from qontinui_schemas.api.execution import ScreenshotType
from starlette.datastructures import Headers

from app.core.config import settings
from app.services.avatar_service import AvatarService
from app.services.execution_screenshot_service import ExecutionScreenshotService
from app.services.image_sniff import ImageRefused, sniff_image
from app.services.object_storage import object_storage
from app.services.project_image_service import ProjectImageService
from app.services.screenshot_storage_service import ScreenshotStorageService
from app.services.session_repository import SessionRepository
from app.services.storage_service import StorageService
from app.services.template_matcher_service import TemplateMatcherService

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
    "two_tone_lzw.tiff": ("TIFF", "RGB", 1),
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
    if fmt == "TIFF":
        with pytest.raises(ImageRefused):
            sniff_image(read(name))
        return
    sniffed = sniff_image(read(name))
    assert sniffed.format.pillow_name == fmt
    assert (sniffed.width, sniffed.height, sniffed.frames) == (*SIZE, frames)


def wide_pixels() -> bytes:
    """A TIFF that opens in mode ``I``, with values a 16-bit PNG cannot hold.
    Pillow 13 refuses to write that mode as PNG; 12.x clipped it."""
    image = Image.new("I", (5, 1))
    for x, value in enumerate((-5, 0, 300, 65535, 70000)):
        image.putpixel((x, 0), value)
    tiff = io.BytesIO()
    image.save(tiff, format="TIFF")
    return tiff.getvalue()


def assert_clipped_to_16_bits(png: bytes) -> None:
    with Image.open(io.BytesIO(png)) as image:
        assert image.format == "PNG"
        assert [image.getpixel((x, 0)) for x in range(5)] == [0, 0, 300, 65535, 65535]


@pytest.fixture
def stored(monkeypatch: pytest.MonkeyPatch) -> dict[str, bytes]:
    """What the screenshot services upload, by key."""
    objects: dict[str, bytes] = {}

    def upload_file(file: io.BytesIO, key: str, content_type: str) -> str:
        objects[key] = file.read()
        return key

    monkeypatch.setattr(object_storage.backend, "upload_file", upload_file)
    return objects


def test_a_32_bit_upload_is_cropped_to_a_16_bit_png(
    project_images: ProjectImageService,
) -> None:
    data, *_ = project_images.crop_image(wide_pixels(), 0, 0, 5, 1)
    assert_clipped_to_16_bits(data)


@pytest.mark.asyncio
async def test_a_32_bit_execution_screenshot_gets_a_thumbnail(
    stored: dict[str, bytes],
) -> None:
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
        width=5,
        height=1,
        content=wide_pixels(),
    )
    assert_clipped_to_16_bits(stored[screenshot.thumbnail_url])


@pytest.mark.asyncio
async def test_a_32_bit_capture_screenshot_gets_a_thumbnail(
    stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
) -> None:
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
        file=UploadFile(io.BytesIO(wide_pixels()), filename="shot.tiff"),
    )
    assert_clipped_to_16_bits(stored[screenshot.thumbnail_url])


@pytest.mark.asyncio
async def test_a_32_bit_screenshot_is_sent_to_the_runner(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sent: list[bytes] = []

    async def post(self: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
        sent.append(kwargs["files"]["image"][1].read())
        return httpx.Response(200, json={})

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    with Image.open(io.BytesIO(wide_pixels())) as image:
        assert await TemplateMatcherService.detect_with_api(image, {}) == ([], True)
    [png] = sent
    assert_clipped_to_16_bits(png)
