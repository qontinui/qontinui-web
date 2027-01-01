"""``app.services.image_decode_guard`` — an upload is measured before it is decoded.

Plan ``2026-12-26-cap-image-pixels-before-pillow-decodes-uploads``. Unless a
test says otherwise its image is a header-only PNG: a few hundred bytes that
declare the size. The numbers are written out rather than imported, so moving
the limit turns a test red. DB-free.
"""

from __future__ import annotations

import ast
import contextlib
import io
import pickle
import struct
import time
import warnings
import zlib
from pathlib import Path

import pytest
from PIL import Image, ImageFile

import app
from app.services.image_decode_guard import open_upload
from app.services.image_sniff import ImageRefused
from tests.test_image_sniff import gif_with_frames, png_header_only

FIXTURES = Path(__file__).parent / "fixtures" / "image_decode"


def ico_holding(png: bytes) -> bytes:
    """An ICO whose one entry is ``png``, whatever size that declares."""
    entry = struct.pack("<BBBBHHII", 0, 0, 0, 0, 1, 32, len(png), 6 + 16)
    return struct.pack("<HHH", 0, 1, 1) + entry + png


def record_decodes(monkeypatch: pytest.MonkeyPatch) -> list[tuple[int, int]]:
    """The size of every image whose pixels Pillow is asked to decode."""
    sizes: list[tuple[int, int]] = []

    def load(self: ImageFile.ImageFile) -> None:
        sizes.append(self.size)
        raise AssertionError("the image was decoded")

    monkeypatch.setattr(ImageFile.ImageFile, "load", load)
    return sizes


@pytest.fixture
def decoded(monkeypatch: pytest.MonkeyPatch) -> list[tuple[int, int]]:
    return record_decodes(monkeypatch)


def refused(data: bytes) -> ImageRefused:
    with pytest.raises(ImageRefused) as excinfo:
        open_upload(data)
    return excinfo.value


def tiled_tiff(*tile_sides: int) -> bytes:
    """A 10x10 grey TIFF in one deflate tile, its tile tags once per side."""
    tile = zlib.compress(bytes(16 * 16))
    tags = [(256, 10), (257, 10), (258, 8), (259, 8), (262, 1), (277, 1)]
    tags += [(322, side) for side in tile_sides]
    tags += [(323, side) for side in tile_sides]
    data_offset = 8 + 2 + 12 * (len(tags) + 2) + 4
    tags += [(324, data_offset), (325, len(tile))]
    entries = b"".join(struct.pack("<HHII", tag, 4, 1, value) for tag, value in tags)
    header = struct.pack("<2sHIH", b"II", 42, 8, len(tags))
    return header + entries + bytes(4) + tile


@pytest.mark.parametrize("tile_sides", [(30_000,), (30_000, 16), (16, 30_000)])
def test_a_tiff_with_a_huge_tile_is_refused(tile_sides: tuple[int, ...]) -> None:
    """libtiff decodes a whole tile however small the image is."""
    data = tiled_tiff(*tile_sides)
    with Image.open(io.BytesIO(data)) as image:
        assert image.size == (10, 10)  # the declared size alone would pass
    assert refused(data).code == "image_unreadable"


@pytest.mark.parametrize("compression", ["raw", "tiff_lzw", "jpeg", "lzma"])
def test_a_tiff_is_refused_however_it_is_compressed(compression: str) -> None:
    """Raw ones too: overlapping strips make a small file slow to read."""
    buffer = io.BytesIO()
    Image.new("RGB", (10, 10)).save(buffer, "TIFF", compression=compression)
    assert refused(buffer.getvalue()).code == "image_unreadable"


def test_an_avif_is_refused_because_its_declared_size_is_not_its_coded_one() -> None:
    buffer = io.BytesIO()
    Image.new("RGB", (10, 10)).save(buffer, "AVIF")
    assert refused(buffer.getvalue()).code == "image_unreadable"


@pytest.mark.parametrize("side", [13_300, 14_000])
def test_too_many_pixels_are_refused(side: int) -> None:
    """13300x13300 only makes Pillow warn; 14000x14000 makes it raise."""
    refusal = refused(png_header_only(side, side))
    assert refusal.code == "image_too_many_pixels"
    assert "89478485" in refusal.message


def test_pillows_warning_raised_as_an_error_is_the_same_refusal() -> None:
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        refusal = refused(png_header_only(13_300, 13_300))
    assert refusal.code == "image_too_many_pixels"


