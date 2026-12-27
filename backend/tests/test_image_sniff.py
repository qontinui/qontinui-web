"""``app.services.image_sniff`` — an image is identified by its bytes alone.

Plan ``2026-10-13-image-generation-and-visual-judgment`` Phase 13. DB-free.
Every fixture image is made here with Pillow, so each test states exactly the
bytes it hands the sniffer.
"""

from __future__ import annotations

import contextlib
import io
import random
import struct
import warnings
import zlib
from collections.abc import Sequence

import pytest
from PIL import (
    AvifImagePlugin,
    Image,
    ImageFile,
    ImageOps,
    PngImagePlugin,
    TiffImagePlugin,
    UnidentifiedImageError,
    features,
)

from app.models.image_asset import IMAGE_MIME_TYPES
from app.services.image_sniff import (
    ACCEPTED_FORMATS,
    AVIF,
    GIF,
    JPEG,
    MAX_AVIF_ASSOCIATIONS,
    MAX_AVIF_BOXES_PER_CONTAINER,
    MAX_AVIF_BRANDS,
    MAX_AVIF_EXIF_BYTES,
    MAX_AVIF_EXTENTS,
    MAX_AVIF_GROUPED_ENTITIES,
    MAX_AVIF_ITEMS,
    MAX_AVIF_META_BYTES,
    MAX_AVIF_MOVIE_BYTES,
    MAX_AVIF_PROPERTIES,
    MAX_AVIF_REFERENCES,
    MAX_AVIF_SAMPLE_DESCRIPTIONS,
    MAX_AVIF_TRACKS,
    MAX_EXIF_HEADERS,
    MAX_FRAMES,
    MAX_GIF_BLOCKS,
    MAX_GIF_COMMENT_SUB_BLOCKS_PER_FRAME,
    MAX_GIF_EXTENSIONS_PER_FRAME,
    MAX_GIF_STRAY_BYTES_BEFORE_FIRST_FRAME,
    MAX_GIF_SUB_BLOCKS,
    MAX_IMAGE_PIXELS,
    MAX_JPEG_EXIF_SEGMENTS,
    MAX_JPEG_FRAME_HEADERS,
    MAX_JPEG_PHOTOSHOP_BYTES,
    MAX_JPEG_QUANTIZATION_SEGMENTS,
    MAX_JPEG_SEGMENTS,
    MAX_JPEG_STRAY_BYTES,
    MAX_PICTURES,
    MAX_PNG_CHUNKS_BEFORE_IMAGE_DATA,
    MAX_PNG_COMPRESSED_CHUNKS_BEFORE_IMAGE_DATA,
    MAX_TIFF_ENTRIES,
    PNG,
    WEBP,
    ImageFormat,
    ImageRefused,
    format_from_signature,
    sniff_image,
)


def encode(fmt: str, size: tuple[int, int] = (7, 5), **params: object) -> bytes:
    """A real image of ``size`` encoded as Pillow format ``fmt``."""
    buf = io.BytesIO()
    Image.new("RGB", size, (200, 40, 90)).save(buf, format=fmt, **params)
    return buf.getvalue()


def png_header_only(width: int, height: int) -> bytes:
    """A PNG whose IHDR declares ``width``×``height`` and whose IDAT holds
    almost nothing — a few hundred bytes that CLAIM a huge canvas."""

    def chunk(kind: bytes, body: bytes) -> bytes:
        crc = zlib.crc32(kind + body) & 0xFFFFFFFF
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(b"\x00"))
        + chunk(b"IEND", b"")
    )


@pytest.mark.parametrize(
    ("pillow_format", "expected", "params"),
    [
        ("PNG", PNG, {}),
        ("JPEG", JPEG, {}),
        ("GIF", GIF, {}),
        ("WEBP", WEBP, {}),
        ("AVIF", AVIF, {}),
    ],
    ids=["png", "jpeg", "gif", "webp", "avif"],
)
def test_each_accepted_format_is_identified_from_its_bytes(
    pillow_format: str, expected: ImageFormat, params: dict[str, object]
) -> None:
    sniffed = sniff_image(encode(pillow_format, (7, 5), **params))
    assert sniffed.format == expected
    assert sniffed.mime_type == expected.mime_type
    assert sniffed.extension == expected.extension
    assert (sniffed.width, sniffed.height) == (7, 5)


def test_this_pillow_build_reads_avif() -> None:
    """AVIF is an accepted format, so a Pillow without the AVIF codec would
    refuse every AVIF derivative as unreadable. Fail loudly here instead."""
    assert features.check("avif"), "this Pillow build cannot read AVIF"


def test_a_multi_picture_camera_jpeg_is_a_jpeg() -> None:
    """Pillow reports a CIPA MPO file as ``MPO``; its first picture is a JPEG."""
    buf = io.BytesIO()
    first = Image.new("RGB", (6, 4), (10, 20, 30))
    first.save(buf, format="MPO", save_all=True, append_images=[first.copy()])
    data = buf.getvalue()
    with Image.open(io.BytesIO(data)) as probe:
        assert probe.format == "MPO"  # the premise this test exists for
    sniffed = sniff_image(data)
    assert sniffed.format == JPEG
    assert (sniffed.width, sniffed.height) == (6, 4)


@pytest.mark.parametrize(
    "data",
    [
        b"<!doctype html><html><body>not an image</body></html>",
        b'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
        b"%PDF-1.7\n",
        b"BM" + b"\x00" * 64,  # a BMP: a real image format, not an accepted one
        b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic",  # HEIC, not AVIF
    ],
    ids=["html", "svg", "pdf", "bmp", "heic"],
)
def test_anything_else_is_refused_never_coerced(data: bytes) -> None:
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(data)
    assert excinfo.value.code == "image_unsupported_format"
    for mime in IMAGE_MIME_TYPES:
        assert mime in excinfo.value.message


def test_no_bytes_is_refused() -> None:
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(b"")
    assert excinfo.value.code == "image_empty"


@pytest.mark.parametrize(
    "data",
    [
        b"\x89PNG\r\n\x1a\n" + b"garbage, no IHDR",
        b"\xff\xd8\xff" + b"\x00" * 16,
        b"GIF89a",
        b"RIFF\x10\x00\x00\x00WEBPVP8 ",
    ],
    ids=["png", "jpeg", "gif", "webp"],
)
def test_a_signature_with_no_readable_header_is_unreadable(data: bytes) -> None:
    assert format_from_signature(data) is not None  # the signature matched…
    with pytest.raises(ImageRefused) as excinfo:  # …the header did not
        sniff_image(data)
    assert excinfo.value.code == "image_unreadable"


def test_a_truncated_image_keeps_its_header_and_is_accepted() -> None:
    """Nothing is decoded: a header-complete file reads as what it declares.
    (The bound that matters for a decode is the pixel count, below.)"""
    whole = encode("PNG", (9, 9))
    sniffed = sniff_image(whole[: len(whole) - 20])
    assert (sniffed.width, sniffed.height) == (9, 9)


def test_a_huge_canvas_in_a_tiny_file_is_refused() -> None:
    """A few hundred bytes that declare 10 000 × 10 000 pixels — above the
    bound, below Pillow's own hard error — are refused by the bound."""
    data = png_header_only(10_000, 10_000)
    assert len(data) < 1024
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(data)
    assert excinfo.value.code == "image_too_many_pixels"


def test_a_canvas_past_pillows_hard_limit_is_refused_by_name() -> None:
    """Above 2 × MAX_IMAGE_PIXELS Pillow raises DecompressionBombError at
    open; it is reported as the same named refusal, not as unreadable."""
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(png_header_only(30_000, 30_000))
    assert excinfo.value.code == "image_too_many_pixels"


def test_the_pixel_bound_is_inclusive() -> None:
    width = 9_473
    height = MAX_IMAGE_PIXELS // width
    assert width * height <= MAX_IMAGE_PIXELS
    sniffed = sniff_image(png_header_only(width, height))
    assert (sniffed.width, sniffed.height) == (width, height)
    with pytest.raises(ImageRefused):
        sniff_image(png_header_only(width, height + 1))


def test_avif_is_recognised_by_a_compatible_brand() -> None:
    """``mif1`` major brand with ``avif`` among the compatible brands is AVIF;
    the same box listing only ``heic`` is not."""
    avif_box = b"\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00mif1avifmiaf"
    heic_box = b"\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00mif1heicmiaf"
    assert format_from_signature(avif_box) == AVIF
    assert format_from_signature(heic_box) is None
    # A box size larger than the data, or too small to hold the brands, is
    # not trusted.
    assert format_from_signature(b"\x00\x00\x01\x00ftypavif\x00\x00\x00\x00") is None
    assert format_from_signature(b"\x00\x00\x00\x08ftypavif\x00\x00\x00\x00") is None


def test_the_accepted_formats_are_the_mime_types_the_table_allows() -> None:
    """The sniffer is the only writer of ``web.image_assets.mime_type``; the
    model's tuple (and the ``ck_image_assets_mime_type`` CHECK the migration
    test holds equal to it) must list exactly what the sniffer can produce."""
    assert tuple(fmt.mime_type for fmt in ACCEPTED_FORMATS) == IMAGE_MIME_TYPES
    assert len({fmt.extension for fmt in ACCEPTED_FORMATS}) == len(ACCEPTED_FORMATS)


# ── orientation: the stored size is the DISPLAYED size ──────────────────


def with_orientation(fmt: str, size: tuple[int, int], orientation: int) -> bytes:
    """A real ``size`` image encoded as ``fmt`` whose EXIF declares
    ``orientation`` (tag 0x0112)."""
    exif = Image.Exif()
    exif[0x0112] = orientation
    buf = io.BytesIO()
    Image.new("RGB", size, (10, 20, 30)).save(buf, format=fmt, exif=exif.tobytes())
    return buf.getvalue()


@pytest.mark.parametrize("fmt", ["JPEG", "WEBP", "AVIF"])
def test_a_quarter_turn_orientation_exchanges_width_and_height(fmt: str) -> None:
    """The review's case: a 40×20 JPEG tagged orientation 6 is shown 20×40
    by every browser, so 20×40 is what the store records."""
    data = with_orientation(fmt, (40, 20), 6)
    with Image.open(io.BytesIO(data)) as probe:
        shown = ImageOps.exif_transpose(probe).size
    sniffed = sniff_image(data)
    assert (sniffed.width, sniffed.height) == shown == (20, 40)
    assert sniffed.orientation == 6


@pytest.mark.parametrize(
    ("orientation", "size"),
    [
        (1, (40, 20)),
        (2, (40, 20)),
        (3, (40, 20)),
        (4, (40, 20)),
        (5, (20, 40)),
        (6, (20, 40)),
        (7, (20, 40)),
        (8, (20, 40)),
    ],
)
def test_every_orientation_maps_to_its_displayed_size(
    orientation: int, size: tuple[int, int]
) -> None:
    sniffed = sniff_image(with_orientation("JPEG", (40, 20), orientation))
    assert (sniffed.width, sniffed.height) == size
    assert sniffed.orientation == orientation


def test_no_orientation_and_an_impossible_one_are_both_none() -> None:
    plain = sniff_image(encode("JPEG", (40, 20)))
    assert plain.orientation is None and (plain.width, plain.height) == (40, 20)
    bogus = sniff_image(with_orientation("JPEG", (40, 20), 9))
    assert bogus.orientation is None and (bogus.width, bogus.height) == (40, 20)


def _orientation_block(entry_type: int) -> bytes:
    """A TIFF structure of one entry: orientation 6, of ``entry_type``."""
    value = struct.pack(">HH", 6, 0) if entry_type == 3 else struct.pack(">I", 6)
    entry = struct.pack(">HHI", 0x0112, entry_type, 1) + value
    return b"MM\x00*" + struct.pack(">IH", 8, 1) + entry + struct.pack(">I", 0)


def _png_raw_exif_profile() -> bytes:
    block = b"Exif\x00\x00" + _orientation_block(3)
    text = PngImagePlugin.PngInfo()
    text.add_text("Raw profile type exif", f"\nexif\n{len(block):8}\n{block.hex()}\n")
    return encode("PNG", (40, 20), pnginfo=text)


def _png_exif_after_the_pixels() -> bytes:
    block = _orientation_block(3)
    chunk = struct.pack(">I", len(block)) + b"eXIf" + block
    chunk += struct.pack(">I", zlib.crc32(b"eXIf" + block))
    plain = encode("PNG", (40, 20))
    return plain[:-12] + chunk + plain[-12:]  # the last 12 bytes are IEND


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(
            encode("JPEG", (40, 20), xmp=b'<x tiff:Orientation="6"/>'), id="jpeg-xmp"
        ),
        pytest.param(_png_raw_exif_profile(), id="png-raw-profile"),
        pytest.param(_png_exif_after_the_pixels(), id="png-exif-after-pixels"),
        pytest.param(
            encode("JPEG", (40, 20), exif=b"Exif\x00\x00" + _orientation_block(9)),
            id="exif-slong",
        ),
    ],
)
def test_an_orientation_browsers_do_not_apply_is_not_read(data: bytes) -> None:
    """Pillow turns each of these; Edge and Chrome show it 40x20 (measured
    2026-12-26, see ``SniffedImage``), and the stored size is what they show."""
    with Image.open(io.BytesIO(data)) as probe:
        assert ImageOps.exif_transpose(probe).size == (20, 40)  # the tag is there
    sniffed = sniff_image(data)
    assert sniffed.orientation is None
    assert (sniffed.width, sniffed.height) == (40, 20)


def test_reading_the_orientation_decodes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Orientation comes from the metadata the header carried: no format's
    pixel decoder (``ImageFile.load``) runs, for a still image or a PNG whose
    ``getexif()`` would otherwise load the image to find a late eXIf chunk."""

    # Encoding the fixtures loads pixels; only the SNIFF must not.
    fixtures = {
        fmt: with_orientation(fmt, (40, 20), 6)
        for fmt in ("JPEG", "PNG", "WEBP", "AVIF")
    }

    def refuse_decode(self: Image.Image) -> None:
        raise AssertionError("the sniffer decoded pixels")

    monkeypatch.setattr(ImageFile.ImageFile, "load", refuse_decode)
    monkeypatch.setattr(Image.Image, "load", refuse_decode)
    for fmt, data in fixtures.items():
        assert sniff_image(data).orientation == 6, fmt


# ── the pixel bound counts every frame ──────────────────────────────────


def _animated_webp(frames: int, canvas: tuple[int, int]) -> bytes:
    """An animated WebP of ``frames`` 1×1 frames whose VP8X header DECLARES
    ``canvas`` — the review's construction: tiny on disk, huge to decode."""
    images = [
        Image.new("RGB", (1, 1), ((i * 7) % 256, (i * 13) % 256, (i * 29) % 256))
        for i in range(frames)
    ]
    buf = io.BytesIO()
    images[0].save(
        buf,
        format="WEBP",
        save_all=True,
        append_images=images[1:],
        lossless=True,
        duration=10,
    )
    data = bytearray(buf.getvalue())
    at = data.find(b"VP8X") + 8
    w, h = canvas
    data[at + 4 : at + 7] = (w - 1).to_bytes(3, "little")
    data[at + 7 : at + 10] = (h - 1).to_bytes(3, "little")
    return bytes(data)


def test_many_frames_each_under_the_bound_are_refused_in_total() -> None:
    """The round-1 review's construction, within the frame cap: a few dozen
    KB declaring MAX_FRAMES frames of 9,000 × 9,000 — 81 billion pixels to
    decode, every single frame under the bound. (Its own 3,000 frames now
    meet the frame cap first: test_frames_past_the_cap_are_refused_by_name.)"""
    data = _animated_webp(MAX_FRAMES, (9000, 9000))
    assert len(data) < 200_000
    assert 9000 * 9000 <= MAX_IMAGE_PIXELS  # each frame alone would pass
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(data)
    assert excinfo.value.code == "image_too_many_pixels"
    assert f"{MAX_FRAMES} frame" in excinfo.value.message


def test_the_total_bound_is_frames_times_canvas() -> None:
    """Two frames of 6,000² (72 M) pass; two of 7,000² (98 M) do not, though
    one 7,000² frame (49 M) is well under the bound."""
    ok = sniff_image(_animated_webp(2, (6000, 6000)))
    assert (ok.width, ok.height, ok.frames) == (6000, 6000, 2)
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(_animated_webp(2, (7000, 7000)))
    assert excinfo.value.code == "image_too_many_pixels"


def test_an_animation_within_the_bound_is_accepted() -> None:
    frames = [Image.new("RGB", (64, 48), (i * 40, 0, 0)) for i in range(5)]
    for fmt in ("GIF", "WEBP", "PNG"):
        buf = io.BytesIO()
        frames[0].save(
            buf, format=fmt, save_all=True, append_images=frames[1:], duration=50
        )
        sniffed = sniff_image(buf.getvalue())
        assert (sniffed.width, sniffed.height, sniffed.frames) == (64, 48, 5), fmt


# ── a GIF is bounded by its largest frame extent, not its screen ────────


def _lzw_one_pixel() -> bytes:
    """A frame's image data: LZW code size 2, then one sub-block holding the
    codes clear (4), 0, end (5) — one pixel, whatever size the frame claims."""
    codes = 4 | (0 << 3) | (5 << 6)
    return bytes([2, 2, codes & 0xFF, codes >> 8, 0])


#: The bytes before ``gif_with_frames``' first block: the 13-byte header and
#: logical screen descriptor, then its 2-color global color table.
_GIF_HEADER = 13 + 6


def gif_with_frames(
    screen: tuple[int, int], frames: list[tuple[int, int, int, int]]
) -> bytes:
    """A GIF whose logical screen is ``screen`` and whose frames are
    ``(left, top, width, height)`` — each frame's data one pixel, so a frame
    can CLAIM any extent in a few bytes."""
    out = bytearray(b"GIF89a" + struct.pack("<HHBBB", *screen, 0x80, 0, 0))
    out += b"\x00\x00\x00\xff\xff\xff"  # a 2-color global color table
    for left, top, width, height in frames:
        out += b"\x21\xf9\x04\x00\x0a\x00\x00\x00"  # graphic control extension
        out += b"\x2c" + struct.pack("<HHHHB", left, top, width, height, 0)
        out += _lzw_one_pixel()
    return bytes(out + b"\x3b")


def test_a_gif_frame_larger_than_the_screen_counts_at_its_extent() -> None:
    """The review's case: a 10×10 screen whose second frame is 12 000 ×
    12 000. Pillow grows its canvas to that frame (and so does a browser),
    so 2 × 144 M pixels are decoded; the screen alone would pass."""
    data = gif_with_frames((10, 10), [(0, 0, 1, 1), (0, 0, 12000, 12000)])
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(data)
    assert excinfo.value.code == "image_too_many_pixels"
    assert "12000×12000 canvas" in excinfo.value.message
    assert "2 frame" in excinfo.value.message


