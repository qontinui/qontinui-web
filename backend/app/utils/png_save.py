"""Save a Pillow image as PNG whatever integer mode it was decoded in."""

from io import BytesIO

from PIL import Image


def save_png(image: Image.Image, output: BytesIO) -> None:
    """Write ``image`` to ``output`` as a PNG.

    A PNG channel holds at most 16 bits, and Pillow 13 refuses to save a 32-bit
    integer (mode ``I``) image as one, where 12.x clipped it to 16 bits. An
    uploaded 32-bit TIFF decodes to that mode, so it is clipped here instead.
    """
    if image.mode == "I":
        image = image.convert("I;16")
    image.save(output, format="PNG")