def test_the_limit_is_89478485_pixels_inclusive() -> None:
    with open_upload(png_header_only(1, 89_478_485)) as image:
        assert image.size == (1, 89_478_485)
    assert refused(png_header_only(1, 89_478_486)).code == "image_too_many_pixels"


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("two_tone.png", "PNG"),
        ("two_tone.jpg", "JPEG"),
        ("two_tone.webp", "WEBP"),
        ("two_tone_3_frames.gif", "GIF"),
    ],
)
def test_ordinary_uploads_open_from_bytes_and_from_a_file(
    name: str, expected: str
) -> None:
    data = (FIXTURES / name).read_bytes()
    for source in (data, io.BytesIO(data)):
        with open_upload(source) as image:
            assert (image.format, image.size) == (expected, (48, 32))


def jpeg_with_scans(count: int, *, metadata: bytes = b"", tail: bytes = b"") -> bytes:
    """A progressive 48x32 JPEG whose last scan is repeated up to ``count``."""
    buffer = io.BytesIO()
    Image.new("L", (48, 32)).save(buffer, "JPEG", progressive=True)
    data = buffer.getvalue()
    last = data[data.rindex(b"\xff\xda") : -2]
    app1 = b"\xff\xe1" + struct.pack(">H", len(metadata) + 2) + metadata
    scans = last * (count - data.count(b"\xff\xda"))
    return data[:2] + app1 + data[2:-2] + scans + b"\xff\xd9" + tail


TOO_MANY_SCANS = "The JPEG holds more than 50 scans or 2000 segments."


def test_a_jpeg_of_too_many_scans_is_refused(decoded: list[tuple[int, int]]) -> None:
    refusal = refused(jpeg_with_scans(51))
    assert (refusal.code, refusal.message) == ("image_unreadable", TOO_MANY_SCANS)
    assert decoded == []


@pytest.mark.parametrize("where", ["metadata", "tail"])
def test_only_the_pictures_own_scans_count(where: str) -> None:
    """Not those of a thumbnail in its metadata, nor bytes after its end."""
    others = b"\xff\xda\x00\x02" * 16_000
    extra = {where: others if where == "metadata" else others * 2}
    with open_upload(io.BytesIO(jpeg_with_scans(50, **extra))) as image:
        image.load()
        assert image.size == (48, 32)


@pytest.mark.parametrize(
    "between",
    [
        b"\xff\xd0",
        b"\xff\x01",
        b"\xff\xff\xff",
        b"\x00\x12\xff\x00",
        b"\xff\x02",  # libjpeg skips it; read as a segment, it hides 64 KB
        b"\xff\xbf",
    ],
)
def test_bytes_between_scans_do_not_hide_them(between: bytes) -> None:
    data = jpeg_with_scans(11)
    at = data.rindex(b"\xff\xda")
    scan = data[at:-2]
    hidden = data[:at] + (between + scan) * 60 + data[-2:]
    assert refused(hidden).message == TOO_MANY_SCANS


@pytest.mark.parametrize("frame", [0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF])
def test_an_arithmetic_coded_jpeg_is_refused(frame: int) -> None:
    data = jpeg_with_scans(11).replace(b"\xff\xc2", bytes([0xFF, frame]), 1)
    assert refused(data).message == "An arithmetic-coded JPEG is not accepted."


def test_a_jpeg_of_too_many_segments_is_refused() -> None:
    data = jpeg_with_scans(11)
    comment = b"\xff\xfe\x00\x02"
    assert refused(data[:2] + comment * 2_001 + data[2:]).message == TOO_MANY_SCANS
    with open_upload(data[:2] + comment * 1_900 + data[2:]) as image:
        assert image.size == (48, 32)


@pytest.mark.parametrize(
    "filler",
    [b"\xff" * 200_000 + b"\x00", b"\xff\xfe\x00\x02" * 500_000],
    ids=["a run of 0xFF", "empty comments"],
)
def test_looking_for_scans_is_not_slow_itself(filler: bytes) -> None:
    """A run of 0xFF, and empty comments: each took seconds or minutes."""
    data = jpeg_with_scans(11)
    started = time.process_time()
    with contextlib.suppress(ImageRefused):
        open_upload(data[:2] + filler + data[2:]).close()
    with contextlib.suppress(ImageRefused):
        open_upload(data[:-2] + filler + data[-2:]).close()
    assert time.process_time() - started < 2