def test_a_gif_frame_offset_past_the_screen_counts_too() -> None:
    """The extent is left + width and top + height: a 10×10 frame placed at
    (9 990, 9 990) makes a 10 000 × 10 000 canvas."""
    data = gif_with_frames((10, 10), [(0, 0, 1, 1), (9990, 9990, 10, 10)])
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(data)
    assert excinfo.value.code == "image_too_many_pixels"
    assert "10000×10000 canvas" in excinfo.value.message


def test_an_overhang_within_the_bound_is_accepted_at_its_screen_size() -> None:
    """2 frames on a 6 000² canvas (72 M) pass, and the record keeps the size
    Pillow opens the file at — the screen — not the canvas."""
    data = gif_with_frames((10, 10), [(0, 0, 1, 1), (5990, 5990, 10, 10)])
    sniffed = sniff_image(data)
    assert (sniffed.width, sniffed.height, sniffed.frames) == (10, 10, 2)


def test_the_gif_canvas_is_the_one_pillow_grows_to(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The walk agrees with the decoder it bounds: Pillow, decoding every
    frame, counts the frames the walk counted and ends on the canvas the walk
    computed. (Each frame here holds one pixel of data for a larger claimed
    extent, so Pillow is told to decode what is there.)"""
    from app.services.image_sniff import _gif_structure

    monkeypatch.setattr(ImageFile, "LOAD_TRUNCATED_IMAGES", True)
    data = gif_with_frames(
        (10, 10), [(0, 0, 1, 1), (30, 2, 5, 5), (1, 40, 4, 3), (0, 0, 2, 2)]
    )
    with Image.open(io.BytesIO(data)) as image:
        counted = image.n_frames
        for index in range(counted):
            image.seek(index)
            image.load()
        decoded = image.size
    assert _gif_structure(data, stop_after=MAX_FRAMES + 1) == (counted, decoded)
    assert (counted, decoded) == (4, (35, 43))


# ── a multi-picture JPEG is bounded by its largest picture ──────────────


def mpo_claiming(second: tuple[int, int]) -> bytes:
    """A two-picture MPO whose first picture is 8×8 and whose second
    picture's header CLAIMS ``second`` (its SOF0 rewritten in place; the
    picture's data stays 8×8's)."""
    pictures = [Image.new("RGB", (8, 8), (i * 90, 30, 60)) for i in range(2)]
    buf = io.BytesIO()
    pictures[0].save(buf, format="MPO", save_all=True, append_images=pictures[1:])
    data = bytearray(buf.getvalue())
    first_sof = data.find(b"\xff\xc0")
    second_sof = data.find(b"\xff\xc0", first_sof + 2)
    assert first_sof > 0 and second_sof > first_sof, "expected one SOF0 per picture"
    width, height = second
    data[second_sof + 5 : second_sof + 9] = struct.pack(">HH", height, width)
    return bytes(data)


def test_a_multi_picture_jpeg_counts_its_largest_picture() -> None:
    """A browser shows the first picture, but a reader walking the frames
    decodes every picture at its own size: an 8×8 picture in front of a
    9 500 × 9 500 one (90 M pixels) is refused."""
    with Image.open(io.BytesIO(mpo_claiming((9500, 9500)))) as probe:
        probe.seek(1)
        assert probe.size == (9500, 9500)  # the claim reaches the decoder
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(mpo_claiming((9500, 9500)))
    assert excinfo.value.code == "image_too_many_pixels"
    assert "9500×9500 canvas" in excinfo.value.message
    accepted = sniff_image(mpo_claiming((6000, 6000)))  # 2 × 36 M = 72 M
    assert (accepted.format, accepted.width, accepted.height) == (JPEG, 8, 8)
    assert accepted.frames == 2


def test_walking_frames_for_the_bound_decodes_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fixtures = {
        "gif": gif_with_frames((10, 10), [(0, 0, 1, 1), (5990, 5990, 10, 10)]),
        "mpo": mpo_claiming((6000, 6000)),
    }

    def refuse_decode(self: Image.Image) -> None:
        raise AssertionError("the sniffer decoded pixels")

    monkeypatch.setattr(ImageFile.ImageFile, "load", refuse_decode)
    monkeypatch.setattr(Image.Image, "load", refuse_decode)
    for name, data in fixtures.items():
        assert sniff_image(data).frames == 2, name


# ── a malformed file is unreadable, whatever Pillow raises ──────────────


def _gif_animation(frames: int = 4) -> bytes:
    images = [
        Image.new("RGB", (16, 12), ((i * 40) % 256, 90, 160)) for i in range(frames)
    ]
    buf = io.BytesIO()
    images[0].save(
        buf, format="GIF", save_all=True, append_images=images[1:], duration=50, loop=0
    )
    return buf.getvalue()


def _second_frame_descriptor(data: bytes) -> int:
    """The offset of the second frame's image descriptor (its 0x2C byte),
    found by walking the blocks of a well-formed GIF."""
    flags = data[10]
    pos = 13 + ((3 << ((flags & 7) + 1)) if flags & 0x80 else 0)
    seen = 0
    while True:
        introducer = data[pos]
        if introducer == 0x2C:
            seen += 1
            if seen == 2:
                return pos
            frame_flags = data[pos + 9]
            pos += 10 + ((3 << ((frame_flags & 7) + 1)) if frame_flags & 0x80 else 0)
            pos += 1  # LZW code size
        else:  # an extension: introducer, label
            pos += 2
        while data[pos]:  # sub-blocks up to the terminator
            pos += 1 + data[pos]
        pos += 1


def test_a_gif_cut_inside_a_later_frame_descriptor_is_unreadable() -> None:
    """Pillow's own frame walk raises struct.error on this file — the round-2
    review measured that escape as a 500. It is a malformed upload: 422."""
    data = _gif_animation()
    cut = data[: _second_frame_descriptor(data) + 4]
    with Image.open(io.BytesIO(cut)) as image, pytest.raises(struct.error):
        image.n_frames  # noqa: B018 — the property walks the frames
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(cut)
    assert excinfo.value.code == "image_unreadable"


def test_a_gif_cut_before_a_later_frames_code_size_is_unreadable() -> None:
    """Here Pillow's walk raises IndexError — the other GIF escape."""
    data = _gif_animation()
    descriptor = _second_frame_descriptor(data)
    frame_flags = data[descriptor + 9]
    palette = (3 << ((frame_flags & 7) + 1)) if frame_flags & 0x80 else 0
    cut = data[: descriptor + 10 + palette]
    with Image.open(io.BytesIO(cut)) as image, pytest.raises(IndexError):
        image.n_frames  # noqa: B018 — the property walks the frames
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(cut)
    assert excinfo.value.code == "image_unreadable"


def test_an_avif_libavif_will_not_open_is_unreadable() -> None:
    """An AVIF whose ``pixi`` box gives its channels different bit depths:
    libavif answers "Not implemented", which Pillow raises as RuntimeError —
    the AVIF escape the round-2 review measured."""
    data = bytearray(encode("AVIF", (16, 12)))
    at = data.find(b"pixi")
    assert at > 0, "this encoder wrote no pixi box"
    # size(4) 'pixi'(4) | version+flags(4) | channel count(1) | depth per channel
    channels = data[at + 8]
    assert channels >= 2
    data[at + 10] = data[at + 9] + 2
    with pytest.raises(RuntimeError):
        Image.open(io.BytesIO(bytes(data)), formats=["AVIF"])
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(bytes(data))
    assert excinfo.value.code == "image_unreadable"


def _damaged_corpus() -> dict[str, list[bytes]]:
    """A small deterministic corpus in the review's construction: animations
    in every multi-frame format, cut at many lengths and with a few bytes
    overwritten (seeded)."""
    import random

    def animated(fmt: str, **params: object) -> bytes:
        frames = [
            Image.new("RGB", (16, 12), ((i * 40) % 256, 90, 160)) for i in range(4)
        ]
        buf = io.BytesIO()
        frames[0].save(
            buf, format=fmt, save_all=True, append_images=frames[1:], **params
        )
        return buf.getvalue()

    seeds = {
        "GIF": animated("GIF", duration=50, loop=0),
        "APNG": animated("PNG", duration=50),
        "WEBP": animated("WEBP", lossless=True, duration=50),
        "MPO": animated("MPO"),
        # test_this_pillow_build_reads_avif holds the build to AVIF support.
        "AVIF": animated("AVIF", duration=50),
    }
    rng = random.Random(1234)
    corpus: dict[str, list[bytes]] = {}
    for name, data in seeds.items():
        cases = [data[:cut] for cut in range(1, len(data), 3)]
        for _ in range(250):
            damaged = bytearray(data)
            for _ in range(rng.randint(1, 4)):
                damaged[rng.randrange(6, len(damaged))] = rng.randrange(256)
            cases.append(bytes(damaged))
        corpus[name] = cases
    return corpus


def test_a_damaged_file_is_refused_never_raised() -> None:
    """Every case either sniffs or is refused by name — and the corpus is
    not vacuous: Pillow itself raises outside the exceptions it documents
    (SyntaxError / OSError / ValueError / EOFError) on some of the GIF cases,
    exactly the inputs that escaped as 500s before."""
    anticipated = (SyntaxError, OSError, ValueError, EOFError)
    escapes: list[str] = []
    pillow_raises_unanticipated = 0
    for name, cases in _damaged_corpus().items():
        for data in cases:
            try:
                sniff_image(data)
            except ImageRefused:
                pass
            except Exception as exc:  # noqa: BLE001 — the assertion's subject
                escapes.append(f"{name}: {type(exc).__name__}: {exc}")
            if name == "GIF":
                try:
                    with Image.open(io.BytesIO(data), formats=["GIF"]) as image:
                        image.n_frames  # noqa: B018
                except anticipated:
                    pass
                except Exception:  # noqa: BLE001
                    pillow_raises_unanticipated += 1
    assert escapes == []
    assert pillow_raises_unanticipated > 0


# ── at most MAX_FRAMES frames, refused by name, before anything walks them ──


def _one_pixel_frames(count: int) -> bytes:
    return gif_with_frames((1, 1), [(0, 0, 1, 1)] * count)


def _apng_declaring(frames: int) -> bytes:
    """A two-frame APNG whose acTL chunk DECLARES ``frames`` frames (its
    CRC recomputed, so Pillow reads the count as written)."""
    images = [Image.new("RGB", (4, 4), (i * 90, 0, 0)) for i in range(2)]
    buf = io.BytesIO()
    images[0].save(buf, format="PNG", save_all=True, append_images=images[1:])
    data = bytearray(buf.getvalue())
    at = data.find(b"acTL")
    assert at > 0, "expected an animated PNG"
    data[at + 4 : at + 8] = struct.pack(">I", frames)
    crc = zlib.crc32(bytes(data[at : at + 12])) & 0xFFFFFFFF
    data[at + 12 : at + 16] = struct.pack(">I", crc)
    return bytes(data)


def test_frames_up_to_the_cap_are_accepted() -> None:
    assert sniff_image(_one_pixel_frames(MAX_FRAMES)).frames == MAX_FRAMES
    assert sniff_image(_animated_webp(MAX_FRAMES, (4, 4))).frames == MAX_FRAMES


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(_one_pixel_frames(MAX_FRAMES + 1), id="gif"),
        pytest.param(_animated_webp(3000, (16, 16)), id="webp-3000"),
        pytest.param(_apng_declaring(MAX_FRAMES + 1), id="apng-declared"),
    ],
)
def test_frames_past_the_cap_are_refused_by_name(data: bytes) -> None:
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(data)
    assert excinfo.value.code == "image_too_many_frames"
    assert f"at most {MAX_FRAMES}" in excinfo.value.message


