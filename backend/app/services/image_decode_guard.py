"""Open an uploaded image without decoding it, refusing one too large to decode.

A small file can declare a very large image: a 503 KB PNG of 13300×13300
pixels took 500 MB to decode, and a limit on the file's bytes does not see it.
Pillow only warns up to twice its own limit. So every path that decodes bytes
a user or a runner sent opens them here;
``tests/test_image_decode_guard.py`` holds that no other module calls
``Image.open`` but ``image_sniff``, which identifies the images of the
image-asset store and accepts fewer formats.
"""

import io
import re
from typing import BinaryIO, Final

from PIL import BmpImagePlugin, Image

from app.services.image_sniff import MAX_IMAGE_PIXELS, ImageRefused

#: The formats an upload may be in. The list is part of the limit: Pillow's
#: ICO reader decodes its picture inside ``Image.open``, before any size could
#: be checked. A format added here must read only its header there, and must
#: decode no more pixels than that header declares. AVIF does not: its declared
#: size and the size of its coded picture are separate fields, and a file
#: declaring 10×10 decoded 12000×12000. Nor does TIFF: libtiff sizes its buffers
#: from tags Pillow does not check (a 404-byte file took 8.2 GB), and overlapping
#: strips made 56 KB of uncompressed TIFF take 46 s.
_FORMATS: Final = ("PNG", "JPEG", "GIF", "WEBP", "BMP")


#: The most scans a JPEG may hold. Each one is decoded over the whole picture
#: whatever its length, so 400 KB of 127-byte scans took 25 s of CPU at
#: 9400×9400. A progressive encoder writes about ten.
MAX_JPEG_SCANS: Final = 50

#: The most segments a JPEG may hold, so that millions of empty ones are not
#: stepped over. An encoder writes a few dozen; a large colour profile or XMP
#: block is split into a few hundred.
MAX_JPEG_SEGMENTS: Final = 2_000

#: The next marker libjpeg would act on. It skips a stuffed zero, a restart
#: marker and any code below 0xC0 inside a scan, so those are no segment here:
#: stepping over one by its "length" would hide the scans behind it.
_JPEG_MARKER: Final = re.compile(rb"\xff([\xc0-\xcf\xd8-\xfe])")
_JPEG_SOI, _JPEG_EOI, _JPEG_SOS = 0xD8, 0xD9, 0xDA

#: The frames coded arithmetically rather than with Huffman codes. A scan of one
#: costs far more to decode: 3 KB in 50 scans took 20 s. No browser shows them.
_JPEG_ARITHMETIC: Final = frozenset({0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF})


def _refuse_a_slow_jpeg(jpeg: bytes) -> None:
    """Raise :class:`ImageRefused` where decoding ``jpeg`` could take too long:
    too many scans or segments, or arithmetic coding.

    Segments are stepped over by their length, so a thumbnail's scans inside
    one do not count, and neither does anything after the end marker, where a
    phone appends a video.
    """
    scans = segments = at = 0
    while marker := _JPEG_MARKER.search(jpeg, at):
        code, at = marker[1][0], marker.end()
        if code == _JPEG_EOI:
            return
        if code == _JPEG_SOI:
            continue
        if code in _JPEG_ARITHMETIC:
            raise ImageRefused(
                "image_unreadable", "An arithmetic-coded JPEG is not accepted."
            )
        scans += code == _JPEG_SOS
        segments += 1
        if scans > MAX_JPEG_SCANS or segments > MAX_JPEG_SEGMENTS:
            raise ImageRefused(
                "image_unreadable",
                f"The JPEG holds more than {MAX_JPEG_SCANS} scans "
                f"or {MAX_JPEG_SEGMENTS} segments.",
            )
        at += int.from_bytes(jpeg[at : at + 2], "big")


def open_upload(source: bytes | BinaryIO) -> Image.Image:
    """The image in ``source``, its header read and its pixels not yet decoded.

    Raises :class:`ImageRefused`: ``image_too_many_pixels`` when width × height
    is over :data:`MAX_IMAGE_PIXELS`, and ``image_unreadable`` when the bytes
    are no image in an accepted format or are one built to decode slowly. Refusing one closes ``source``,
    unless Pillow could not open it.
    ``MemoryError`` and ``RecursionError`` are this server's, and propagate.

    Frames do not count: ``copy``, ``convert``, ``crop`` and ``thumbnail``
    decode only the current one. A caller that iterates the frames needs a
    limit on them too, as ``image_sniff`` has.
    """
    file = io.BytesIO(source) if isinstance(source, bytes) else source
    # Before Pillow, whose own walk over the segments is slow too.
    file.seek(0)
    if file.read(2) == b"\xff\xd8":
        file.seek(0)
        try:
            _refuse_a_slow_jpeg(file.read())
        except ImageRefused:
            file.close()
            raise
    file.seek(0)
    try:
        image = Image.open(file, formats=_FORMATS)
    except (MemoryError, RecursionError):
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise ImageRefused(
            "image_too_many_pixels",
            f"The image declares more than {MAX_IMAGE_PIXELS} pixels.",
        ) from exc
    except Exception as exc:
        raise ImageRefused(
            "image_unreadable",
            f"The file is not a readable image ({', '.join(_FORMATS)}).",
        ) from exc
    width, height = image.size
    if width * height > MAX_IMAGE_PIXELS:
        image.close()
        raise ImageRefused(
            "image_too_many_pixels",
            f"The image is {width}×{height} ({width * height} pixels); "
            f"at most {MAX_IMAGE_PIXELS} are accepted.",
        )
    # Pillow fills each row an RLE one leaves short, in Python: 39 KB took 7 s.
    if isinstance(image, BmpImagePlugin.BmpImageFile) and any(
        tile[0] == "bmp_rle" for tile in image.tile
    ):
        image.close()
        raise ImageRefused(
            "image_unreadable", "A run-length encoded BMP is not accepted."
        )
    return image