def test_a_run_length_encoded_bmp_is_refused_and_a_plain_one_is_not() -> None:
    buffer = io.BytesIO()
    Image.new("P", (10, 10)).save(buffer, "BMP")
    plain = buffer.getvalue()
    with open_upload(plain) as image:
        assert image.size == (10, 10)
    rle8 = plain[:30] + struct.pack("<I", 1) + plain[34:]
    refusal = refused(rle8)
    assert refusal.message == "A run-length encoded BMP is not accepted."


def test_frames_do_not_count_because_only_the_first_is_decoded() -> None:
    """108 million pixels over three frames, 36 million in each."""
    data = gif_with_frames((6_000, 6_000), [(0, 0, 6_000, 6_000)] * 3)
    with open_upload(data) as image:
        assert image.size == (6_000, 6_000)
        assert image.n_frames == 3  # type: ignore[attr-defined]


def test_a_gif_frame_larger_than_its_screen_is_refused() -> None:
    data = gif_with_frames((10, 10), [(0, 0, 12_000, 12_000)])
    assert refused(data).code == "image_too_many_pixels"


def test_an_ico_is_refused_before_its_picture_is_decoded(
    decoded: list[tuple[int, int]],
) -> None:
    """Pillow's ICO reader decodes inside ``Image.open``, before any check of
    the size could run, so the format is not opened at all."""
    data = ico_holding(png_header_only(11_000, 11_000))
    with contextlib.suppress(AssertionError):
        Image.open(io.BytesIO(data))
    assert decoded == [(11_000, 11_000)]  # the premise
    decoded.clear()
    refused(data)
    assert decoded == []


@pytest.mark.parametrize("data", [b"", b"garbage", b"\x89PNG\r\n\x1a\n" + b"filler"])
def test_bytes_that_are_no_image_are_unreadable(data: bytes) -> None:
    assert refused(data).code == "image_unreadable"


@pytest.mark.parametrize("fault", [MemoryError, RecursionError])
def test_a_fault_of_this_server_is_not_a_refusal(
    monkeypatch: pytest.MonkeyPatch, fault: type[Exception]
) -> None:
    def fail(*args: object, **kwargs: object) -> None:
        raise fault

    monkeypatch.setattr(Image, "open", fail)
    with pytest.raises(fault):
        open_upload(png_header_only(1, 1))


def test_a_refused_image_is_closed() -> None:
    source = io.BytesIO(png_header_only(13_300, 13_300))
    with pytest.raises(ImageRefused):
        open_upload(source)
    assert source.closed


def test_a_refusal_crosses_a_process_boundary() -> None:
    copy = pickle.loads(pickle.dumps(ImageRefused("image_unreadable", "No header.")))
    assert isinstance(copy, ImageRefused)
    assert (copy.code, copy.message, str(copy)) == (
        "image_unreadable",
        "No header.",
        "No header.",
    )


def opens_with_pillow(source: str) -> bool:
    """Whether a module uses ``PIL.Image.open``, under whatever name it
    imported it."""
    tree = ast.parse(source)
    modules, functions = set(), set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module == "PIL":
            modules |= {a.asname or a.name for a in node.names if a.name == "Image"}
        elif isinstance(node, ast.ImportFrom) and node.module == "PIL.Image":
            functions |= {a.asname or a.name for a in node.names if a.name == "open"}
        elif isinstance(node, ast.Import):
            modules |= {a.asname or a.name for a in node.names if a.name == "PIL.Image"}
    return any(
        (
            isinstance(node, ast.Attribute)
            and node.attr == "open"
            and ast.unparse(node.value) in modules
        )
        or (isinstance(node, ast.Name) and node.id in functions)
        for node in ast.walk(tree)
    )


@pytest.mark.parametrize(
    "source",
    [
        "from PIL import Image\nImage.open(f)",
        "from PIL import Image as I\nrun(I.open, f)",
        "import PIL.Image\nPIL.Image.open(f)",
        "from PIL.Image import open as o\no(f)",
    ],
)
def test_the_roster_sees_every_spelling(source: str) -> None:
    assert opens_with_pillow(source)


def test_only_the_guard_and_the_sniffer_open_images() -> None:
    """A decode added anywhere else has no pixel limit: use ``open_upload``."""
    root = Path(app.__path__[0])
    assert {
        path.relative_to(root).as_posix()
        for path in root.rglob("*.py")
        if opens_with_pillow(path.read_text(encoding="utf-8"))
    } == {"services/image_decode_guard.py", "services/image_sniff.py"}
