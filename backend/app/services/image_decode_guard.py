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
from typing import BinaryIO, Final

from PIL import Image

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


def open_upload(source: bytes | BinaryIO) -> Image.Image:
    """The image in ``source``, its header read and its pixels not yet decoded.

    Raises :class:`ImageRefused`: ``image_too_many_pixels`` when width × height
    is over :data:`MAX_IMAGE_PIXELS`, and ``image_unreadable`` when the bytes
    are no image in an accepted format. Refusing an image that opened closes
    ``source``.
    ``MemoryError`` and ``RecursionError`` are this server's, and propagate.

    Frames do not count: ``copy``, ``convert``, ``crop`` and ``thumbnail``
    decode only the current one. A caller that iterates the frames needs a
    limit on them too, as ``image_sniff`` has.
    """
    file = io.BytesIO(source) if isinstance(source, bytes) else source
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
    return image
