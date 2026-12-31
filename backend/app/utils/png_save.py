"""Save a Pillow image as PNG whatever mode it was decoded in."""

from io import BytesIO

from PIL import Image

#: The modes PNG cannot hold, and the conversions that keep the most it can.
_PNG_CONVERSIONS: dict[str, tuple[str, ...]] = {
    # Colour without alpha. LAB can get alpha 0 if converted to RGBA.
    "CMYK": ("RGB",),
    "YCbCr": ("RGB",),
    "HSV": ("RGB",),
    "LAB": ("RGB",),
    "RGBX": ("RGB",),
    # Colour or grey with alpha.
    "PA": ("RGBA",),
    "RGBa": ("RGBA",),
    "La": ("LA",),
    # A PNG channel holds at most 16 bits, so wider values are clipped to
    # 0..65535 (a float too large for 32 bits becomes 0). Converting these
    # straight to I;16 would clip at 255, so all but I itself go through I.
    "I": ("I;16",),
    "F": ("I", "I;16"),
    "I;16L": ("I", "I;16"),
    "I;16N": ("I", "I;16"),
}

#: Converting these to RGB changes the colour space but copies the ICC profile,
#: which then describes the wrong one. (Pillow replaces LAB's profile itself.)
_PROFILE_NO_LONGER_APPLIES = frozenset({"CMYK", "YCbCr", "HSV"})


def png_ready(image: Image.Image) -> Image.Image:
    """Return ``image`` in a mode PNG can store, leaving the argument unchanged.

    An image PNG can already hold is returned as it is. So is one in a mode this
    module does not know, which Pillow then refuses to save.
    """
    ready = image
    for mode in _PNG_CONVERSIONS.get(image.mode, ()):
        ready = ready.convert(mode)
    if image.mode in _PROFILE_NO_LONGER_APPLIES:
        ready.info.pop("icc_profile", None)
    return ready


def png_thumbnail(image: Image.Image, size: tuple[int, int]) -> Image.Image:
    """Return a copy of ``image`` shrunk to fit ``size``, for ``save_png``.

    Pillow cannot shrink every mode, so the copy is converted first. Values of
    more than 8 bits are resized as ``I`` or ``F``, because Pillow refuses to
    shrink a large ``I;16`` image. Anything else is made ready for PNG, because
    resizing a ``PA`` image drops its palette, which turns the picture black.
    """
    if image.mode == "F":
        thumbnail = image.copy()
    elif image.mode.startswith("I"):
        thumbnail = image.convert("I")
    else:
        thumbnail = png_ready(image.copy())
    thumbnail.thumbnail(size, Image.Resampling.LANCZOS)
    return thumbnail


def save_png(image: Image.Image, output: BytesIO) -> None:
    """Write ``image`` to ``output`` as a PNG, converted by ``png_ready``."""
    png_ready(image).save(output, format="PNG")
