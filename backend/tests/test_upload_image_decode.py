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
from fastapi import HTTPException, UploadFile
from PIL import Image, ImageCms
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
from app.utils.png_save import png_thumbnail, save_png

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
    image = project_images.decode_image(read(name), "image/png")
    assert (*image.size, image.format, image.mode) == (*SIZE, fmt, mode)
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
    image = project_images.decode_image(read(name), "image/png")
    data, width, height = project_images.generate_thumbnail(image)
    with Image.open(io.BytesIO(data)) as thumbnail:
        assert (thumbnail.format, thumbnail.mode) == ("WEBP", "RGB")
        assert thumbnail.size == (width, height) == SIZE
        assert_two_tone(thumbnail)


@pytest.mark.parametrize("mode", ["RGB", "RGBA", "LA", "P", "L"])
def test_a_large_project_image_is_shrunk_onto_white(
    mode: str, project_images: ProjectImageService, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The left half is black, the right half transparent where the mode can."""
    image = Image.new("RGBA", (1200, 600), (0, 0, 0, 0))
    image.paste((0, 0, 0, 255), (0, 0, 600, 600))
    if mode in ("RGB", "L"):
        image.paste((255, 255, 255, 255), (600, 0, 1200, 600))
    upload = io.BytesIO()
    image.convert(mode).save(upload, format="PNG")
    decoded = project_images.decode_image(upload.getvalue(), "image/png")
    assert decoded.mode == mode

    def no_full_size_copy(self: Image.Image) -> Image.Image:
        raise AssertionError(f"{self.size} was copied before it was shrunk")

    monkeypatch.setattr(Image.Image, "copy", no_full_size_copy)
    data, width, height = project_images.generate_thumbnail(decoded)
    monkeypatch.undo()
    with Image.open(io.BytesIO(data)) as thumbnail:
        assert thumbnail.size == (width, height) == (256, 128)
        rgb = thumbnail.convert("RGB")
        assert close_to(rgb.getpixel((64, 64)), (0, 0, 0))
        assert close_to(rgb.getpixel((192, 64)), (255, 255, 255))
    assert (decoded.mode, decoded.size) == (mode, (1200, 600))


def test_a_jpeg_with_very_many_scans_is_refused(
    project_images: ProjectImageService,
) -> None:
    """Every scan decodes the whole picture again."""
    progressive = io.BytesIO()
    Image.new("L", SIZE).save(progressive, format="JPEG", progressive=True)
    jpeg = progressive.getvalue()
    assert project_images.decode_image(jpeg, "image/jpeg").size == SIZE
    last_scan = jpeg[jpeg.rindex(b"\xff\xda") : -2]
    crafted = jpeg[:-2] + last_scan * 100 + jpeg[-2:]
    with pytest.raises(HTTPException) as refused:
        project_images.decode_image(crafted, "image/jpeg")
    assert refused.value.status_code == 422


@pytest.mark.asyncio
async def test_an_upload_without_a_thumbnail_is_still_decoded(
    project_images: ProjectImageService, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        project_images, "generate_thumbnail", Mock(side_effect=OSError("no encoder"))
    )
    upload = await project_images.decode_upload(read("two_tone.png"), "image/png")
    assert upload == (*SIZE, None)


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
        file=UploadFile(io.BytesIO(content), filename="shot.tiff"),
    )
    assert screenshot.thumbnail_url is not None
    return screenshot.thumbnail_url


@pytest.mark.asyncio
async def test_a_32_bit_execution_screenshot_gets_a_thumbnail(
    stored: dict[str, bytes],
) -> None:
    url = await execution_thumbnail(wide_pixels(), 5, 1)
    assert_clipped_to_16_bits(stored[url])


@pytest.mark.asyncio
async def test_a_32_bit_capture_screenshot_gets_a_thumbnail(
    stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = await capture_thumbnail(wide_pixels(), monkeypatch)
    assert_clipped_to_16_bits(stored[url])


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
    image = Image.new("RGB", (1, 1), LEFT)
    image.info["icc_profile"] = srgb_profile()
    assert saved(image).info["icc_profile"] == srgb_profile()


def large_palette_alpha() -> bytes:
    """A two-tone ``PA`` TIFF, large enough that a thumbnail resizes it."""
    image = Image.new("P", (400, 400), 0)
    image.putpalette((*LEFT, *RIGHT))
    image.paste(1, (200, 0, 400, 400))
    tiff = io.BytesIO()
    image.convert("PA").save(tiff, format="TIFF")
    with Image.open(io.BytesIO(tiff.getvalue())) as upload:
        assert upload.mode == "PA"
    return tiff.getvalue()


def assert_two_tone_thumbnail(png: bytes) -> None:
    with Image.open(io.BytesIO(png)) as thumbnail:
        assert (thumbnail.format, thumbnail.mode) == ("PNG", "RGBA")
        assert thumbnail.size == (200, 200)
        assert_two_tone(thumbnail)


@pytest.mark.asyncio
async def test_a_large_palette_execution_screenshot_keeps_its_colours(
    stored: dict[str, bytes],
) -> None:
    url = await execution_thumbnail(large_palette_alpha(), 400, 400)
    assert_two_tone_thumbnail(stored[url])


@pytest.mark.asyncio
async def test_a_large_palette_capture_screenshot_keeps_its_colours(
    stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = await capture_thumbnail(large_palette_alpha(), monkeypatch)
    assert_two_tone_thumbnail(stored[url])


@pytest.mark.parametrize("mode", Image.MODES)
def test_every_pillow_mode_gets_a_thumbnail(mode: str) -> None:
    image = Image.new(mode, (1000, 500))
    assert saved(png_thumbnail(image, (200, 200))).size == (200, 100)
    assert (image.mode, image.size) == (mode, (1000, 500))


def deep_screenshot(mode: str) -> bytes:
    """A two-tone TIFF of more than 8 bits, the size of a real screenshot."""
    image = Image.new("I", (1920, 1080), 300)
    image.paste(40000, (960, 0, 1920, 1080))  # pasting into I;16 corrupts it
    tiff = io.BytesIO()
    image.convert(mode).save(tiff, format="TIFF")
    with Image.open(io.BytesIO(tiff.getvalue())) as upload:
        assert upload.mode == mode
    return tiff.getvalue()


def assert_deep_thumbnail(png: bytes) -> None:
    with Image.open(io.BytesIO(png)) as thumbnail:
        assert (thumbnail.format, thumbnail.mode) == ("PNG", "I;16")
        assert thumbnail.width == 200
        assert [thumbnail.getpixel((x, 50)) for x in (20, 180)] == [300, 40000]


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["I;16", "I", "F"])
async def test_a_full_size_deep_execution_screenshot_gets_a_thumbnail(
    mode: str, stored: dict[str, bytes]
) -> None:
    url = await execution_thumbnail(deep_screenshot(mode), 1920, 1080)
    assert_deep_thumbnail(stored[url])


@pytest.mark.asyncio
@pytest.mark.parametrize("mode", ["I;16", "I", "F"])
async def test_a_full_size_deep_capture_screenshot_gets_a_thumbnail(
    mode: str, stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
) -> None:
    url = await capture_thumbnail(deep_screenshot(mode), monkeypatch)
    assert_deep_thumbnail(stored[url])