def test_a_gif_past_the_cap_is_refused_before_anything_walks_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The review's measurement: 25 MiB of 1×1 frames (~1.7 M) were all
    counted — 2.1 s of CPU — before anything could refuse them. The walk that
    counts a GIF's frames stops one past the cap, and Pillow's own walk of
    every frame (``n_frames``) is never started."""
    from PIL import GifImagePlugin

    from app.services.image_sniff import _gif_structure

    def walk_everything(self: object) -> int:
        raise AssertionError("Pillow walked every frame")

    data = _one_pixel_frames(200_000)
    assert _gif_structure(data, stop_after=MAX_FRAMES + 1)[0] == MAX_FRAMES + 1
    monkeypatch.setattr(
        GifImagePlugin.GifImageFile, "n_frames", property(walk_everything)
    )
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(data)
    assert excinfo.value.code == "image_too_many_frames"


def test_bytes_between_gif_blocks_are_skipped_as_pillow_skips_them() -> None:
    """Pillow skips any byte that starts no block; the walk does too — and
    finds the next block by search, so a megabyte of such bytes costs no
    per-byte Python. It counts what Pillow counts."""
    from app.services.image_sniff import _gif_structure

    frames = gif_with_frames((10, 10), [(0, 0, 1, 1), (2, 3, 4, 4)])
    second = frames.index(b"\x21\xf9", 30)  # the second frame's control block
    data = frames[:second] + b"\x00" * 1_000_000 + frames[second:]
    with Image.open(io.BytesIO(data)) as image:
        counted = image.n_frames
    assert _gif_structure(data, stop_after=MAX_FRAMES + 1) == (counted, (10, 10))
    assert sniff_image(data).frames == counted == 2


#: Where a damaged block goes: in place of the trailer, or between the global
#: color table and the first frame (Pillow reads a NETSCAPE2.0 loop count only
#: there — before frame 0).
_AT_THE_END, _BEFORE_THE_FIRST_FRAME = "end", "start"


def _netscape_hiding_a_frame() -> bytes:
    """A NETSCAPE2.0 block whose loop-count sub-block is empty, then a
    comment. Pillow, having read the empty sub-block as the loop count,
    skips the block's sub-blocks from the NEXT byte — the comment's ``!``,
    read as a length of 33 — and lands inside the comment's 64-byte text, on
    a 9000×9000 frame descriptor the comment holds. A walk that read the
    comment as a comment would never see that frame."""
    hidden = b"\x2c" + struct.pack("<HHHHB", 0, 0, 9000, 9000, 0) + _lzw_one_pixel()
    text = bytearray(64)
    text[32 : 32 + len(hidden)] = hidden  # text[31] = 0 ends Pillow's skip
    return b"\x21\xff\x0bNETSCAPE2.0\x00" + b"\x21\xfe\x40" + bytes(text) + b"\x00"


@pytest.mark.parametrize(
    ("damage", "at", "why"),
    [
        (
            b"\x21\xf9\x00\x3b",
            _AT_THE_END,
            "an extension whose first sub-block is empty",
        ),
        (
            b"\x21\xf9\x02\x00\x00\x00\x3b",
            _AT_THE_END,
            "a graphic control block too short",
        ),
        (
            b"\x21\xf9\x03\x01\x00\x00\x00\x3b",
            _AT_THE_END,
            "a graphic control block whose transparency flag is set but which "
            "is too short to hold the transparent index",
        ),
        (b"\x21", _AT_THE_END, "an extension cut off before its label"),
        (
            b"\x21\xff\x0bNETSCAPE2.0\x00",
            _BEFORE_THE_FIRST_FRAME,
            "a NETSCAPE2.0 block whose loop-count sub-block is empty",
        ),
        (
            _netscape_hiding_a_frame(),
            _BEFORE_THE_FIRST_FRAME,
            "an empty NETSCAPE2.0 loop count that hides a frame from the walk",
        ),
    ],
    ids=[
        "empty-first-sub-block",
        "short-control-block",
        "short-transparent-control-block",
        "cut-before-label",
        "empty-netscape-loop-count",
        "netscape-hiding-a-frame",
    ],
)
def test_a_gif_structure_pillow_would_lose_its_place_in_is_unreadable(
    damage: bytes, at: str, why: str
) -> None:
    """Where Pillow's own walk would raise, or read the next block's first
    byte as a length and parse a different file from there, the walk refuses
    instead — so a frame cannot be hidden from the bound by a structure the
    two read differently."""
    frames = gif_with_frames((10, 10), [(0, 0, 1, 1), (0, 0, 2, 2)])
    if at == _AT_THE_END:
        data = frames[:-1] + damage  # in place of the trailer
    else:
        data = frames[:_GIF_HEADER] + damage + frames[_GIF_HEADER:]
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(data)
    assert excinfo.value.code == "image_unreadable", why


def test_the_damaged_blocks_are_ones_pillow_misreads() -> None:
    """The two Pillow-parity refusals the walk adds beyond a cut-off file:
    Pillow raises on a short transparent graphic control block when it
    reaches that frame, and loses its place after an empty NETSCAPE2.0
    loop-count sub-block — reading the next block's ``!`` as a length, it
    cannot identify the file at all."""
    frames = gif_with_frames((10, 10), [(0, 0, 1, 1), (0, 0, 2, 2)])
    control = b"\x21\xf9\x04\x00\x0a\x00\x00\x00"
    second = frames.index(control, _GIF_HEADER + 1)
    short_control = (
        frames[:second]
        + b"\x21\xf9\x03\x01\x0a\x00\x00"
        + frames[second + len(control) :]
    )
    with Image.open(io.BytesIO(short_control)) as image:
        with pytest.raises(IndexError):
            image.seek(1)
    netscape = (
        frames[:_GIF_HEADER] + b"\x21\xff\x0bNETSCAPE2.0\x00" + frames[_GIF_HEADER:]
    )
    with pytest.raises(UnidentifiedImageError):  # it lost its place
        Image.open(io.BytesIO(netscape))
    hiding = frames[:_GIF_HEADER] + _netscape_hiding_a_frame() + frames[_GIF_HEADER:]
    with Image.open(io.BytesIO(hiding)) as image:  # a frame no walk would see
        assert (image.size, image.n_frames) == ((9000, 9000), 3)


# ── a GIF's walk is bounded by its blocks, not only its frames ──────────

#: The upload cap the review measured at (the route's MAX_IMAGE_BYTES).
_UPLOAD_CAP = 25 * 1024 * 1024


def _gif_with_blocks_before_each_frame(frames: int, blocks: bytes) -> bytes:
    """``frames`` 1×1 frames, each preceded by ``blocks``."""
    one = gif_with_frames((1, 1), [(0, 0, 1, 1)])
    frame = one[_GIF_HEADER:-1]  # its control block, descriptor and data
    return one[:_GIF_HEADER] + (blocks + frame) * frames + b"\x3b"


def _refused(data: bytes) -> str:
    with pytest.raises(ImageRefused) as excinfo:
        sniff_image(data)
    return excinfo.value.code


_EMPTY_COMMENT = b"\x21\xfe\x00"


def test_extensions_up_to_the_per_frame_cap_are_accepted() -> None:
    """Each frame of ``gif_with_frames`` already carries one graphic control
    block, so 63 more extensions make exactly the cap."""
    cap = MAX_GIF_EXTENSIONS_PER_FRAME
    data = _gif_with_blocks_before_each_frame(2, _EMPTY_COMMENT * (cap - 1))
    assert sniff_image(data).frames == 2
    tail = gif_with_frames((1, 1), [(0, 0, 1, 1)])[:-1] + _EMPTY_COMMENT * cap
    assert sniff_image(tail + b"\x3b").frames == 1  # before the trailer too


@pytest.mark.parametrize("where", ["before a frame", "before the trailer"])
def test_one_extension_past_the_per_frame_cap_is_refused(where: str) -> None:
    cap = MAX_GIF_EXTENSIONS_PER_FRAME
    if where == "before a frame":
        data = _gif_with_blocks_before_each_frame(2, _EMPTY_COMMENT * cap)
    else:
        one = gif_with_frames((1, 1), [(0, 0, 1, 1)])
        data = one[:-1] + _EMPTY_COMMENT * (cap + 1) + b"\x3b"
    assert _refused(data) == "image_too_many_extensions"


@pytest.mark.parametrize(
    ("body", "code"),
    [
        pytest.param(
            _EMPTY_COMMENT * (_UPLOAD_CAP // 3),
            "image_too_many_extensions",
            id="empty-comments",
        ),
        pytest.param(
            b"\x21\xfe\x00\x00" * (_UPLOAD_CAP // 4),
            "image_too_many_extensions",
            id="comment-and-stray-byte-cycles",
        ),
        pytest.param(
            b"\x21\xfe" + b"\x01a" * (_UPLOAD_CAP // 2),
            "image_too_many_comment_sub_blocks",
            id="one-comment-of-one-byte-sub-blocks",
        ),
    ],
)
@pytest.mark.parametrize("where", ["after the first frame", "before it"])
def test_the_reviews_block_floods_are_refused_before_pillow_reads_them(
    monkeypatch: pytest.MonkeyPatch, body: bytes, code: str, where: str
) -> None:
    """The review's measurements: 25 MiB of empty comment blocks took the
    walk 2.6 s and was accepted (comment / stray-byte cycles 1.9 s). Placed
    BEFORE the first frame they were worse: Pillow 12's own walk to that frame
    joined the comments by concatenation — quadratic — and did not finish in
    ten minutes. Each is now refused by a cap, and Pillow never opens it."""

    def pillow_opened(*args: object, **kwargs: object) -> object:
        raise AssertionError("Pillow opened the file before the walk refused it")

    one = gif_with_frames((1, 1), [(0, 0, 1, 1)])
    if where == "before it":
        data = (one[:_GIF_HEADER] + body)[: _UPLOAD_CAP - len(one)] + one[_GIF_HEADER:]
    else:
        data = (one[:-1] + body)[: _UPLOAD_CAP - 1] + b"\x3b"
    monkeypatch.setattr(Image, "open", pillow_opened)
    assert _refused(data) == code


def test_comment_sub_blocks_up_to_the_per_frame_cap_are_accepted() -> None:
    """The cap counts every comment sub-block that holds data in one frame —
    across that frame's comments, since Pillow joins them all."""
    cap = MAX_GIF_COMMENT_SUB_BLOCKS_PER_FRAME
    half = b"\x21\xfe" + b"\x01a" * (cap // 2) + b"\x00"
    assert sniff_image(_gif_with_blocks_before_each_frame(3, half * 2)).frames == 3
    over = b"\x21\xfe" + b"\x01a" * (cap // 2 + 1) + b"\x00"
    data = _gif_with_blocks_before_each_frame(1, half + over)
    assert _refused(data) == "image_too_many_comment_sub_blocks"


def test_blocks_up_to_the_total_cap_are_accepted_and_one_more_is_refused() -> None:
    """MAX_FRAMES frames of eight blocks each (six comments, the graphic
    control block, the descriptor) is exactly MAX_GIF_BLOCKS; one comment
    more, before the trailer, is past it — with every frame and every
    frame's extensions inside their own caps."""
    per_frame = MAX_GIF_BLOCKS // MAX_FRAMES - 2
    assert per_frame + 1 <= MAX_GIF_EXTENSIONS_PER_FRAME
    data = _gif_with_blocks_before_each_frame(MAX_FRAMES, _EMPTY_COMMENT * per_frame)
    assert sniff_image(data).frames == MAX_FRAMES
    assert _refused(data[:-1] + _EMPTY_COMMENT + b"\x3b") == "image_too_many_blocks"


# ── a multi-picture JPEG parses each picture once, from its own bytes ───


def _jpeg(size: tuple[int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, (40, 80, 120)).save(buf, format="JPEG")
    return buf.getvalue()


#: The MP header's position in a file ``_mpo`` builds: SOI (2), the APP2
#: marker and length (4), ``MPF\0`` (4). DataOffset counts from here.
_MP_HEADER_AT = 10


def _mpo(
    pictures: list[bytes],
    entries: list[tuple[int, int]] | None = None,
) -> bytes:
    """A CIPA multi-picture JPEG of ``pictures``, the first carrying the MP
    index. Each entry is ``(Size, DataOffset)``; by default the true ones —
    the first picture's own length at 0, the others where they follow it —
    and as many entries as there are pictures. Given ``entries``, the index
    holds exactly those, whatever bytes they name."""
    count = len(entries) if entries is not None else len(pictures)
    first_rest = pictures[0][2:]  # past its SOI

    def app2(table: list[tuple[int, int]]) -> bytes:
        index_at = 50  # header 8 + count 2 + three 12-byte tags + next-IFD 4
        tiff = b"II*\x00" + struct.pack("<L", 8) + struct.pack("<H", 3)
        tiff += struct.pack("<HHL4s", 0xB000, 7, 4, b"0100")
        tiff += struct.pack("<HHLL", 0xB001, 4, 1, count)
        tiff += struct.pack("<HHLL", 0xB002, 7, 16 * count, index_at)
        tiff += struct.pack("<L", 0)
        assert len(tiff) == index_at
        rows = b"".join(
            struct.pack("<LLLHH", 0x030000 if i == 0 else 0x020001, size, at, 0, 0)
            for i, (size, at) in enumerate(table)
        )
        payload = b"MPF\x00" + tiff + rows
        return b"\xff\xe2" + struct.pack(">H", len(payload) + 2) + payload

    first_length = 2 + len(app2([(0, 0)] * count)) + len(first_rest)
    if entries is None:
        entries = [(first_length, 0)]
        at = first_length
        for picture in pictures[1:]:
            entries.append((len(picture), at - _MP_HEADER_AT))
            at += len(picture)
    return b"\xff\xd8" + app2(entries) + first_rest + b"".join(pictures[1:])


def _true_entries(pictures: list[bytes]) -> list[tuple[int, int]]:
    data = _mpo(pictures)
    with Image.open(io.BytesIO(data)) as image:
        return [(e["Size"], e["DataOffset"]) for e in image.mpinfo[0xB002]]


def test_a_camera_layout_of_up_to_max_pictures_is_accepted() -> None:
    """Disjoint pictures inside the file, each read at its own size: the
    canvas is the largest of them."""
    pictures = [_jpeg((8, 6)), _jpeg((40, 30)), _jpeg((16, 64))]
    data = _mpo(pictures)
    with Image.open(io.BytesIO(data)) as probe:
        assert probe.format == "MPO" and probe.n_frames == 3
    accepted = sniff_image(data)
    assert (accepted.format, accepted.width, accepted.height) == (JPEG, 8, 6)
    assert accepted.frames == 3
    many = _mpo([_jpeg((4, 4))] * MAX_PICTURES)
    assert sniff_image(many).frames == MAX_PICTURES


def test_more_than_max_pictures_is_refused_by_name() -> None:
    data = _mpo([_jpeg((4, 4))] * (MAX_PICTURES + 1))
    assert _refused(data) == "image_too_many_pictures"


def _padded_picture(padding: int) -> bytes:
    """A 1×1 JPEG behind ``padding`` bytes of empty comment markers — the
    review's construction: cheap to store, slow to parse."""
    picture = _jpeg((1, 1))
    return b"\xff\xd8" + b"\xff\xfe\x00\x02" * (padding // 4) + picture[2:]


def test_pictures_sharing_one_padded_picture_are_refused_unparsed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The review's case: every MP index entry names one padded picture, so a
    reader seeking each picture re-parses it — 50 pictures over 4 MB took
    20.8 s and were accepted. Overlapping ranges are refused before any
    picture past the first is parsed: the JPEG parser runs exactly once (the
    open), and no seek happens."""
    from PIL import JpegImagePlugin, MpoImagePlugin

    padded = _padded_picture(4_000_000)
    first = _jpeg((1, 1))
    honest = _true_entries([first, padded])
    shared = [honest[0]] + [honest[1]] * (MAX_PICTURES - 1)
    data = _mpo([first, padded], shared)

    parses = 0
    real_open = JpegImagePlugin.JpegImageFile._open

    def counting_open(self: JpegImagePlugin.JpegImageFile) -> None:
        nonlocal parses
        parses += 1
        real_open(self)

    def seek(self: object, frame: int) -> None:
        raise AssertionError("the sniffer seeked a picture")

    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "_open", counting_open)
    monkeypatch.setattr(MpoImagePlugin.MpoImageFile, "seek", seek)
    assert _refused(data) == "image_picture_index_invalid"
    assert parses == 1


def test_the_honest_padded_layout_parses_each_picture_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The same padded picture named once — padded to just inside the
    segment cap: accepted, and parsed once — the open parses the first
    picture, one more parse reads the second."""
    from PIL import JpegImagePlugin

    data = _mpo([_jpeg((1, 1)), _padded_picture(4 * (MAX_JPEG_SEGMENTS - 16))])
    parses = 0
    real_open = JpegImagePlugin.JpegImageFile._open

    def counting_open(self: JpegImagePlugin.JpegImageFile) -> None:
        nonlocal parses
        parses += 1
        real_open(self)

    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "_open", counting_open)
    assert sniff_image(data).frames == 2
    assert parses == 2


def _pictures_and_entries() -> tuple[list[bytes], list[tuple[int, int]]]:
    pictures = [_jpeg((8, 6)), _jpeg((12, 10)), _jpeg((20, 4))]
    return pictures, _true_entries(pictures)


def test_a_picture_inside_the_first_one_is_refused() -> None:
    pictures, entries = _pictures_and_entries()
    entries[2] = (entries[2][0], 0)  # at the MP header — inside picture 1
    assert _refused(_mpo(pictures, entries)) == "image_picture_index_invalid"


def test_two_overlapping_later_pictures_are_refused() -> None:
    pictures, entries = _pictures_and_entries()
    entries[2] = (entries[2][0], entries[1][1] + entries[1][0] - 1)
    assert _refused(_mpo(pictures, entries)) == "image_picture_index_invalid"


def test_a_picture_past_the_end_of_the_file_is_refused() -> None:
    pictures, entries = _pictures_and_entries()
    entries[2] = (entries[2][0] + 1, entries[2][1])
    assert _refused(_mpo(pictures, entries)) == "image_picture_index_invalid"


def test_a_picture_whose_header_runs_past_its_range_is_unreadable() -> None:
    """Each picture's header is parsed from its own range alone: a range too
    short to hold the header is a malformed index, not a reason to read on
    into the bytes after it."""
    pictures, entries = _pictures_and_entries()
    entries[1] = (4, entries[1][1])
    assert _refused(_mpo(pictures, entries)) == "image_unreadable"


def test_a_pillow_written_mpo_of_three_pictures_is_refused_as_its_index_reads() -> None:
    """Pillow's MPO writer records the third picture's ``Size`` wrong (it
    subtracts the previous entry's size where it means its offset), so its
    range runs past the file: refused by name — as the index declares, not
    misread. A Pillow-written PAIR is exact, and accepted."""
    images = [Image.new("RGB", (8, 8), (i * 60, 0, 0)) for i in range(3)]
    buf = io.BytesIO()
    images[0].save(buf, format="MPO", save_all=True, append_images=images[1:])
    data = buf.getvalue()
    with Image.open(io.BytesIO(data)) as probe:  # the premise
        offsets = getattr(probe, "_MpoImageFile__mpoffsets")  # noqa: B009
        size = probe.mpinfo[0xB002][2]["Size"]
    assert offsets[2] + size > len(data)
    assert _refused(data) == "image_picture_index_invalid"
    buf = io.BytesIO()
    images[0].save(buf, format="MPO", save_all=True, append_images=images[1:2])
    assert sniff_image(buf.getvalue()).frames == 2


def _first_picture_ending_at_its_mp_header(second: bytes) -> bytes:
    """An MPO whose first entry declares picture 1 as just SOI and the APP2
    holding the index — no frame header, no scan — and whose second entry is
    ``second``, right after. Pillow's open of picture 1 parses on, past that
    range, through ``second``'s segments to ``second``'s SOS."""
    probe = _mpo([b"\xff\xd8", second], [(1, 0), (1, 1)])
    first_length = len(probe) - len(second)
    return _mpo(
        [b"\xff\xd8", second],
        [(first_length, 0), (len(second), first_length - _MP_HEADER_AT)],
    )


def test_a_first_picture_whose_header_runs_past_its_range_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The review's case: picture 1 declared as SOI + APP2 only, picture 2
    holding 25 MiB of empty segments — Pillow's open of picture 1 parsed on
    through picture 2's bytes to its SOS, and then picture 2 was parsed
    again (8.8 s, accepted). The segment cap now refuses that flood before
    Pillow opens it; within the caps, a first picture whose header ends past
    its declared range is refused by name, and no later picture is parsed."""
    from PIL import JpegImagePlugin

    data = _first_picture_ending_at_its_mp_header(_jpeg((4, 4)))
    with Image.open(io.BytesIO(data)) as probe:  # the premise: Pillow reads it
        assert probe.format == "MPO" and probe.n_frames == 2
    parses = 0
    real_open = JpegImagePlugin.JpegImageFile._open

    def counting_open(self: JpegImagePlugin.JpegImageFile) -> None:
        nonlocal parses
        parses += 1
        real_open(self)

    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "_open", counting_open)
    assert _refused(data) == "image_picture_index_invalid"
    assert parses == 1

    flood = b"\xff\xd8" + b"\xff\xef\x00\x02" * (_UPLOAD_CAP // 4 - 1000)
    flooded = _first_picture_ending_at_its_mp_header(flood + _jpeg((1, 1))[2:])
    _forbid_pillow(monkeypatch)
    assert _refused(flooded) == "image_too_many_segments"


def test_a_later_picture_past_the_segment_cap_is_refused_before_pillow_parses_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The review's construction: seven later pictures of ~3 MB of empty
    segments each, honestly indexed (3.7 s, accepted). Each later picture's
    header is walked from its own range before Pillow parses it."""
    from PIL import JpegImagePlugin

    padded = _padded_picture(4 * (MAX_JPEG_SEGMENTS + 1))
    data = _mpo([_jpeg((1, 1)), padded])
    parses = 0
    real_open = JpegImagePlugin.JpegImageFile._open

    def counting_open(self: JpegImagePlugin.JpegImageFile) -> None:
        nonlocal parses
        parses += 1
        real_open(self)

    monkeypatch.setattr(JpegImagePlugin.JpegImageFile, "_open", counting_open)
    assert _refused(data) == "image_too_many_segments"
    assert parses == 1  # the open, of picture 1 only


def _camera_jpeg(size: tuple[int, int], orientation: int = 1) -> bytes:
    """A JPEG carrying what a camera or an editor writes: EXIF (with an
    orientation), an ICC profile, an XMP packet and a comment."""
    from PIL import ImageCms

    exif = Image.Exif()
    exif[0x0112] = orientation
    exif[0x010F] = "Camera Maker"
    icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    xmp = b'<x:xmpmeta xmlns:x="adobe:ns:meta/">' + b" " * 4000 + b"</x:xmpmeta>"
    buf = io.BytesIO()
    Image.new("RGB", size, (90, 120, 30)).save(
        buf,
        format="JPEG",
        exif=exif.tobytes(),
        icc_profile=icc,
        xmp=xmp,
        comment=b"edited",
        progressive=True,
    )
    return buf.getvalue()


def test_real_world_jpegs_and_a_camera_mpo_are_accepted() -> None:
    """Typical metadata stays well inside the caps: EXIF, ICC and XMP; a
    large ICC profile split across many APP2 segments; an extended-XMP
    style run of 300 full 64 KiB APP1 segments (a depth map beside the
    photo); and a camera-shaped MPO whose two pictures each carry EXIF and
    an MP index."""
    plain = _camera_jpeg((40, 30), orientation=6)
    assert (sniff_image(plain).width, sniff_image(plain).height) == (30, 40)

    buf = io.BytesIO()
    Image.new("RGB", (12, 9)).save(buf, format="JPEG", icc_profile=b"\x00" * 700_000)
    big_icc = buf.getvalue()
    assert big_icc.count(b"ICC_PROFILE") == 11  # the premise: split, not one
    assert sniff_image(big_icc).width == 12

    extended = b"\xff\xe1\xff\xff" + b"http://ns.adobe.com/xmp/extension/\x00"
    extended += b"a" * (65533 - len(extended) + 4)
    many = plain[:2] + extended * 300 + plain[2:]
    assert sniff_image(many).frames == 1

    camera = _mpo([_camera_jpeg((64, 48)), _camera_jpeg((160, 120))])
    with Image.open(io.BytesIO(camera)) as probe:
        assert probe.format == "MPO" and probe.n_frames == 2
    accepted = sniff_image(camera)
    assert (accepted.format, accepted.frames) == (JPEG, 2)
    assert (accepted.width, accepted.height) == (64, 48)


# ── Pillow parses a header one step per segment, chunk or stray byte ─────


def _forbid_pillow(monkeypatch: pytest.MonkeyPatch) -> list[object]:
    """Fail any open by Pillow, and return the list each attempt is added to.
    The sniffer reports the failure itself as ``image_unreadable``, so a test
    expecting that code must also assert the list is empty."""
    opens: list[object] = []

    def pillow_opened(*args: object, **kwargs: object) -> object:
        opens.append(args)
        raise AssertionError("Pillow opened the file before the walk refused it")

    monkeypatch.setattr(Image, "open", pillow_opened)
    return opens


def _jpeg_with(after_soi: bytes) -> bytes:
    """An 8×8 JPEG with ``after_soi`` inserted right after its SOI."""
    data = _jpeg((8, 8))
    return data[:2] + after_soi + data[2:]


def _encoder_markers() -> int:
    """How many markers the 8×8 JPEG's encoder writes up to and with SOS."""
    from app.services.image_sniff import _jpeg_header_end

    data = _jpeg((8, 8))
    end = _jpeg_header_end(data, 0, len(data))
    assert end is not None
    return sum(
        1 for at in range(2, end - 1) if data[at] == 0xFF and data[at + 1] >= 0xC0
    )


_EMPTY_APP15 = b"\xff\xef\x00\x02"


def test_jpeg_markers_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    room = MAX_JPEG_SEGMENTS - _encoder_markers()
    assert sniff_image(_jpeg_with(_EMPTY_APP15 * room)).frames == 1
    over = _jpeg_with(_EMPTY_APP15 * (room + 1))
    _forbid_pillow(monkeypatch)
    assert _refused(over) == "image_too_many_segments"


def test_markers_with_no_length_count_too() -> None:
    """RSTn (and SOI, EOI, JPGn) carry no length; Pillow takes each alone,
    one step — so each is a marker for the cap."""
    room = MAX_JPEG_SEGMENTS - _encoder_markers()
    assert sniff_image(_jpeg_with(b"\xff\xd0" * room)).frames == 1
    assert _refused(_jpeg_with(b"\xff\xd0" * (room + 1))) == "image_too_many_segments"


@pytest.mark.parametrize(
    "stray",
    [
        pytest.param(b"\xff", id="fill"),
        pytest.param(b"\x00", id="stray-byte"),
    ],
)
def test_jpeg_stray_bytes_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch, stray: bytes
) -> None:
    """Fill (0xFF before a marker) and stray bytes between segments — what
    Pillow steps over one at a time. Placed after the encoder's first
    segment, so a fill run ends on a marker and a stray run starts after one."""
    data = _jpeg((8, 8))
    first_end = 4 + int.from_bytes(data[4:6], "big")  # past SOI and APP0

    def with_stray(count: int) -> bytes:
        return data[:first_end] + stray * count + data[first_end:]

    assert sniff_image(with_stray(MAX_JPEG_STRAY_BYTES)).frames == 1
    _forbid_pillow(monkeypatch)
    assert _refused(with_stray(MAX_JPEG_STRAY_BYTES + 1)) == (
        "image_too_many_stray_bytes"
    )


def test_the_jpeg_stray_skip_never_scans_past_the_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The walk's own cost is capped too: a 25 MiB run of fill is matched
    in a window one byte past the cap, never to the end of the file."""
    import re

    from app.services import image_sniff

    real = image_sniff._JPEG_SKIPPED
    widest = 0

    class Recording:
        def match(self, data: bytes, pos: int, endpos: int) -> re.Match[bytes] | None:
            nonlocal widest
            widest = max(widest, endpos - pos)
            return real.match(data, pos, endpos)

    monkeypatch.setattr(image_sniff, "_JPEG_SKIPPED", Recording())
    flood = _jpeg_with(b"\xff" * (_UPLOAD_CAP - 1024))
    assert _refused(flood) == "image_too_many_stray_bytes"
    assert 0 < widest <= MAX_JPEG_STRAY_BYTES + 1


def test_stuffed_ff00_pairs_are_stray_bytes_too() -> None:
    data = _jpeg((8, 8))
    first_end = 4 + int.from_bytes(data[4:6], "big")
    pairs = MAX_JPEG_STRAY_BYTES // 2
    ok = data[:first_end] + b"\xff\x00" * pairs + data[first_end:]
    assert sniff_image(ok).frames == 1
    over = data[:first_end] + b"\xff\x00" * pairs + b"\x00" + data[first_end:]
    assert _refused(over) == "image_too_many_stray_bytes"


@pytest.mark.parametrize(
    ("flood", "code"),
    [
        pytest.param(
            _EMPTY_APP15 * (_UPLOAD_CAP // 4 - 256),
            "image_too_many_segments",
            id="empty-app15-segments",
        ),
        pytest.param(
            b"\xff\xfe\x00\x02" * (_UPLOAD_CAP // 4 - 256),
            "image_too_many_segments",
            id="empty-comment-segments",
        ),
        pytest.param(
            b"\xff" * (_UPLOAD_CAP - 1024), "image_too_many_stray_bytes", id="fill"
        ),
    ],
)
def test_the_reviews_jpeg_floods_are_refused_before_pillow_reads_them(
    monkeypatch: pytest.MonkeyPatch, flood: bytes, code: str
) -> None:
    """The review's measurements, all accepted: 25 MiB of empty APP15
    segments took Pillow 4.2 s, of empty comments 2.8 s, of fill 4.0 s."""
    data = _jpeg_with(flood)
    assert len(data) <= _UPLOAD_CAP
    _forbid_pillow(monkeypatch)
    assert _refused(data) == code


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(_jpeg((8, 8)), id="baseline"),
        pytest.param(_camera_jpeg((40, 30)), id="camera-metadata"),
        pytest.param(_jpeg_with(b"\xff\xd0" * 5 + b"\x00\x01\xff\x00"), id="odd"),
        pytest.param(
            (lambda d: d[:20] + b"\xff\xff\xff" + d[20:])(_jpeg((8, 8))),
            id="fill-before-a-marker",
        ),
    ],
)
def test_the_jpeg_walk_ends_where_pillows_header_parse_ends(data: bytes) -> None:
    """Parity: the walk stops exactly where Pillow's parser leaves the file —
    just past the SOS segment — so what it counts is what Pillow parses."""
    from app.services.image_sniff import _jpeg_header_end

    with Image.open(io.BytesIO(data)) as image:
        assert image.fp is not None
        pillow_end = image.fp.tell()
    assert _jpeg_header_end(data, 0, len(data)) == pillow_end


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(b"\xff\xd8\xff", id="cut-after-signature"),
        pytest.param(_jpeg((8, 8))[:30], id="cut-in-a-segment"),
        # A byte after 0xFF that names no marker, then a whole valid header —
        # its segments and its SOS — that a walk going on past it would reach;
        # and the same with more markers than the cap after it, which such a
        # walk would refuse by the cap's code instead.
        pytest.param(_jpeg_with(b"\xff\x01"), id="no-marker"),
        pytest.param(
            _jpeg_with(b"\xff\x01" + _EMPTY_APP15 * (MAX_JPEG_SEGMENTS + 1)),
            id="no-marker-then-a-flood",
        ),
    ],
)
def test_where_pillow_raises_the_walk_refuses_the_header(data: bytes) -> None:
    from app.services.image_sniff import _jpeg_header_end, _StructureRefused

    with pytest.raises((SyntaxError, OSError, struct.error, IndexError)):
        Image.open(io.BytesIO(data), formats=["JPEG"]).load()
    with pytest.raises(_StructureRefused) as refused:
        _jpeg_header_end(data, 0, len(data))
    assert refused.value.code == "image_unreadable"
    assert _refused(data) == "image_unreadable"


def test_a_jpeg_cut_before_its_scan_is_refused_unread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pillow 13 opens a JPEG cut between two segments (or one byte into a
    marker) as an image with no pixel data, reading its EXIF on the way."""
    whole = _jpeg((8, 8))
    scan = whole.index(b"\xff\xda")
    cuts = [whole[:scan], whole[: scan + 1]]
    for data in cuts:
        with Image.open(io.BytesIO(data)) as image:
            assert (image.size, image.tile) == ((8, 8), [])  # the premise
    opens = _forbid_pillow(monkeypatch)
    assert [_refused(data) for data in cuts] == ["image_unreadable"] * 2
    assert opens == []


def _png_chunk(kind: bytes, body: bytes = b"") -> bytes:
    crc = zlib.crc32(kind + body) & 0xFFFFFFFF
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", crc)


def _png_with_chunks_before_idat(chunks: bytes) -> bytes:
    data = encode("PNG", (4, 4))
    ihdr_end = 8 + 25
    return data[:ihdr_end] + chunks + data[ihdr_end:]


def _png_chunks_before_idat(data: bytes) -> int:
    count, at = 0, 8
    while data[at + 4 : at + 8] != b"IDAT":
        count += 1
        at += 12 + int.from_bytes(data[at : at + 4], "big")
    return count


def test_png_chunks_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    room = MAX_PNG_CHUNKS_BEFORE_IMAGE_DATA - _png_chunks_before_idat(
        encode("PNG", (4, 4))
    )
    private = _png_chunk(b"prVt")
    assert sniff_image(_png_with_chunks_before_idat(private * room)).frames == 1
    over = _png_with_chunks_before_idat(private * (room + 1))
    _forbid_pillow(monkeypatch)
    assert _refused(over) == "image_too_many_chunks"


@pytest.mark.parametrize(
    "chunk",
    [
        pytest.param(_png_chunk(b"prVt"), id="empty-private-chunks"),
        pytest.param(_png_chunk(b"tEXt", b"a\x00b"), id="tiny-text-chunks"),
    ],
)
def test_the_reviews_png_floods_are_refused_before_pillow_reads_them(
    monkeypatch: pytest.MonkeyPatch, chunk: bytes
) -> None:
    """The review's measurements, both accepted: 25 MiB of empty private
    chunks took Pillow 3.5 s, of tiny text chunks 2.4 s."""
    data = _png_with_chunks_before_idat(chunk * (_UPLOAD_CAP // len(chunk) - 64))
    assert len(data) <= _UPLOAD_CAP
    _forbid_pillow(monkeypatch)
    assert _refused(data) == "image_too_many_chunks"


def test_a_png_with_normal_metadata_is_accepted() -> None:
    """Text, compressed and international text, an ICC profile, EXIF and a
    physical size — written by Pillow's own encoder."""
    from PIL import ImageCms

    meta = PngImagePlugin.PngInfo()
    for i in range(20):
        meta.add_text(f"key{i}", "value " * 50)
    meta.add_text("workflow", "{}" * 5000, zip=True)
    meta.add_itxt("Description", "texte", lang="fr", tkey="Description")
    exif = Image.Exif()
    exif[0x0112] = 1
    buf = io.BytesIO()
    Image.new("RGB", (9, 7)).save(
        buf,
        format="PNG",
        pnginfo=meta,
        icc_profile=ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes(),
        exif=exif.tobytes(),
        dpi=(300, 300),
    )
    data = buf.getvalue()
    assert _png_chunks_before_idat(data) > 20  # the premise
    assert sniff_image(data).width == 9


def test_gif_sub_blocks_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Counted across the walk: here all in one frame's image data, of
    one-byte sub-blocks. ``gif_with_frames``' one frame already holds two:
    its graphic control block's and its image data's."""
    one = gif_with_frames((1, 1), [(0, 0, 1, 1)])

    def data_of(sub_blocks: int) -> bytes:
        image = b"\x2c" + struct.pack("<HHHHB", 0, 0, 1, 1, 0) + b"\x02"
        image += b"\x01\x4c" * sub_blocks + b"\x00"
        return one[:-1] + image + b"\x3b"

    assert sniff_image(data_of(MAX_GIF_SUB_BLOCKS - 2)).frames == 2
    _forbid_pillow(monkeypatch)
    assert _refused(data_of(MAX_GIF_SUB_BLOCKS - 1)) == "image_too_many_sub_blocks"


@pytest.mark.parametrize(
    "flood",
    [
        pytest.param(
            b"\x2c"
            + struct.pack("<HHHHB", 0, 0, 1, 1, 0)
            + b"\x02"
            + b"\x01\x4c" * (_UPLOAD_CAP // 2 - 64)
            + b"\x00",
            id="frame-data",
        ),
        pytest.param(
            b"\x21\xff\x0bXMP DataXMP" + b"\x01a" * (_UPLOAD_CAP // 2 - 64) + b"\x00",
            id="application-extension",
        ),
        pytest.param(
            b"\x21\x01\x0c"
            + b"\x00" * 12
            + b"\x01a" * (_UPLOAD_CAP // 2 - 64)
            + b"\x00",
            id="plain-text-extension",
        ),
    ],
)
def test_the_reviews_sub_block_floods_are_refused_before_pillow_reads_them(
    monkeypatch: pytest.MonkeyPatch, flood: bytes
) -> None:
    """The review's measurements, all accepted: 25 MiB of one-byte
    sub-blocks took 1.1 s in a frame's image data, and — before the first
    frame, where Pillow's walk reads them one by one too — 3.0 s in an
    application extension and 4.0 s in a plain-text one."""
    one = gif_with_frames((1, 1), [(0, 0, 1, 1)])
    data = one[:_GIF_HEADER] + flood + one[_GIF_HEADER:]
    assert len(data) <= _UPLOAD_CAP
    _forbid_pillow(monkeypatch)
    assert _refused(data) == "image_too_many_sub_blocks"


@pytest.mark.parametrize("filler", [b"\x00", b"\x7f"])
def test_stray_bytes_before_the_first_gif_frame_are_capped(
    monkeypatch: pytest.MonkeyPatch, filler: bytes
) -> None:
    """Pillow steps over each one on its walk to the first frame (25 MiB of
    them took 2.0 s, accepted). Up to the cap they are skipped as Pillow
    skips them; one more is refused — and so is a flood with no frame after
    it, which Pillow would still have stepped through to the end."""
    one = gif_with_frames((1, 1), [(0, 0, 1, 1)])
    cap = MAX_GIF_STRAY_BYTES_BEFORE_FIRST_FRAME

    def with_stray(count: int) -> bytes:
        return one[:_GIF_HEADER] + filler * count + one[_GIF_HEADER:]

    with Image.open(io.BytesIO(with_stray(cap))) as image:  # Pillow's reading
        assert image.n_frames == 1
    assert sniff_image(with_stray(cap)).frames == 1
    _forbid_pillow(monkeypatch)
    assert _refused(with_stray(cap + 1)) == "image_too_many_stray_bytes"
    assert _refused(with_stray(_UPLOAD_CAP - 1024)) == "image_too_many_stray_bytes"
    frameless = one[:_GIF_HEADER] + filler * (cap + 1)
    assert _refused(frameless) == "image_too_many_stray_bytes"


# ── Pillow's bomb warning is left alone ─────────────────────────────────


def test_the_sniffer_leaves_the_warning_filters_alone() -> None:
    """``warnings.catch_warnings`` is not thread-safe, and sniffs run
    concurrently: the sniffer no longer installs a filter. Pillow's warning
    for a header above the bound reaches the caller's filters, and the sniff
    still refuses by name."""
    import warnings

    data = png_header_only(10_000, 10_000)
    before = list(warnings.filters)
    with pytest.warns(Image.DecompressionBombWarning):
        assert _refused(data) == "image_too_many_pixels"
    assert warnings.filters == before


def test_the_bomb_warning_raised_as_an_error_is_the_same_refusal() -> None:
    import warnings

    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        assert _refused(png_header_only(10_000, 10_000)) == "image_too_many_pixels"


# ── a fault of this server is not a refusal ─────────────────────────────


class _RecordingLogger:
    """Stands in for the module logger (a structlog reconfigure would not
    reach a logger cached on first use)."""

    def __init__(self) -> None:
        self.warnings: list[dict[str, object]] = []

    def warning(self, event: str, **fields: object) -> None:
        self.warnings.append({"event": event, **fields})


@pytest.mark.parametrize(
    ("helper", "data"),
    [
        pytest.param(
            "_gif_structure", gif_with_frames((4, 4), [(0, 0, 1, 1)]), id="gif"
        ),
        pytest.param("_orientation", encode("PNG"), id="orientation"),
        pytest.param(
            "_largest_picture", mpo_claiming((16, 16)), id="multi-picture-jpeg"
        ),
        pytest.param("_jpeg_header_end", encode("JPEG"), id="jpeg-walk"),
        pytest.param("_png_walk_to_image_data", encode("PNG"), id="png-walk"),
    ],
)
def test_a_defect_in_a_helper_is_a_fault_not_a_refusal(
    monkeypatch: pytest.MonkeyPatch, helper: str, data: bytes
) -> None:
    """The review's case: a NameError in a helper turned every valid upload
    into a 422 image_unreadable, logged nowhere. It now propagates — the
    route answers 5xx and the server's handler logs it."""
    from app.services import image_sniff

    def defect(*args: object, **kwargs: object) -> object:
        raise NameError("name 'undefined' is not defined")

    sniff_image(data)  # valid as it stands
    monkeypatch.setattr(image_sniff, helper, defect)
    with pytest.raises(NameError):
        sniff_image(data)


@pytest.mark.parametrize("error", [MemoryError, RecursionError])
def test_memory_and_recursion_errors_from_pillow_are_not_refusals(
    monkeypatch: pytest.MonkeyPatch, error: type[BaseException]
) -> None:
    data = encode("PNG")

    def exhausted(*args: object, **kwargs: object) -> object:
        raise error()

    monkeypatch.setattr(Image, "open", exhausted)
    with pytest.raises(error):
        sniff_image(data)


def test_a_corrupt_file_is_still_refused_and_its_cause_logged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Every swallowed exception is counted: a warning naming its type and
    message — with its traceback when Pillow did not anticipate it
    (RuntimeError from libavif), without one when it did."""
    from app.services import image_sniff

    recorder = _RecordingLogger()
    monkeypatch.setattr(image_sniff, "logger", recorder)

    avif = bytearray(encode("AVIF", (16, 12)))
    at = avif.find(b"pixi")
    avif[at + 10] = avif[at + 9] + 2  # channels of different bit depths
    gif = _gif_animation()
    cut_gif = gif[: _second_frame_descriptor(gif) + 4]
    for data in (bytes(avif), cut_gif, b"\x89PNG\r\n\x1a\n" + b"\x00" * 16):
        with pytest.raises(ImageRefused) as excinfo:
            sniff_image(data)
        assert excinfo.value.code == "image_unreadable"

    logged = {w["error_type"]: w for w in recorder.warnings}
    assert [w["event"] for w in recorder.warnings] == ["image_unreadable"] * 3
    assert isinstance(logged["RuntimeError"]["exc_info"], RuntimeError)
    assert logged["RuntimeError"]["format"] == "AVIF"
    assert "Not implemented" in str(logged["RuntimeError"]["error"])
    assert set(logged) == {
        "RuntimeError",
        "_StructureRefused",
        "UnidentifiedImageError",
    }
    assert logged["_StructureRefused"]["exc_info"] is None
    assert logged["UnidentifiedImageError"]["exc_info"] is None


# ── what Pillow parses INSIDE one structure: TIFF directories ────────────


def _tiff(
    entries: Sequence[tuple[int, int, int, bytes | int]], tail: bytes = b""
) -> bytes:
    """A big-endian TIFF block: IFD0 of ``(tag, type, count, value)`` entries
    at offset 8 (``value`` the four raw bytes, or an int: an offset or a
    LONG), then ``tail`` — whose first byte is at :func:`_tail_at`."""
    body = struct.pack(">H", len(entries))
    for tag, kind, count, value in entries:
        raw = value if isinstance(value, bytes) else struct.pack(">L", value)
        body += struct.pack(">HHL", tag, kind, count) + raw
    return b"MM\x00\x2a" + struct.pack(">L", 8) + body + b"\x00" * 4 + tail


def _tail_at(entries: int) -> int:
    return 8 + 2 + 12 * entries + 4


def _reread(entries: int, size: int) -> bytes:
    """``entries`` UNDEFINED values of ``size`` bytes, every one pointing at
    the same ``size`` bytes — the review's amplification."""
    at = _tail_at(entries)
    return _tiff([(0x9000 + i, 7, size, at) for i in range(entries)], b"\x00" * size)


def _inline(entries: int) -> bytes:
    """``entries`` SHORT values held in their own entries: nothing to read."""
    return _tiff([(0x9000 + i, 3, 1, b"\x00\x01\x00\x00") for i in range(entries)])


def _segment(marker: int, body: bytes) -> bytes:
    return struct.pack(">HH", marker, len(body) + 2) + body


def _jpeg_exif(block: bytes) -> bytes:
    """An 8×8 JPEG whose EXIF is ``block``, over as many APP1 segments as it
    takes (Pillow joins them)."""
    piece = 65533 - 6
    segments = b"".join(
        _segment(0xFFE1, b"Exif\x00\x00" + block[at : at + piece])
        for at in range(0, len(block), piece)
    )
    return _jpeg_with(segments)


def _with_exif(fmt: str, block: bytes) -> bytes:
    if fmt == "JPEG":
        return _jpeg_exif(block)
    if fmt == "PNG":
        return _png_with_chunks_before_idat(_png_chunk(b"eXIf", block))
    if fmt == "WEBP":
        return encode("WEBP", (8, 8), exif=b"Exif\x00\x00" + block)
    return encode("AVIF", (8, 8), exif=block)


def _forbid_pillows_exif_reader(monkeypatch: pytest.MonkeyPatch) -> None:
    def read(self: Image.Exif, data: bytes) -> None:
        raise AssertionError("Pillow's EXIF reader read the block")

    monkeypatch.setattr(Image.Exif, "load", read)


@pytest.mark.parametrize("fmt", ["JPEG", "PNG", "WEBP", "AVIF"])
def test_exif_values_read_more_than_once_are_refused_unread(
    monkeypatch: pytest.MonkeyPatch, fmt: str
) -> None:
    """The review's measurement: Pillow 12 read each entry's value afresh, so
    20 000 entries pointing at one 23 MB value were accepted in 65 s, and 60
    at 20 MB took 2.46 GB. Sixty entries at one 2 KB value declare 120 KB in
    a 2 KB block: refused before Pillow's EXIF reader sees it — before
    Pillow opens a JPEG (whose open reads it) or an AVIF (likewise), and in
    place of the reader for a PNG or WebP."""
    data = _with_exif(fmt, _reread(60, 2000))
    if fmt in ("JPEG", "AVIF"):
        _forbid_pillow(monkeypatch)
    _forbid_pillows_exif_reader(monkeypatch)
    assert _refused(data) == "image_exif_values_reread"


def test_values_adding_up_to_the_block_are_accepted_and_one_byte_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The bound is the block's own length: two 100-byte values over the same
    bytes of a 200-byte block are what the block could hold side by side."""
    at = _tail_at(2)

    def two_values(size: int) -> bytes:
        block = _tiff([(0x9000, 7, size, at), (0x9001, 7, size, at)], b"\x00" * 162)
        assert len(block) == 200
        return _jpeg_exif(block)

    assert sniff_image(two_values(100)).frames == 1
    _forbid_pillow(monkeypatch)
    assert _refused(two_values(101)) == "image_exif_values_reread"


def _pillows_tags(block: bytes) -> set[int]:
    """The tags Pillow's EXIF reader takes from IFD0 of ``block``."""
    pillows = Image.Exif()
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        pillows.load(block)
    return set(pillows)


def _walked_tags(block: bytes) -> list[int]:
    from app.services.image_sniff import _exif_directory

    directory = _exif_directory(block)
    assert directory is not None
    return [entry.tag for entry in directory[1]]


def test_a_value_cut_short_ends_the_directory_as_it_ends_pillows() -> None:
    """A value running past the end of the block, though no longer than the
    block, makes Pillow's read come up short, and it reads no further entry
    — so neither does the walk: the rereading entries after it cost Pillow
    nothing."""
    at = _tail_at(101)
    block = _tiff(
        [(0x9000, 7, 500, at)] + [(0x9001 + i, 7, 400, at) for i in range(100)],
        b"\x00" * 400,
    )
    assert _pillows_tags(block) == set()  # the premise: it stopped at the first
    assert _walked_tags(block) == []
    assert sniff_image(_jpeg_exif(block)).frames == 1


def test_a_value_longer_than_the_block_is_skipped_and_the_rest_is_walked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pillow 13 skips an entry whose declared size is over what the block
    holds, and reads on: a walk that stopped there would miss what follows."""
    oversized = (0x010E, 2, 10**6, _tail_at(2))
    turned = _tiff([oversized, (0x0112, 3, 1, b"\x00\x06\x00\x00")])
    assert _pillows_tags(turned) == {0x0112}  # the premise
    assert sniff_image(_jpeg_exif(turned)).orientation == 6

    # Two SHORTs fit in the entry, so Pillow decodes them for the dpi.
    resolution = _tiff([oversized, (0x011A, 3, 2, b"\x00\x48\x00\x01")])
    assert _pillows_tags(resolution) == {0x011A}  # the premise
    _forbid_pillow(monkeypatch)
    assert _refused(_jpeg_exif(resolution)) == "image_exif_resolution_invalid"


def test_the_walk_reads_the_entries_pillows_reader_reads() -> None:
    """Parity over directories of repeated tags, empty values, unknown types
    and values past the block's end, in every order: whatever the walk does
    not refuse, it reads exactly as Pillow does — so a change to Pillow's
    reader fails here."""
    rng = random.Random(20261224)
    compared = 0
    for _ in range(3000):
        entries = [
            (
                rng.choice((0x010E, 0x0110, 0x0112, 0x011A, 0x8769, 0x9000)),
                rng.choice((1, 2, 3, 4, 5, 7, 13, 99)),
                rng.choice((0, 1, 1, 2, 3, 20, 60, 150, 10**6)),
                rng.choice((8, 40, 90, 150, 10**7)),
            )
            for _ in range(rng.randint(1, 6))
        ]
        block = _tiff(entries, b"\x00" * 80)
        try:
            walked = _walked_tags(block)
        except ValueError:  # refused: Pillow never reads it
            continue
        compared += 1
        assert len(walked) == len(set(walked)), entries
        assert set(walked) == _pillows_tags(block), entries
    assert compared > 1000


def test_exif_entries_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert sniff_image(_jpeg_exif(_inline(MAX_TIFF_ENTRIES))).frames == 1
    over = _jpeg_exif(_inline(MAX_TIFF_ENTRIES + 1))
    _forbid_pillow(monkeypatch)
    assert _refused(over) == "image_exif_too_many_entries"


def test_entries_a_directory_declares_but_does_not_hold_are_not_counted() -> None:
    """Pillow reads the entries that are there, then stops; a count of 65 535
    over three entries costs it three."""
    block = bytearray(_inline(3))
    block[8:10] = struct.pack(">H", 0xFFFF)
    assert sniff_image(_jpeg_exif(bytes(block))).frames == 1


@pytest.mark.parametrize(
    ("data", "code"),
    [
        pytest.param(
            _jpeg_exif(_reread(20_000, 1150)),
            "image_exif_too_many_entries",
            id="jpeg-20000-entries-one-value",
        ),
        pytest.param(
            _jpeg_exif(_reread(MAX_TIFF_ENTRIES, 4000)),
            "image_exif_values_reread",
            id="jpeg-cap-entries-one-value",
        ),
        pytest.param(
            _png_with_chunks_before_idat(_png_chunk(b"eXIf", _reread(3000, 500_000))),
            "image_exif_too_many_entries",
            id="png-3000-entries-one-value",
        ),
        pytest.param(
            _jpeg_with(_segment(0xFFE1, b"Exif\x00\x00" + b"\x00" * 10) * 400),
            "image_too_many_exif_segments",
            id="jpeg-400-exif-segments",
        ),
    ],
)
def test_the_reviews_exif_shapes_are_refused_by_name(
    monkeypatch: pytest.MonkeyPatch, data: bytes, code: str
) -> None:
    _forbid_pillows_exif_reader(monkeypatch)
    assert _refused(data) == code


def test_exif_headers_up_to_the_cap_are_accepted_and_one_more_is_refused() -> None:
    """Pillow strips at most two ``Exif\\0\\0`` headers. A PNG eXIf chunk
    written with the header inside it holds two once Pillow adds its own —
    accepted, orientation read; one more is refused."""
    block = _tiff([(0x0112, 3, 1, b"\x00\x06\x00\x00")])
    inside = b"Exif\x00\x00" * (MAX_EXIF_HEADERS - 1)
    ok = _png_with_chunks_before_idat(_png_chunk(b"eXIf", inside + block))
    assert sniff_image(ok).orientation == 6
    over = _png_with_chunks_before_idat(
        _png_chunk(b"eXIf", inside + b"Exif\x00\x00" + block)
    )
    assert _refused(over) == "image_exif_header_repeated"


def test_exif_segments_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pillow joins every APP1 EXIF segment's body by ``+=``."""
    first = _segment(
        0xFFE1, b"Exif\x00\x00" + _tiff([(0x0112, 3, 1, b"\x00\x06\x00\x00")])
    )
    later = _segment(0xFFE1, b"Exif\x00\x00" + b"\x00" * 64)
    ok = _jpeg_with(first + later * (MAX_JPEG_EXIF_SEGMENTS - 1))
    assert sniff_image(ok).orientation == 6
    over = _jpeg_with(first + later * MAX_JPEG_EXIF_SEGMENTS)
    _forbid_pillow(monkeypatch)
    assert _refused(over) == "image_too_many_exif_segments"


@pytest.mark.parametrize(
    ("index", "code"),
    [
        pytest.param(_reread(100, 400), "image_mp_index_values_reread", id="reread"),
        pytest.param(
            _inline(MAX_TIFF_ENTRIES + 1),
            "image_mp_index_too_many_entries",
            id="too-many-entries",
        ),
    ],
)
def test_a_multi_picture_index_past_a_cap_is_refused_unread(
    monkeypatch: pytest.MonkeyPatch, index: bytes, code: str
) -> None:
    """Pillow's open of ANY JPEG reads an APP2 ``MPF`` index with the same
    TIFF reader, decoding every entry."""
    data = _jpeg_with(_segment(0xFFE2, b"MPF\x00" + index))
    _forbid_pillow(monkeypatch)
    assert _refused(data) == code


@pytest.mark.parametrize(
    ("entries", "expected"),
    [
        pytest.param([(0x0112, 3, 1, b"\x00\x06\x00\x00")], 6, id="short"),
        pytest.param([(0x0112, 4, 1, b"\x00\x00\x00\x06")], 6, id="long"),
        pytest.param(
            [(0x0112, 3, 1, b"\x00\x06\x00\x00"), (0x0112, 99, 1, b"\x00\x03\x00\x00")],
            6,
            id="an-entry-of-a-type-pillow-skips",
        ),
        pytest.param([(0x0112, 3, 2, b"\x00\x06\x00\x03")], 6, id="two-values-first"),
        pytest.param([(0x0112, 1, 1, b"\x06\x00\x00\x00")], None, id="a-byte"),
        pytest.param([(0x0112, 3, 1, b"\x00\x09\x00\x00")], None, id="out-of-range"),
    ],
)
def test_the_orientation_is_read_from_its_own_entry(
    monkeypatch: pytest.MonkeyPatch,
    entries: list[tuple[int, int, int, bytes | int]],
    expected: int | None,
) -> None:
    """Never by Pillow's EXIF reader, and agreeing with it wherever it yields
    an orientation of 1-8."""
    block = _tiff(entries)
    pillows = Image.Exif()
    pillows.load(block)
    value = pillows.get(0x0112)
    assert (value if isinstance(value, int) and 1 <= value <= 8 else None) == expected
    data = _png_with_chunks_before_idat(_png_chunk(b"eXIf", block))
    _forbid_pillows_exif_reader(monkeypatch)
    assert sniff_image(data).orientation == expected


def test_the_first_of_two_orientations_is_the_one_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pillow 13 keeps the first entry of a repeated tag (12.2 kept the last)."""
    block = _tiff(
        [(0x0112, 3, 1, b"\x00\x03\x00\x00"), (0x0112, 3, 1, b"\x00\x08\x00\x00")]
    )
    pillows = Image.Exif()
    pillows.load(block)
    assert pillows.get(0x0112) == 3  # the premise
    data = _png_with_chunks_before_idat(_png_chunk(b"eXIf", block))
    _forbid_pillows_exif_reader(monkeypatch)
    assert sniff_image(data).orientation == 3


def test_an_orientation_held_outside_its_entry_is_not_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Three SHORTs do not fit in the entry, so their value would be a read of
    its own — which Pillow makes, and this walk does not: no orientation."""
    block = _tiff([(0x0112, 3, 3, _tail_at(1))], b"\x00\x06\x00\x06\x00\x06")
    pillows = Image.Exif()
    pillows.load(block)
    assert pillows.get(0x0112) == 6  # the premise: Pillow reads its first value
    data = _png_with_chunks_before_idat(_png_chunk(b"eXIf", block))
    _forbid_pillows_exif_reader(monkeypatch)
    assert sniff_image(data).orientation is None


def test_a_little_endian_orientation_is_read_too() -> None:
    block = b"II\x2a\x00" + struct.pack("<LH", 8, 1)
    block += struct.pack("<HHL", 0x0112, 3, 1) + b"\x05\x00\x00\x00" + b"\x00" * 4
    data = _png_with_chunks_before_idat(_png_chunk(b"eXIf", block))
    assert sniff_image(data).orientation == 5


def test_a_camera_exif_with_sub_directories_and_a_maker_note_is_accepted() -> None:
    """What a camera writes: IFD0 tags with their own values (strings,
    rationals), pointers to the Exif and GPS directories, and in the Exif
    directory a large maker note — all side by side, nothing read twice."""
    exif = Image.Exif()
    exif[0x010F] = "Camera Maker"
    exif[0x0110] = "Model X100 with a long model name"
    exif[0x0112] = 8
    exif[0x011A] = 300.0
    exif[0x011B] = 300.0
    exif[0x0128] = 2
    exif[0x0131] = "Firmware 1.2.3"
    exif[0x0132] = "2026:10:14 12:00:00"
    exif[0x013B] = "A Photographer"
    exif[0x8298] = "(c) 2026 A Photographer"
    sub = exif.get_ifd(0x8769)
    sub[0x829A] = 1 / 250
    sub[0x829D] = 2.8
    sub[0x8827] = 400
    sub[0x9003] = "2026:10:14 12:00:00"
    sub[0x927C] = b"\x01" * 30_000  # maker note
    sub[0x9286] = b"ASCII\x00\x00\x00" + b"a comment " * 100
    gps = exif.get_ifd(0x8825)
    gps[0x0001] = "N"
    gps[0x0002] = (52.0, 31.0, 12.5)
    data = _camera_jpeg((40, 30))
    rich = encode("JPEG", (40, 30), exif=exif.tobytes(), progressive=True)
    assert len(rich) > 30_000  # the premise: the maker note is in it
    with Image.open(io.BytesIO(rich)) as probe:
        assert probe.getexif().get(0x0112) == 8
    sniffed = sniff_image(rich)
    assert (sniffed.width, sniffed.height, sniffed.orientation) == (30, 40, 8)
    assert sniff_image(data).frames == 1


# ── what Pillow parses INSIDE one JPEG segment ───────────────────────────


def _frame_header(components: int, extra: bytes = b"") -> bytes:
    body = bytes([8]) + struct.pack(">HH", 8, 8) + bytes([components])
    return _segment(0xFFC0, body + b"\x01\x11\x00" * components + extra)


def _header_markers(marker: int) -> int:
    """How many ``marker`` segments the 8×8 JPEG's encoder writes before SOS."""
    from app.services.image_sniff import _jpeg_header_end

    data = _jpeg((8, 8))
    end = _jpeg_header_end(data, 0, len(data))
    assert end is not None
    return data[:end].count(struct.pack(">H", marker))


@pytest.mark.parametrize("components", [1, 3, 4])
def test_frame_headers_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch, components: int
) -> None:
    room = MAX_JPEG_FRAME_HEADERS - _header_markers(0xFFC0)
    assert sniff_image(_jpeg_with(_frame_header(components) * room)).frames == 1
    over = _jpeg_with(_frame_header(components) * (room + 1))
    _forbid_pillow(monkeypatch)
    assert _refused(over) == "image_too_many_frame_headers"


@pytest.mark.parametrize(
    "header",
    [
        pytest.param(_frame_header(3, b"\x00"), id="one-byte-longer"),
        pytest.param(_frame_header(2), id="two-components"),
        pytest.param(_segment(0xFFC0, b"\x08\x00\x08"), id="cut-before-its-count"),
        pytest.param(
            _frame_header(3, b"\x01\x11\x00" * ((65533 - 15) // 3)),
            id="the-reviews-maximum-length",
        ),
    ],
)
def test_a_frame_header_must_be_its_standard_length(
    monkeypatch: pytest.MonkeyPatch, header: bytes
) -> None:
    """``8 + 3·Nf`` bytes for Nf of 1, 3 or 4: Pillow loops over the bytes
    three at a time, so the review's 399 maximum-length frame headers (8.7
    million component triplets) were accepted at 1.7 s and 830 MB."""
    _forbid_pillow(monkeypatch)
    assert _refused(_jpeg_with(header)) == "image_frame_header_invalid"


def _quantization(tables: int, precision16: bool = True) -> bytes:
    unit = b"\x00\x01" * 64 if precision16 else b"\x01" * 64
    flag = 0x10 if precision16 else 0x00
    return _segment(
        0xFFDB, b"".join(bytes([flag | i % 4]) + unit for i in range(tables))
    )


def test_quantization_segments_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    room = MAX_JPEG_QUANTIZATION_SEGMENTS - _header_markers(0xFFDB)
    assert sniff_image(_jpeg_with(_quantization(4) * room)).frames == 1
    over = _jpeg_with(_quantization(4) * (room + 1))
    _forbid_pillow(monkeypatch)
    assert _refused(over) == "image_too_many_quantization_segments"


def test_a_quantization_segment_holds_at_most_four_full_tables(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Four 16-bit tables — ``2 + 4·129`` bytes — are accepted; a segment any
    longer (here five 16-bit tables, or the review's 1 008 8-bit ones) is
    refused: Pillow builds a 64-entry list per table in Python."""
    assert sniff_image(_jpeg_with(_quantization(4))).frames == 1
    _forbid_pillow(monkeypatch)
    for segment in (_quantization(5), _quantization(1008, precision16=False)):
        assert _refused(_jpeg_with(segment)) == "image_quantization_segment_too_long"


def _photoshop(size: int) -> bytes:
    """An APP13 Photoshop segment whose body is ``size`` bytes: one resource."""
    data = b"\x00" * (size - 26)
    body = b"Photoshop 3.0\x00" + b"8BIM\x04\x04\x00\x00" + struct.pack(">L", len(data))
    return _segment(0xFFED, body + data)


def test_photoshop_resources_up_to_the_budget_are_accepted_and_one_byte_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    full = 60_000
    last = MAX_JPEG_PHOTOSHOP_BYTES - 4 * full
    assert sniff_image(_jpeg_with(_photoshop(full) * 4 + _photoshop(last))).frames == 1
    over = _jpeg_with(_photoshop(full) * 4 + _photoshop(last + 1))
    _forbid_pillow(monkeypatch)
    assert _refused(over) == "image_too_much_photoshop_metadata"


@pytest.mark.parametrize(
    ("segment", "code"),
    [
        pytest.param(
            _frame_header(3, b"\x01\x11\x00" * ((65533 - 15) // 3)),
            "image_frame_header_invalid",
            id="maximum-length-frame-headers",
        ),
        pytest.param(
            _quantization(1008, precision16=False),
            "image_quantization_segment_too_long",
            id="quantization-tables",
        ),
        pytest.param(
            _segment(
                0xFFED,
                b"Photoshop 3.0\x00"
                + b"8BIM\x04\x04\x00\x00\x00\x00\x00\x00" * ((65533 - 14) // 12),
            ),
            "image_too_much_photoshop_metadata",
            id="photoshop-resources",
        ),
    ],
)
def test_the_reviews_in_segment_floods_are_refused_before_pillow_reads_them(
    monkeypatch: pytest.MonkeyPatch, segment: bytes, code: str
) -> None:
    """The review's 25 MiB measurements, all accepted: 399 maximum-length
    frame headers 1.71 s at 830 MB, quantization tables 0.75 s, Photoshop
    resources 0.74 s."""
    data = _jpeg_with(segment * ((_UPLOAD_CAP - 1024) // len(segment)))
    assert len(data) <= _UPLOAD_CAP
    _forbid_pillow(monkeypatch)
    assert _refused(data) == code


# ── PNG chunks Pillow inflates at open ───────────────────────────────────


_INFLATES_TO_A_MEBIBYTE = zlib.compress(b"\x00" * (1 << 20), 9)


@pytest.mark.parametrize(
    "chunk",
    [
        pytest.param(
            _png_chunk(b"iCCP", b"icc\x00\x00" + _INFLATES_TO_A_MEBIBYTE), id="iCCP"
        ),
        pytest.param(
            _png_chunk(b"zTXt", b"k\x00\x00" + _INFLATES_TO_A_MEBIBYTE), id="zTXt"
        ),
        pytest.param(
            _png_chunk(b"zTXt", b"\x00\x00" + _INFLATES_TO_A_MEBIBYTE), id="zTXt-no-key"
        ),
        pytest.param(
            _png_chunk(b"iTXt", b"k\x00\x01\x00\x00\x00" + _INFLATES_TO_A_MEBIBYTE),
            id="iTXt-compressed",
        ),
    ],
)
def test_compressed_png_chunks_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch, chunk: bytes
) -> None:
    """Pillow inflates each, up to 1 MiB, at open: the review's 254 iCCP or
    empty-key zTXt bombs were accepted in 0.57 s."""
    cap = MAX_PNG_COMPRESSED_CHUNKS_BEFORE_IMAGE_DATA
    assert sniff_image(_png_with_chunks_before_idat(chunk * cap)).frames == 1
    _forbid_pillow(monkeypatch)
    for count in (cap + 1, 254):
        refused = _refused(_png_with_chunks_before_idat(chunk * count))
        assert refused == "image_too_many_compressed_chunks"


def test_uncompressed_international_text_is_not_counted() -> None:
    plain = _png_chunk(b"iTXt", b"k\x00\x00\x00\x00\x00" + b"text " * 1000)
    data = _png_with_chunks_before_idat(
        plain * (MAX_PNG_COMPRESSED_CHUNKS_BEFORE_IMAGE_DATA + 1)
    )
    assert sniff_image(data).frames == 1


def test_the_walk_joins_exif_segments_exactly_as_pillow_does(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The block walked is byte for byte the ``info["exif"]`` Pillow's open
    builds: the first segment whole, each later one past its header."""
    from app.services import image_sniff

    block = _tiff([(0x0112, 3, 1, b"\x00\x06\x00\x00")], bytes(range(256)) * 600)
    data = _jpeg_exif(block)
    assert data.count(b"Exif\x00\x00") == 3  # the premise: three segments
    walked: list[bytes] = []
    real = image_sniff._exif_directory

    def recording(raw: bytes) -> object:
        walked.append(raw)
        return real(raw)

    monkeypatch.setattr(image_sniff, "_exif_directory", recording)
    with Image.open(io.BytesIO(data)) as image:
        joined = image.info["exif"]
    assert sniff_image(data).orientation == 6
    assert walked[0] == joined


def test_the_last_multi_picture_index_is_the_one_walked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pillow keeps the last APP2 ``MPF`` segment it meets."""
    benign = _segment(0xFFE2, b"MPF\x00" + _inline(3))
    rereading = _segment(0xFFE2, b"MPF\x00" + _reread(100, 400))
    _forbid_pillow(monkeypatch)
    assert _refused(_jpeg_with(benign + rereading)) == "image_mp_index_values_reread"


def _reread_le(entries: int, size: int) -> bytes:
    """:func:`_reread` in little-endian byte order, under a classic header —
    whose last two header bytes a test may replace."""
    at = _tail_at(entries)
    rows = b"".join(
        struct.pack("<HHLL", 0x9000 + i, 7, size, at) for i in range(entries)
    )
    body = struct.pack("<H", entries) + rows + b"\x00" * 4
    return b"II\x2a\x00" + struct.pack("<L", 8) + body + b"\x00" * size


@pytest.mark.parametrize(
    "block",
    [
        pytest.param(b"II\x2b\x00" + _reread_le(100, 400)[4:], id="bigtiff"),
        pytest.param(b"XX\x2a\x00" + _reread_le(100, 400)[4:], id="not-a-tiff-header"),
        pytest.param(
            b"MM\x00\x2a" + struct.pack(">L", 10**6) + _reread(100, 400)[8:],
            id="directory-past-the-block",
        ),
    ],
)
def test_a_directory_pillow_never_reads_is_not_walked(block: bytes) -> None:
    """Pillow raises on such a header, or finds no directory, and reads no
    entry — so the rereading entries after it cost nothing and are no
    refusal (the image itself reads fine). The same bytes under a header
    Pillow does read are refused — so it is the header that spares them."""
    for classic in (_reread(100, 400), _reread_le(100, 400)):
        assert _refused(_jpeg_exif(classic)) == "image_exif_values_reread"
    with (
        pytest.raises((SyntaxError, struct.error))
        if block[:2] != b"MM"
        else contextlib.nullcontext()
    ):
        Image.Exif().load(block)
    assert sniff_image(_jpeg_exif(block)).frames == 1
    assert (
        sniff_image(
            _png_with_chunks_before_idat(_png_chunk(b"eXIf", block))
        ).orientation
        is None
    )


# ── an AVIF's EXIF: Pillow's open may re-encode all of it ────────────────


def _sub_directory_exif(
    kind: int = 4, count: int = 1, tag: int = 0x8769, interop: bool = False
) -> bytes:
    """An EXIF block whose IFD0 points (``tag``, an entry of ``kind`` and
    ``count``) at a directory of 100 entries rereading one 400-byte value —
    or, with ``interop``, at an Exif directory pointing at such a one."""
    sub_at = 64
    rows = b"".join(
        struct.pack(">HHLL", 0x9000 + i, 7, 400, sub_at + 2 + 1200 + 4)
        for i in range(100)
    )
    rereading = struct.pack(">H", 100) + rows + b"\x00" * 4 + b"\x00" * 400
    if interop:
        exif_at, sub_at = sub_at, sub_at + 32
        rows = b"".join(
            struct.pack(">HHLL", 0x9000 + i, 7, 400, sub_at + 2 + 1200 + 4)
            for i in range(100)
        )
        rereading = struct.pack(">H", 100) + rows + b"\x00" * 4 + b"\x00" * 400
        exif_directory = struct.pack(">HHHLL", 1, 0xA005, 4, 1, sub_at) + b"\x00" * 4
        target = exif_at
    else:
        exif_directory = b""
        target = sub_at
    width = {3: 2, 4: 4, 13: 4, 16: 8, 5: 8}[kind]
    if count * width <= 4:
        value = struct.pack(">H" if kind == 3 else ">L", target).ljust(4, b"\x00")
        pool = b""
    else:  # the value lies out of line, at offset 32
        value = struct.pack(">L", 32)
        first = struct.pack(">Q" if kind == 16 else ">L", target)
        pool = first.ljust(width * count, b"\x00")
    ifd0 = struct.pack(">H", 1) + struct.pack(">HHL", tag, kind, count) + value
    block = b"MM\x00\x2a" + struct.pack(">L", 8) + ifd0 + b"\x00" * 4
    block = block.ljust(32, b"\x00") + pool
    block = block.ljust(exif_at if interop else sub_at, b"\x00")
    if interop:
        block = (block + exif_directory).ljust(sub_at, b"\x00")
    return block + rereading


@pytest.mark.parametrize(
    "block",
    [
        pytest.param(_sub_directory_exif(), id="exif-directory"),
        pytest.param(_sub_directory_exif(tag=0x8825), id="gps-directory"),
        pytest.param(_sub_directory_exif(interop=True), id="interop-directory"),
        pytest.param(_sub_directory_exif(kind=3), id="pointer-as-short"),
        pytest.param(_sub_directory_exif(kind=13), id="pointer-as-ifd"),
        pytest.param(_sub_directory_exif(kind=16), id="pointer-as-long8"),
        pytest.param(_sub_directory_exif(count=2), id="pointer-of-two-longs"),
    ],
)
def test_an_avif_exif_directory_pillows_reencoder_loads_is_walked(
    monkeypatch: pytest.MonkeyPatch, block: bytes
) -> None:
    """Pillow's re-encoder loads the Exif, GPS and Interoperability
    directories (``get_ifd``) and decodes every value: each is walked, before
    Pillow's open, under the same read budget."""
    pillows = Image.Exif()
    pillows.load(block)
    loaded: list[int] = []
    real_load = TiffImagePlugin.ImageFileDirectory_v2.load

    def counting(self: TiffImagePlugin.ImageFileDirectory_v2, fp: object) -> None:
        loaded.append(1)
        real_load(self, fp)  # type: ignore[arg-type]

    monkeypatch.setattr(TiffImagePlugin.ImageFileDirectory_v2, "load", counting)
    pillows.tobytes()
    assert loaded  # the premise: the re-encode loads a directory past IFD0
    monkeypatch.undo()
    data = encode("AVIF", (8, 8), exif=block)
    _forbid_pillow(monkeypatch)
    assert _refused(data) == "image_exif_values_reread"


def test_the_first_of_two_directory_pointers_is_the_one_walked(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pillow 13 keeps the first entry of a repeated tag, so a harmless second
    pointer does not hide the directory the first one names."""
    at = 8 + 2 + 2 * 12 + 4
    rows = b"".join(
        struct.pack(">HHLL", 0x9000 + i, 7, 400, at + 2 + 1200 + 4) for i in range(100)
    )
    rereading = struct.pack(">H", 100) + rows + b"\x00" * 404
    block = _tiff([(0x8769, 4, 1, at), (0x8769, 4, 1, 10**6)], rereading)
    pillows = Image.Exif()
    pillows.load(block)
    assert pillows[0x8769] == at  # the premise
    data = encode("AVIF", (8, 8), exif=block)
    _forbid_pillow(monkeypatch)
    assert _refused(data) == "image_exif_values_reread"


def test_a_pointer_pillow_reads_no_offset_from_is_not_followed() -> None:
    """A RATIONAL is no offset to Pillow (its ``get_ifd`` finds nothing), so
    the rereading directory behind it is never loaded."""
    block = _sub_directory_exif(kind=5)
    pillows = Image.Exif()
    pillows.load(block)
    assert pillows.get_ifd(0x8769) == {}
    assert sniff_image(encode("AVIF", (8, 8), exif=block)).frames == 1


def test_an_avif_read_budget_is_shared_across_its_directories(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """IFD0 reads 60 % of the block and the Exif directory the same 60 %:
    each alone fits; together they read a byte twice."""
    size = 600
    ifd0_at, sub_at = 8, 64
    values_at = sub_at + 2 + 12 + 4
    ifd0 = struct.pack(">H", 2)
    ifd0 += struct.pack(">HHLL", 0x010E, 7, size, values_at)
    ifd0 += struct.pack(">HHLL", 0x8769, 4, 1, sub_at) + b"\x00" * 4
    sub = struct.pack(">H", 1) + struct.pack(">HHLL", 0x9286, 7, size, values_at)
    block = (b"MM\x00\x2a" + struct.pack(">L", ifd0_at) + ifd0).ljust(sub_at, b"\x00")
    block += sub + b"\x00" * 4 + b"\x00" * size
    block = block.ljust(1000, b"\x00")
    assert 2 * size > len(block) > size  # the premise
    _forbid_pillow(monkeypatch)
    assert _refused(encode("AVIF", (8, 8), exif=block)) == "image_exif_values_reread"


def test_an_avif_exif_block_up_to_the_cap_is_accepted_and_one_byte_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Pillow's re-encode joins every value by ``+=``; a 25 MiB block took
    its open 0.5 s. (A block with no orientation tag is stored as given:
    Pillow's AVIF encoder re-encodes only one that carries an orientation.)"""
    from app.services.image_sniff import _avif_exif

    def avif(size: int) -> bytes:
        block = _tiff([(0x9286, 7, size, _tail_at(1))], b"\x00" * size)
        block = block.ljust(MAX_AVIF_EXIF_BYTES, b"\x00")
        return encode("AVIF", (8, 8), exif=block)

    at_cap = avif(1000)
    assert len(_avif_exif(at_cap)) == MAX_AVIF_EXIF_BYTES  # the premise
    assert sniff_image(at_cap).frames == 1
    over = encode("AVIF", (8, 8), exif=bytes(_avif_exif(at_cap)) + b"\x00")
    _forbid_pillow(monkeypatch)
    assert _refused(over) == "image_avif_exif_too_large"


# ── an AVIF's container: libavif parses it, twice, before any pixel ──────


def _box(
    kind: bytes, body: bytes, *, large: bool = False, to_end: bool = False
) -> bytes:
    """An ISO-BMFF box: a 32-bit size, or 1 and a 64-bit ``largesize``
    (``large``), or 0 — to the end of the file (``to_end``)."""
    if to_end:
        return struct.pack(">I4s", 0, kind) + body
    if large:
        return struct.pack(">I4sQ", 1, kind, 16 + len(body)) + body
    return struct.pack(">I4s", 8 + len(body), kind) + body


def _full_box(
    kind: bytes, version: int, flags: int, body: bytes, **header: bool
) -> bytes:
    return _box(kind, bytes([version]) + flags.to_bytes(3, "big") + body, **header)


def _child_boxes(data: bytes, start: int, end: int) -> dict[bytes, tuple[int, int]]:
    """The first box of each type in ``data[start:end]``: ``(start, end)``."""
    found: dict[bytes, tuple[int, int]] = {}
    while start < end:
        size, kind = struct.unpack_from(">I4s", data, start)
        found.setdefault(kind, (start, start + size))
        start += size
    return found


def _avif_parts() -> tuple[bytes, list[bytes], bytes]:
    """A Pillow-written 8×8 AVIF's ``ftyp`` box, item properties and AV1
    payload — what :func:`_avif` builds every container around."""
    data = encode("AVIF", (8, 8))
    top = _child_boxes(data, 0, len(data))
    meta = _child_boxes(data, top[b"meta"][0] + 12, top[b"meta"][1])
    ipco_at, ipco_end = _child_boxes(data, meta[b"iprp"][0] + 8, meta[b"iprp"][1])[
        b"ipco"
    ]
    properties = []
    at = ipco_at + 8
    while at < ipco_end:
        (size,) = struct.unpack_from(">I", data, at)
        properties.append(data[at : at + size])
        at += size
    mdat_at, mdat_end = top[b"mdat"]
    ftyp = data[top[b"ftyp"][0] : top[b"ftyp"][1]]
    return ftyp, properties, data[mdat_at + 8 : mdat_end]


def _avif(
    *,
    items: int = 1,
    extents: int = 1,
    associations: int = 0,
    opaque_payload: int = 0,
    extra_properties: int = 0,
    references: int = 0,
    wide: bool = False,
    seven_bit: bool = False,
    brands: Sequence[bytes] = (),
    top_level: bytes = b"",
    meta_children: bytes = b"",
    shared_extent: int = 0,
    unlisted: str = "",
    duplicate_in: str = "",
    after: bytes = b"",
    large_meta: bool = False,
    meta_last: bool = False,
    index_size: int = 0,
    only_iinf: bool = False,
) -> bytes:
    """A still AVIF libavif accepts, built around :func:`_avif_parts`: item 1
    is the AV1 image; items 2..``items`` are opaque ``zzzz`` items of
    ``extents`` one-byte extents each, each with ``associations``
    associations to one opaque property of ``opaque_payload`` bytes, and
    ``references`` ``cdsc`` reference boxes from them to item 1.

    ``wide`` writes every item ID in 32 bits (``iinf`` 1, ``infe`` 3,
    ``iloc`` 2, ``ipma`` 1, ``iref`` 1), from 0x10000; ``seven_bit`` writes
    ``ipma``'s property indices in 7 bits. ``unlisted`` names one item no
    ``infe`` names in that box (``iloc``, ``ipma``, ``iref-from`` or
    ``iref-dimg``); ``duplicate_in`` repeats item 1's entry in that box
    (``iinf``, ``iloc`` or ``ipma``). ``shared_extent`` adds an item whose
    one extent covers the file's first bytes. ``brands`` replaces the
    compatible brands (``avif`` stays the major brand); ``top_level`` goes
    between ``ftyp`` and ``meta``, ``meta_children`` inside ``meta``, and
    ``after`` past ``mdat``. ``large_meta`` writes ``meta``'s size as a
    ``largesize``; ``meta_last`` puts it after ``mdat``, with size 0.
    ``index_size`` writes each extent's item reference index in that many
    bytes; ``only_iinf`` names items 2.. in ``iinf`` alone."""
    ftyp, properties, av1 = _avif_parts()
    if brands:
        ftyp = _box(b"ftyp", b"avif\x00\x00\x00\x00" + b"".join(brands))
    base = 0x10000 if wide else 0
    primary = base + 1
    extra = [base + i for i in range(2, items + 1)]
    shared = base + items + 1 if shared_extent else None
    stray = base + items + 2
    id_format = ">I" if wide else ">H"

    def item_id(value: int) -> bytes:
        return struct.pack(id_format, value)

    opaque = _box(b"zzzz", b"\x00" * opaque_payload)
    ipco = _box(
        b"ipco", b"".join(properties) + opaque + _box(b"zzzz", b"") * extra_properties
    )
    opaque_index = len(properties) + 1
    essential = 0x80 if seven_bit else 0x8000
    index_format = ">B" if seven_bit else ">H"
    rows = []
    located = [] if only_iinf else extra
    ipma_ids = [primary] + located + ([shared] if shared else [])
    if duplicate_in == "ipma":
        ipma_ids.append(primary)
    if unlisted == "ipma":
        ipma_ids.append(stray)
    for entry in ipma_ids:
        if entry == primary:
            indices = [essential | i for i in range(1, len(properties) + 1)]
        elif entry in extra:
            indices = [opaque_index] * associations
        else:
            indices = []
        rows.append(
            item_id(entry)
            + bytes([len(indices)])
            + b"".join(struct.pack(index_format, i) for i in indices)
        )
    ipma = _full_box(
        b"ipma",
        1 if wide else 0,
        0 if seven_bit else 1,
        struct.pack(">I", len(rows)) + b"".join(rows),
    )
    iprp = _box(b"iprp", ipco + ipma)

    def infe(entry: int, kind: bytes) -> bytes:
        if wide:
            return _full_box(
                b"infe", 3, 0, struct.pack(">IH4s", entry, 0, kind) + b"\x00"
            )
        return _full_box(b"infe", 2, 0, struct.pack(">HH4s", entry, 0, kind) + b"\x00")

    infes = [infe(primary, b"av01")] + [infe(i, b"zzzz") for i in extra]
    if shared:
        infes.append(infe(shared, b"zzzz"))
    if duplicate_in == "iinf":
        infes.append(infe(primary, b"av01"))
    count_format = ">I" if wide else ">H"
    iinf = _full_box(
        b"iinf",
        1 if wide else 0,
        0,
        struct.pack(count_format, len(infes)) + b"".join(infes),
    )
    reference_boxes = [
        _box(
            b"cdsc",
            item_id(extra[k % len(extra)]) + struct.pack(">H", 1) + item_id(primary),
        )
        for k in range(references)
    ]
    if unlisted == "iref-from":
        reference_boxes.append(
            _box(b"cdsc", item_id(stray) + struct.pack(">H", 1) + item_id(primary))
        )
    if unlisted == "iref-dimg":
        reference_boxes.append(
            _box(b"dimg", item_id(extra[0]) + struct.pack(">H", 1) + item_id(stray))
        )
    iref = (
        _full_box(b"iref", 1 if wide else 0, 0, b"".join(reference_boxes))
        if reference_boxes
        else b""
    )
    hdlr = _full_box(b"hdlr", 0, 0, b"\x00" * 4 + b"pict" + b"\x00" * 13)
    pitm = _full_box(b"pitm", 1 if wide else 0, 0, item_id(primary))

    def iloc(data_at: int) -> bytes:
        rows = []
        at = data_at

        def row(entry: int, spans: list[tuple[int, int]]) -> bytes:
            fields = item_id(entry) + b"\x00\x00" + struct.pack(">HH", 0, len(spans))
            index = b"\x00" * index_size
            return fields + b"".join(index + struct.pack(">II", o, n) for o, n in spans)

        rows.append(row(primary, [(at, len(av1))]))
        at += len(av1)
        for entry in located:
            rows.append(row(entry, [(at + k, 1) for k in range(extents)]))
            at += extents
        if shared:
            rows.append(row(shared, [(0, shared_extent)]))
        if duplicate_in == "iloc":
            rows.append(row(primary, [(data_at, len(av1))]))
        if unlisted == "iloc":
            rows.append(row(stray, []))
        return _full_box(
            b"iloc",
            2 if wide else 1,
            0,
            bytes([0x44, index_size])
            + struct.pack(count_format, len(rows))
            + b"".join(rows),
        )

    mdat_body = av1 + b"\x01" * (extents * len(located))

    def meta(data_at: int) -> bytes:
        body = hdlr + pitm + iloc(data_at) + iinf + iref + iprp + meta_children
        return _full_box(b"meta", 0, 0, body, large=large_meta, to_end=meta_last)

    head = ftyp + top_level
    if meta_last:
        return head + _box(b"mdat", mdat_body) + after + meta(len(head) + 8)
    mdat_at = len(head) + len(meta(0)) + 8
    return head + meta(mdat_at) + _box(b"mdat", mdat_body) + after


def _meta_body_length(data: bytes) -> int:
    """The length of the body of ``data``'s top-level ``meta`` box, past
    its header (a 32-bit size, a ``largesize``, or 0: to the end)."""
    at = 0
    while True:
        size, kind = struct.unpack_from(">I4s", data, at)
        header = 8
        if size == 1:
            (size,) = struct.unpack_from(">Q", data, at + 8)
            header = 16
        elif size == 0:
            size = len(data) - at
        if kind == b"meta":
            return int(size) - header
        at += size


def _forbid_libavif(monkeypatch: pytest.MonkeyPatch) -> None:
    """Fail the test if libavif parses the file — through this module's EXIF
    read or Pillow's open — before the walk refused it."""

    def parsed(*args: object, **kwargs: object) -> object:
        raise AssertionError("libavif parsed the file before the walk refused it")

    monkeypatch.setattr(AvifImagePlugin._avif, "AvifDecoder", parsed)
    _forbid_pillow(monkeypatch)


def test_the_avif_builder_is_accepted_as_written() -> None:
    """The premise of every test below: the built files are AVIFs libavif
    and Pillow accept, in every field width."""
    for data in (
        _avif(),
        _avif(items=3, extents=2, associations=2, opaque_payload=8, references=2),
        _avif(items=3, wide=True, references=2),
        _avif(items=3, associations=1, seven_bit=True),
        _avif(large_meta=True),
        _avif(meta_last=True),
    ):
        with Image.open(io.BytesIO(data), formats=["AVIF"]) as image:
            assert image.size == (8, 8)
        assert sniff_image(data).format == AVIF


@pytest.mark.parametrize(
    ("data", "code"),
    [
        pytest.param(
            lambda: _avif(items=20_000),
            "image_avif_too_many_items",
            id="20000-items",
        ),
        pytest.param(
            lambda: _avif(extra_properties=400_000),
            "image_avif_meta_too_large",
            id="400000-empty-properties",
        ),
        pytest.param(
            lambda: _avif(extra_properties=MAX_AVIF_PROPERTIES),
            "image_avif_too_many_properties",
            id="empty-properties-past-the-cap",
        ),
        pytest.param(
            lambda: _avif(top_level=_box(b"free", b"") * 100_000),
            "image_avif_too_many_boxes",
            id="top-level-boxes",
        ),
        pytest.param(
            lambda: _avif(meta_children=_grpl(226_000)),
            "image_avif_too_many_grouped_entities",
            id="altr-group-of-226000",
        ),
    ],
)
def test_the_reviews_avif_container_floods_are_refused_before_libavif(
    monkeypatch: pytest.MonkeyPatch, data: object, code: str
) -> None:
    """The review's measurements: 80 000 ``infe`` items in 1.8 MB were
    accepted in 11.3 s (libavif's item lookup is quadratic); 3.27 million
    empty properties took 567 MB; 4095 ``sato`` items against one 226 000-ID
    ``altr`` group, 0.83 s (libavif scans the group once per ``sato`` item).
    Refused before libavif parses a byte."""
    assert callable(data)
    built = data()
    _forbid_libavif(monkeypatch)
    assert _refused(built) == code


def _at_cap_and_one_past(
    monkeypatch: pytest.MonkeyPatch,
    at_cap: bytes,
    past: bytes,
    code: str,
) -> None:
    assert sniff_image(at_cap).format == AVIF
    _forbid_libavif(monkeypatch)
    assert _refused(past) == code


@pytest.mark.parametrize("wide", [False, True], ids=["16-bit-ids", "32-bit-ids"])
def test_items_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch, wide: bool
) -> None:
    """Every ``infe`` entry is a linear search of the items so far: 4096
    items, in either ID width, and one more is refused."""
    _at_cap_and_one_past(
        monkeypatch,
        _avif(items=MAX_AVIF_ITEMS, wide=wide),
        _avif(items=MAX_AVIF_ITEMS + 1, wide=wide),
        "image_avif_too_many_items",
    )


@pytest.mark.parametrize("wide", [False, True], ids=["iinf-0-infe-2", "iinf-1-infe-3"])
def test_items_only_iinf_names_are_counted_in_either_field_width(
    monkeypatch: pytest.MonkeyPatch, wide: bool
) -> None:
    """``iinf`` alone creates every item it names: its count is 16 bits at
    version 0 and 32 at 1, an ``infe``'s item ID 16 bits at version 2 and 32
    at 3."""
    _at_cap_and_one_past(
        monkeypatch,
        _avif(items=MAX_AVIF_ITEMS, wide=wide, only_iinf=True),
        _avif(items=MAX_AVIF_ITEMS + 1, wide=wide, only_iinf=True),
        "image_avif_too_many_items",
    )


def test_an_extents_reference_index_is_read_past(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``iloc`` versions 1 and 2 may write each extent's item reference
    index (``index_size`` bytes) before its offset and length."""
    plain = _avif(shared_extent=1, index_size=4)
    room = len(plain) - len(_avif_parts()[2])
    _at_cap_and_one_past(
        monkeypatch,
        _avif(shared_extent=room, index_size=4),
        _avif(shared_extent=room + 1, index_size=4),
        "image_avif_item_data_reread",
    )


@pytest.mark.parametrize("box", ["iloc", "ipma", "iref-from", "iref-dimg"])
def test_an_item_only_another_box_names_is_counted(
    monkeypatch: pytest.MonkeyPatch, box: str
) -> None:
    """libavif creates an item for an ID it first meets in ``iloc``,
    ``ipma`` or a reference (the item it is from, or a ``dimg`` target).
    Items 2.. are named in ``iinf`` alone, so that box holds the one entry
    past the cap and no box holds more than MAX_AVIF_ITEMS entries."""
    data = _avif(items=MAX_AVIF_ITEMS, unlisted=box, references=1, only_iinf=True)
    _forbid_libavif(monkeypatch)
    assert _refused(data) == "image_avif_too_many_items"


@pytest.mark.parametrize("box", ["iinf", "iloc", "ipma"])
def test_entries_past_the_cap_are_refused_even_naming_known_items(
    monkeypatch: pytest.MonkeyPatch, box: str
) -> None:
    """Each entry is a search, whether its item is new or not."""
    _forbid_libavif(monkeypatch)
    assert (
        _refused(_avif(items=MAX_AVIF_ITEMS, duplicate_in=box))
        == "image_avif_too_many_items"
    )


def test_extents_up_to_the_cap_are_accepted_and_past_it_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``iloc`` can give an item 65 535 extents of zero bytes; libavif
    allocates each. The primary item and the shared item have one each, and
    one item more is three extents more."""
    per_item = 3
    items = (MAX_AVIF_EXTENTS - 2) // per_item + 1
    assert (items - 1) * per_item + 2 == MAX_AVIF_EXTENTS  # the premise
    _at_cap_and_one_past(
        monkeypatch,
        _avif(items=items, extents=per_item, shared_extent=1),
        _avif(items=items + 1, extents=per_item, shared_extent=1),
        "image_avif_too_many_extents",
    )


def test_item_data_up_to_the_file_is_accepted_and_one_byte_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """libavif joins an item's extents into one buffer: items stored apart
    fit in the file side by side, so their extents add up to at most its
    length."""
    plain = _avif(shared_extent=1)
    room = len(plain) - len(_avif_parts()[2])  # the AV1 item's extent counts too
    at_cap = _avif(shared_extent=room)
    assert len(at_cap) == len(plain)  # the premise: the length is fixed
    _at_cap_and_one_past(
        monkeypatch,
        at_cap,
        _avif(shared_extent=room + 1),
        "image_avif_item_data_reread",
    )


def test_properties_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each property is a ~170-byte record; the built file has the AV1
    image's properties and one opaque property besides the padding."""
    present = len(_avif_parts()[1]) + 1
    _at_cap_and_one_past(
        monkeypatch,
        _avif(extra_properties=MAX_AVIF_PROPERTIES - present),
        _avif(extra_properties=MAX_AVIF_PROPERTIES - present + 1),
        "image_avif_too_many_properties",
    )


@pytest.mark.parametrize("seven_bit", [False, True], ids=["15-bit", "7-bit"])
def test_associations_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch, seven_bit: bool
) -> None:
    """Each association copies a property record. The primary item makes
    one per AV1 property."""
    primary = len(_avif_parts()[1])
    per_item = 255
    items = (MAX_AVIF_ASSOCIATIONS - primary) // per_item + 1
    at_cap = MAX_AVIF_ASSOCIATIONS - primary - (items - 1) * per_item

    def build(last: int) -> bytes:
        data = _avif(items=items + 1, associations=per_item, seven_bit=seven_bit)
        # the last item's associations: shorten its entry to ``last``
        return _shorten_last_ipma_entry(data, per_item, last, seven_bit)

    _at_cap_and_one_past(
        monkeypatch,
        build(at_cap),
        build(at_cap + 1),
        "image_avif_too_many_associations",
    )


def _shorten_last_ipma_entry(
    data: bytes, had: int, keep: int, seven_bit: bool
) -> bytes:
    """``data`` with its last ``ipma`` entry's association count cut from
    ``had`` to ``keep`` — and every enclosing size and later offset fixed."""
    width = 1 if seven_bit else 2
    cut = (had - keep) * width
    ipma = data.index(b"ipma") - 4
    (ipma_size,) = struct.unpack_from(">I", data, ipma)
    end = ipma + ipma_size
    count_at = end - had * width - 1
    assert data[count_at] == had  # the premise: the last entry is where expected
    out = bytearray(
        data[:count_at] + bytes([keep]) + data[count_at + 1 : end - cut] + data[end:]
    )
    for kind in (b"ipma", b"iprp", b"meta"):
        at = bytes(out).index(kind) - 4
        (size,) = struct.unpack_from(">I", out, at)
        struct.pack_into(">I", out, at, size - cut)
    # every iloc offset into mdat moved back by ``cut``
    iloc = bytes(out).index(b"iloc") - 4
    (iloc_size,) = struct.unpack_from(">I", out, iloc)
    mdat = bytes(out).index(b"mdat") - 4
    old_mdat = mdat + cut
    pos = iloc + 8 + 4 + 2 + 2  # header, version/flags, sizes, count
    while pos < iloc + iloc_size:
        pos += 2 + 2 + 2  # id, construction method, data reference
        (extents,) = struct.unpack_from(">H", out, pos)
        pos += 2
        for _ in range(extents):
            (offset,) = struct.unpack_from(">I", out, pos)
            if offset >= old_mdat:
                struct.pack_into(">I", out, pos, offset - cut)
            pos += 8
    return bytes(out)


def test_copied_property_data_up_to_the_cap_is_accepted_and_one_byte_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An association with an opaque property copies its payload: 4096
    associations with one 256 KiB property would copy 1 GiB from a file
    that holds it once."""
    payload = MAX_AVIF_META_BYTES // 4
    _at_cap_and_one_past(
        monkeypatch,
        _avif(items=2, associations=4, opaque_payload=payload),
        _avif(items=2, associations=4, opaque_payload=payload + 1),
        "image_avif_property_data_recopied",
    )


def test_references_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each reference box is a search for the item it is from, and each
    item it lists counts too: a ``cdsc`` box listing one is two."""
    boxes = MAX_AVIF_REFERENCES // 2
    _at_cap_and_one_past(
        monkeypatch,
        _avif(items=3, references=boxes),
        _avif(items=3, references=boxes + 1),
        "image_avif_too_many_references",
    )


def _grpl(*groups: int, first_spans_the_rest: bool = False) -> bytes:
    """A ``grpl`` box of ``altr`` groups listing that many entity IDs each.
    ``first_spans_the_rest`` declares the first group's size as the whole
    ``grpl`` body: libavif reads the next group on from where the first
    one's IDs end all the same."""
    bodies = [
        b"\x00" * 4
        + struct.pack(">II", 0x7FFF0000 + n, count)
        + b"".join(struct.pack(">I", 0x10000000 + k) for k in range(count))
        for n, count in enumerate(groups)
    ]
    boxes = [_box(b"altr", body) for body in bodies]
    if first_spans_the_rest and boxes:
        span = sum(len(b) for b in boxes)
        boxes[0] = struct.pack(">I4s", span, b"altr") + bodies[0]
    return _box(b"grpl", b"".join(boxes))


@pytest.mark.parametrize(
    "split",
    [
        pytest.param((MAX_AVIF_GROUPED_ENTITIES,), id="one-group"),
        pytest.param((MAX_AVIF_GROUPED_ENTITIES - 1, 1), id="two-groups"),
    ],
)
def test_grouped_entities_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch, split: tuple[int, ...]
) -> None:
    """libavif scans every ``altr`` group's IDs once per ``sato`` item: the
    IDs over every group count, and one more than the cap is refused —
    in a second group as in the first."""
    past = (*split[:-1], split[-1] + 1)
    _at_cap_and_one_past(
        monkeypatch,
        _avif(meta_children=_grpl(*split)),
        _avif(meta_children=_grpl(*past)),
        "image_avif_too_many_grouped_entities",
    )


def test_entity_groups_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Each group is an allocated record libavif scans per ``sato`` item,
    however few IDs it lists."""
    groups = MAX_AVIF_BOXES_PER_CONTAINER
    _at_cap_and_one_past(
        monkeypatch,
        _avif(meta_children=_grpl(*[0] * groups)),
        _avif(meta_children=_grpl(*[0] * (groups + 1))),
        "image_avif_too_many_boxes",
    )


def test_an_entity_group_is_read_on_from_where_its_ids_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A group whose declared size covers the groups after it does not hide
    them: libavif reads each group's fields in turn, never skipping to the
    declared end."""
    _at_cap_and_one_past(
        monkeypatch,
        _avif(
            meta_children=_grpl(0, MAX_AVIF_GROUPED_ENTITIES, first_spans_the_rest=True)
        ),
        _avif(
            meta_children=_grpl(
                0, MAX_AVIF_GROUPED_ENTITIES + 1, first_spans_the_rest=True
            )
        ),
        "image_avif_too_many_grouped_entities",
    )


def test_brands_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A 25 MiB ``ftyp`` box is 6.5 million brands, read on every look."""
    brands = [b"avif", b"mif1", b"miaf"]
    padding = [b"zzzz"] * (MAX_AVIF_BRANDS - len(brands))
    _at_cap_and_one_past(
        monkeypatch,
        _avif(brands=brands + padding),
        _avif(brands=brands + padding + [b"zzzz"]),
        "image_avif_too_many_brands",
    )


def test_a_brand_past_the_cap_does_not_make_a_file_an_avif() -> None:
    """Only the first MAX_AVIF_BRANDS compatible brands are read."""
    late = _avif(brands=[b"zzzz"] * MAX_AVIF_BRANDS + [b"avif"])
    late = late[:8] + b"mif1" + late[12:]  # no longer the major brand
    assert format_from_signature(late) is None
    early = late[:16] + b"avif" + late[20:]
    assert format_from_signature(early) == AVIF


def test_top_level_boxes_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``ftyp``, then the padding, then ``meta``: the walk counts each."""
    padding = MAX_AVIF_BOXES_PER_CONTAINER - 2
    _at_cap_and_one_past(
        monkeypatch,
        _avif(top_level=_box(b"free", b"") * padding),
        _avif(top_level=_box(b"free", b"") * (padding + 1)),
        "image_avif_too_many_boxes",
    )


def test_boxes_after_what_libavif_reads_are_not_walked() -> None:
    """libavif stops at the top level once its brands' boxes are parsed;
    so does the walk — boxes after them are never read."""
    data = _avif(after=_box(b"free", b"") * (2 * MAX_AVIF_BOXES_PER_CONTAINER))
    assert sniff_image(data).format == AVIF


def test_a_tone_map_brand_walks_on_until_its_item() -> None:
    """With the ``tmap`` brand, libavif reads on past ``meta`` until an item
    of type ``tmap``: so does the walk, and boxes it meets count."""
    brands = [b"avif", b"mif1", b"miaf", b"tmap"]
    data = _avif(brands=brands, after=_box(b"free", b"") * MAX_AVIF_BOXES_PER_CONTAINER)
    assert _refused(data) == "image_avif_too_many_boxes"


def test_boxes_in_a_meta_box_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The built ``meta`` holds hdlr, pitm, iloc, iinf and iprp."""
    padding = MAX_AVIF_BOXES_PER_CONTAINER - 5
    _at_cap_and_one_past(
        monkeypatch,
        _avif(meta_children=_box(b"free", b"") * padding),
        _avif(meta_children=_box(b"free", b"") * (padding + 1)),
        "image_avif_too_many_boxes",
    )


@pytest.mark.parametrize(
    ("large", "last"),
    [(False, False), (True, False), (False, True)],
    ids=["32-bit-size", "largesize", "size-0-to-the-end"],
)
def test_a_meta_box_up_to_the_cap_is_accepted_and_one_byte_more_is_refused(
    monkeypatch: pytest.MonkeyPatch, large: bool, last: bool
) -> None:
    """The ``meta`` box's body, however its size is written."""

    def built(padding: bytes) -> bytes:
        return _avif(meta_children=padding, large_meta=large, meta_last=last)

    room = MAX_AVIF_META_BYTES - _meta_body_length(built(b"")) - 8
    _at_cap_and_one_past(
        monkeypatch,
        built(_box(b"free", b"\x00" * room)),
        built(_box(b"free", b"\x00" * (room + 1))),
        "image_avif_meta_too_large",
    )


# ── an AVIF image sequence: libavif parses its tracks too ────────────────


def _avif_sequence(
    *,
    tracks: int = 1,
    chunks: int = 4,
    per_chunk: int = 1,
    constant_size: bool = False,
    descriptions: int = 1,
    description_properties: int = 0,
    tables: dict[bytes, int] | None = None,
    stbl_padding: int = 0,
    moov_padding: int = 0,
) -> bytes:
    """An image sequence rebuilt from a Pillow-written one: ``tracks``
    copies of its track, each sample table with ``chunks`` chunks of
    ``per_chunk`` samples (every sample frame 0's bytes; sizes listed per
    sample, or one ``constant_size``), ``descriptions`` AV1 sample entries
    with ``description_properties`` more empty properties each, ``tables``
    overriding the entry count of a table, ``stbl_padding`` empty boxes in
    the sample table and ``moov_padding`` bytes of free space in ``moov``."""
    frames = [Image.new("RGB", (16, 12), (i * 40, 90, 160)) for i in range(4)]
    buf = io.BytesIO()
    frames[0].save(buf, "AVIF", save_all=True, append_images=frames[1:], duration=50)
    data = buf.getvalue()
    top = _child_boxes(data, 0, len(data))
    movie = _child_boxes(data, top[b"moov"][0] + 8, top[b"moov"][1])
    track = _child_boxes(data, movie[b"trak"][0] + 8, movie[b"trak"][1])
    media = _child_boxes(data, track[b"mdia"][0] + 8, track[b"mdia"][1])
    information = _child_boxes(data, media[b"minf"][0] + 8, media[b"minf"][1])
    table = _child_boxes(data, information[b"stbl"][0] + 8, information[b"stbl"][1])

    def raw(where: dict[bytes, tuple[int, int]], kind: bytes) -> bytes:
        return data[where[kind][0] : where[kind][1]]

    stsd_at, stsd_end = table[b"stsd"]
    entry = data[stsd_at + 16 : stsd_end]
    if description_properties:
        entry += _box(b"zzzz", b"") * description_properties
        entry = struct.pack(">I", len(entry)) + entry[4:]
    first_frame = struct.unpack_from(">I", data, table[b"stco"][0] + 16)[0]
    frame_size = struct.unpack_from(">I", data, table[b"stsz"][0] + 20)[0]
    samples = chunks * per_chunk
    counts = {b"stco": chunks, b"stsc": chunks, b"stsz": samples, b"stts": chunks}
    counts[b"stss"] = chunks
    counts.update(tables or {})

    def build(frame_at: int) -> bytes:
        stsd = _full_box(
            b"stsd", 0, 0, struct.pack(">I", descriptions) + entry * descriptions
        )
        stts = _full_box(
            b"stts",
            0,
            0,
            struct.pack(">I", counts[b"stts"])
            + struct.pack(">II", per_chunk, 50) * counts[b"stts"],
        )
        stsc = _full_box(
            b"stsc",
            0,
            0,
            struct.pack(">I", counts[b"stsc"])
            + b"".join(
                struct.pack(">III", i + 1, per_chunk, 1) for i in range(counts[b"stsc"])
            ),
        )
        if constant_size:
            stsz = _full_box(b"stsz", 0, 0, struct.pack(">II", frame_size, samples))
        else:
            stsz = _full_box(
                b"stsz",
                0,
                0,
                struct.pack(">II", 0, counts[b"stsz"])
                + struct.pack(">I", frame_size) * counts[b"stsz"],
            )
        stco = _full_box(
            b"stco",
            0,
            0,
            struct.pack(">I", counts[b"stco"])
            + struct.pack(">I", frame_at) * counts[b"stco"],
        )
        stss = _full_box(
            b"stss",
            0,
            0,
            struct.pack(">I", counts[b"stss"])
            + b"".join(
                struct.pack(">I", 1 + i * per_chunk) for i in range(counts[b"stss"])
            ),
        )
        sample_table = _box(
            b"stbl",
            stsd + stts + stsc + stsz + stco + stss + _box(b"free", b"") * stbl_padding,
        )
        info = _box(
            b"minf",
            raw(information, b"vmhd") + raw(information, b"dinf") + sample_table,
        )
        media_box = _box(b"mdia", raw(media, b"mdhd") + raw(media, b"hdlr") + info)
        track_box = _box(b"trak", raw(track, b"tkhd") + raw(track, b"edts") + media_box)
        free = _box(b"free", b"\x00" * moov_padding) if moov_padding else b""
        return _box(b"moov", raw(movie, b"mvhd") + track_box * tracks + free)

    head = raw(top, b"ftyp") + raw(top, b"meta")
    shift = len(head) + len(build(0)) - top[b"mdat"][0]
    meta = bytearray(raw(top, b"meta"))
    old = struct.pack(">I", top[b"mdat"][0] + 8)
    at = meta.index(old, meta.index(b"iloc"))
    meta[at : at + 4] = struct.pack(">I", top[b"mdat"][0] + 8 + shift)
    # room past the end for every sample, each frame 0's size from the last
    room = _box(b"free", b"\x00" * (samples * frame_size)) if constant_size else b""
    return (
        raw(top, b"ftyp")
        + bytes(meta)
        + build(first_frame + shift)
        + raw(top, b"mdat")
        + room
    )


def test_the_avif_sequence_builder_is_accepted_as_written() -> None:
    """The premise of the sequence tests: libavif and Pillow accept them."""
    for data in (
        _avif_sequence(),
        _avif_sequence(chunks=2, per_chunk=2, constant_size=True),
        _avif_sequence(tracks=2, descriptions=2, description_properties=2),
    ):
        with Image.open(io.BytesIO(data), formats=["AVIF"]) as image:
            assert getattr(image, "n_frames", 1) > 1
        assert sniff_image(data).frames > 1


def test_samples_up_to_the_frame_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """``stsc`` gives a chunk up to 2^32 samples in 12 bytes, and libavif
    allocates every one (2 million took it 0.16 s and 211 MB, twice per
    sniff): refused as the frames they are, before libavif counts them."""
    _at_cap_and_one_past(
        monkeypatch,
        _avif_sequence(chunks=2, per_chunk=MAX_FRAMES // 2, constant_size=True),
        _avif_sequence(chunks=1, per_chunk=MAX_FRAMES + 1, constant_size=True),
        "image_too_many_frames",
    )


def test_the_last_sample_to_chunk_run_naming_a_chunk_gives_its_samples(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """libavif reads a chunk's samples from the LAST run whose first chunk
    is at most it — a second ``stsc`` box appends runs to the first's."""
    data = _avif_sequence(chunks=1, per_chunk=1, constant_size=True)
    stsc = data.index(b"stsc") - 4
    (size,) = struct.unpack_from(">I", data, stsc)
    flood = _full_box(b"stsc", 0, 0, struct.pack(">IIII", 1, 1, MAX_FRAMES + 1, 1))
    # before the first box, its run is overridden by the first's: one sample
    assert sniff_image(_insert_in_sample_table(data, stsc, flood)).frames == 1
    patched = _insert_in_sample_table(data, stsc + size, flood)
    _forbid_libavif(monkeypatch)
    assert _refused(patched) == "image_too_many_frames"


def _insert_in_sample_table(data: bytes, at: int, box: bytes) -> bytes:
    """``data`` with ``box`` inserted at ``at`` inside its sample table, the
    enclosing sizes and the chunk offsets fixed."""
    out = bytearray(data[:at] + box + data[at:])
    grow = len(box)
    for kind in (b"stbl", b"minf", b"mdia", b"trak", b"moov"):
        where = bytes(out).rindex(kind, 0, at) - 4
        (size,) = struct.unpack_from(">I", out, where)
        struct.pack_into(">I", out, where, size + grow)
    stco = bytes(out).index(b"stco") + 8
    (count,) = struct.unpack_from(">I", out, stco)
    for k in range(count):
        (offset,) = struct.unpack_from(">I", out, stco + 4 + 4 * k)
        struct.pack_into(">I", out, stco + 4 + 4 * k, offset + grow)
    meta = bytes(out).index(b"iloc")
    mdat = bytes(out).index(b"mdat") - 4
    old = struct.pack(">I", mdat - grow + 8)
    k = bytes(out).index(old, meta)
    struct.pack_into(">I", out, k, mdat + 8)
    return bytes(out)


@pytest.mark.parametrize("kind", [b"stco", b"stsc", b"stsz", b"stts", b"stss"])
def test_sample_tables_up_to_the_frame_cap_are_accepted_and_one_entry_more_is_refused(
    monkeypatch: pytest.MonkeyPatch, kind: bytes
) -> None:
    """Every entry of a sample table describes a frame (or a chunk of
    them): more than MAX_FRAMES describe more frames than are accepted."""
    _at_cap_and_one_past(
        monkeypatch,
        _avif_sequence(chunks=MAX_FRAMES),
        _avif_sequence(chunks=MAX_FRAMES, tables={kind: MAX_FRAMES + 1}),
        "image_avif_sample_table_too_large",
    )


def test_tracks_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _at_cap_and_one_past(
        monkeypatch,
        _avif_sequence(tracks=MAX_AVIF_TRACKS),
        _avif_sequence(tracks=MAX_AVIF_TRACKS + 1),
        "image_avif_too_many_tracks",
    )


def test_sample_descriptions_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _at_cap_and_one_past(
        monkeypatch,
        _avif_sequence(descriptions=MAX_AVIF_SAMPLE_DESCRIPTIONS),
        _avif_sequence(descriptions=MAX_AVIF_SAMPLE_DESCRIPTIONS + 1),
        "image_avif_too_many_sample_descriptions",
    )


def test_a_sample_descriptions_properties_count_against_the_property_cap(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The still's properties and each AV1 entry's own (av1C, colr…) count
    with the padding."""
    _forbid_libavif(monkeypatch)
    data = _avif_sequence(description_properties=MAX_AVIF_PROPERTIES)
    assert _refused(data) == "image_avif_too_many_properties"


def test_boxes_in_a_sample_table_up_to_the_cap_are_accepted_and_one_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The built sample table holds six boxes."""
    padding = MAX_AVIF_BOXES_PER_CONTAINER - 6
    _at_cap_and_one_past(
        monkeypatch,
        _avif_sequence(stbl_padding=padding),
        _avif_sequence(stbl_padding=padding + 1),
        "image_avif_too_many_boxes",
    )


def test_a_movie_box_up_to_the_cap_is_accepted_and_one_byte_more_is_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    plain = _avif_sequence(moov_padding=1)
    moov = plain.index(b"moov") - 4
    (size,) = struct.unpack_from(">I", plain, moov)
    room = MAX_AVIF_MOVIE_BYTES - (size - 8) + 1
    _at_cap_and_one_past(
        monkeypatch,
        _avif_sequence(moov_padding=room),
        _avif_sequence(moov_padding=room + 1),
        "image_avif_movie_too_large",
    )


# ── what Pillow's JPEG open decodes of EXIF: ResolutionUnit, XResolution ──


@pytest.mark.parametrize(
    ("tag", "kind", "count", "code"),
    [
        pytest.param(0x011A, 5, 1, None, id="xresolution-one-value"),
        pytest.param(
            0x011A, 5, 2, "image_exif_resolution_invalid", id="xresolution-two"
        ),
        pytest.param(0x0128, 3, 1, None, id="resolution-unit-one-value"),
        pytest.param(
            0x0128, 3, 3, "image_exif_resolution_invalid", id="resolution-unit-three"
        ),
        pytest.param(0x011B, 5, 2, None, id="yresolution-is-not-decoded"),
    ],
)
def test_a_resolution_pillow_decodes_must_be_one_value(
    tag: int, kind: int, count: int, code: str | None
) -> None:
    """The review's MPO: eight pictures, each an XResolution of 65 000
    rationals Pillow decodes one Python object at a time — 0.5 s and 64 MB.
    The EXIF standard writes each as one value."""
    at = _tail_at(1)
    block = _tiff([(tag, kind, count, at)], struct.pack(">LL", 300, 1) * count)
    data = _jpeg_exif(block)
    if code is None:
        assert sniff_image(data).frames == 1
    else:
        assert _refused(data) == code


@pytest.mark.parametrize("kind", [b"stco", b"stsc"])
def test_a_second_chunk_table_adds_to_the_first(
    monkeypatch: pytest.MonkeyPatch, kind: bytes
) -> None:
    """libavif appends a second ``stco`` (or ``stsc``) box's entries to the
    first's table: two of 600 entries are a table of 1200."""
    data = _avif_sequence(chunks=600)
    at = data.index(kind) - 4
    (size,) = struct.unpack_from(">I", data, at)
    patched = _insert_in_sample_table(data, at + size, data[at : at + size])
    _forbid_libavif(monkeypatch)
    assert _refused(patched) == "image_avif_sample_table_too_large"


def test_a_tracks_own_meta_box_is_walked(monkeypatch: pytest.MonkeyPatch) -> None:
    """A track may carry a ``meta`` box of its own, which libavif parses
    like the file's: its items share the file's budget."""
    infes = b"".join(
        _full_box(b"infe", 2, 0, struct.pack(">HH4s", i, 0, b"zzzz") + b"\x00")
        for i in range(1, MAX_AVIF_ITEMS + 2)
    )
    iinf = _full_box(b"iinf", 0, 0, struct.pack(">H", MAX_AVIF_ITEMS + 1) + infes)
    hdlr = _full_box(b"hdlr", 0, 0, b"\x00" * 4 + b"pict" + b"\x00" * 13)
    meta = _full_box(b"meta", 0, 0, hdlr + iinf)
    data = _avif_sequence()
    edts = data.index(b"edts") - 4
    out = bytearray(data[:edts] + meta + data[edts:])
    for kind in (b"trak", b"moov"):
        where = bytes(out).rindex(kind, 0, edts) - 4
        (box_size,) = struct.unpack_from(">I", out, where)
        struct.pack_into(">I", out, where, box_size + len(meta))
    _forbid_libavif(monkeypatch)
    assert _refused(bytes(out)) == "image_avif_too_many_items"
