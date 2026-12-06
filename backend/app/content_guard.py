"""What the AI Gateway accepts from the student (User Story 5.2.4, AB#567).

Feature 5.2 lets the student decide what the AI sees: they mark what to hide, the dashboard
flattens each page to a plain image with the marks burned in (US 5.2.2), and the student confirms
exactly what will be sent (US 5.2.3). This module is the server-side lock on that flow, so that no
request can skip the student's review:

- No confirmation, no call: the request must carry confirmed = true.
- Only flattened PNG images, checked by their bytes, not by a file name or a declared type. The
  dashboard's flattening step (US 5.2.2, frontend/src/redaction/flatten.js) always produces PNG, so
  nothing else is needed. A PDF (it has a text layer under the picture, so hidden words could still be
  read), a JPEG, a GIF/WebP/SVG or anything else is refused. JPEG was accepted at first, but its format
  allows segments between and after the scans where text can hide (review on #65): refusing it removes
  that whole attack surface.
- No metadata: PNG text/EXIF/time chunks are refused, because they can carry the author, the device,
  GPS or the original file name. The dashboard's flattening step produces images without them.
- Nothing hidden after the picture: a PNG must end right after IEND; bytes appended after it are
  refused.
- Nothing is kept: these functions only read the bytes. They never store or log the content, the
  file name (which the server never receives) or the marks. Error messages say what is wrong with
  the file, never what is in it.

Automatically scraped Moodle text (the task filter, ai_filter.py) is a different flow: there the
Anonymizer hides ID numbers, but names and emails are not hidden (see backend/README.md).
"""
from __future__ import annotations

import struct
from dataclasses import dataclass

from . import ai_gateway

MAX_IMAGE_BYTES = 10 * 1024 * 1024  # one flattened page
MAX_IMAGES = 20  # pages in one request

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

# PNG chunks that carry text or metadata (https://www.w3.org/TR/png-3/#11Ancillary-chunks).
PNG_METADATA_CHUNKS = {b"tEXt", b"zTXt", b"iTXt", b"eXIf", b"tIME"}
# PNG chunks a plain flattened image may have.
PNG_ALLOWED_CHUNKS = {b"IHDR", b"PLTE", b"IDAT", b"IEND", b"tRNS", b"gAMA", b"cHRM", b"sRGB", b"pHYs", b"bKGD", b"iCCP"}


class ContentRejected(ValueError):
    """The content may not be sent to the AI. The message is safe to show the student."""


@dataclass(frozen=True)
class CheckedImage:
    mime_type: str
    data: bytes


def require_confirmation(confirmed: object) -> None:
    """Only the JSON value true counts as confirmation (not "true", 1 or a missing field)."""
    if confirmed is not True:
        raise ContentRejected("Review and confirm exactly what will be sent before it goes to the AI.")


def _check_png(data: bytes) -> None:
    position = len(PNG_SIGNATURE)
    seen_end = False
    while position + 8 <= len(data):
        (length,) = struct.unpack(">I", data[position : position + 4])
        chunk_type = data[position + 4 : position + 8]
        if chunk_type in PNG_METADATA_CHUNKS:
            raise ContentRejected("The image still has text or metadata in it. Flatten the pages again and retry.")
        if chunk_type not in PNG_ALLOWED_CHUNKS:
            raise ContentRejected("The image has extra data that is not allowed. Flatten the pages again and retry.")
        position += 12 + length  # length, type, data, CRC
        if chunk_type == b"IEND":
            seen_end = True
            break
    if not seen_end or position > len(data):
        raise ContentRejected("The image file is damaged. Flatten the pages again and retry.")
    if position != len(data):  # bytes after IEND could carry hidden text
        raise ContentRejected("The image has extra data after its end. Flatten the pages again and retry.")


def check_flattened_image(data: bytes) -> CheckedImage:
    """Accept a flattened page (a PNG without metadata or trailing data) or raise ContentRejected."""
    if not data:
        raise ContentRejected("The image is empty.")
    if len(data) > MAX_IMAGE_BYTES:
        raise ContentRejected(f"Each page may be up to {MAX_IMAGE_BYTES // (1024 * 1024)} MB.")
    if data.startswith(PNG_SIGNATURE):
        _check_png(data)
        return CheckedImage("image/png", data)
    if data.lstrip().startswith(b"%PDF"):
        raise ContentRejected("PDF files have a text layer. Only flattened page images can be sent.")
    raise ContentRejected("Only flattened page images (PNG) can be sent. Flatten the pages again and retry.")


def confirmed_images(images: list[bytes], confirmed: object) -> list[CheckedImage]:
    """Check a whole request: the confirmation first, then every page."""
    require_confirmation(confirmed)
    if not images:
        raise ContentRejected("There is nothing to send.")
    if len(images) > MAX_IMAGES:
        raise ContentRejected(f"Up to {MAX_IMAGES} pages can be sent at once.")
    return [check_flattened_image(image) for image in images]


def to_gemini_parts(images: list[CheckedImage]) -> list:
    """The checked pages as Gemini content parts, ready for ai_gateway.generate().

    The only place in the backend that turns bytes into Gemini parts: tests/test_content_guard.py
    fails if Part.from_bytes appears anywhere else, so every upload goes through confirmed_images().
    """
    types = ai_gateway.types()
    return [types.Part.from_bytes(data=image.data, mime_type=image.mime_type) for image in images]
