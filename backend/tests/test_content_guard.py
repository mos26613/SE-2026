"""Tests for what the AI Gateway accepts from the student (User Story 5.2.4, AB#567).

The images are built by hand (a few bytes each), so the tests need no image library.
"""
import logging
import struct
import zlib

import pytest

from app import content_guard
from app.content_guard import ContentRejected


def png_chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)


def make_png(*extra_chunks: tuple[bytes, bytes]) -> bytes:
    """A real 1x1 grey PNG, with optional extra chunks before the image data."""
    header = struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0)
    pixels = zlib.compress(b"\x00\x80")
    chunks = [png_chunk(b"IHDR", header)]
    chunks += [png_chunk(kind, data) for kind, data in extra_chunks]
    chunks += [png_chunk(b"IDAT", pixels), png_chunk(b"IEND", b"")]
    return content_guard.PNG_SIGNATURE + b"".join(chunks)


def jpeg_segment(marker: int, data: bytes) -> bytes:
    return bytes([0xFF, marker]) + struct.pack(">H", len(data) + 2) + data


def make_jpeg(*segments: bytes) -> bytes:
    """The JPEG header structure up to the start of the picture data (enough for the guard)."""
    jfif = jpeg_segment(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
    start_of_scan = jpeg_segment(0xDA, b"\x01\x01\x00\x00\x3f\x00")
    return b"\xff\xd8" + jfif + b"".join(segments) + start_of_scan + b"\x12\x34\xff\xd9"


# --- confirmation ---------------------------------------------------------------------------


@pytest.mark.parametrize("confirmed", [False, None, "true", 1, "yes"])
def test_a_request_without_the_confirmation_flag_is_blocked(confirmed):
    with pytest.raises(ContentRejected, match="confirm"):
        content_guard.confirmed_images([make_png()], confirmed)


def test_confirmed_flattened_pages_are_accepted():
    checked = content_guard.confirmed_images([make_png(), make_jpeg()], True)
    assert [c.mime_type for c in checked] == ["image/png", "image/jpeg"]


def test_the_confirmation_is_checked_before_anything_else():
    with pytest.raises(ContentRejected, match="confirm"):
        content_guard.confirmed_images([b"%PDF-1.7 ..."], False)


# --- format and text layer ------------------------------------------------------------------


def test_a_pdf_is_blocked_because_it_has_a_text_layer():
    with pytest.raises(ContentRejected, match="text layer"):
        content_guard.check_flattened_image(b"%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj")


@pytest.mark.parametrize(
    "data",
    [b"GIF89a\x01\x00\x01\x00", b"RIFF\x00\x00\x00\x00WEBPVP8 ", b"<svg xmlns='http://www.w3.org/2000/svg'/>", b"hello"],
)
def test_non_image_formats_are_blocked(data):
    with pytest.raises(ContentRejected, match="PNG or JPEG"):
        content_guard.check_flattened_image(data)


def test_the_format_is_decided_by_the_bytes_not_a_name():
    # A PDF renamed to .png is still a PDF: the server never sees the name anyway.
    with pytest.raises(ContentRejected):
        content_guard.check_flattened_image(b"%PDF-1.4 renamed-to.png")


def test_empty_damaged_and_too_big_images_are_blocked(monkeypatch):
    with pytest.raises(ContentRejected):
        content_guard.check_flattened_image(b"")
    with pytest.raises(ContentRejected, match="damaged"):
        content_guard.check_flattened_image(make_png()[:-12])  # IEND cut off
    monkeypatch.setattr(content_guard, "MAX_IMAGE_BYTES", 10)
    with pytest.raises(ContentRejected, match="MB"):
        content_guard.check_flattened_image(make_png())


# --- data after the end of the image ---------------------------------------------------------


SMUGGLED = b"Student name: Israel Israeli, ID 123456789"


def test_png_with_data_after_iend_is_blocked():
    with pytest.raises(ContentRejected, match="extra data after its end"):
        content_guard.check_flattened_image(make_png() + SMUGGLED)


def test_jpeg_with_data_after_the_end_marker_is_blocked():
    with pytest.raises(ContentRejected, match="extra data after its end"):
        content_guard.check_flattened_image(make_jpeg() + SMUGGLED)


def test_jpeg_without_an_end_marker_is_blocked():
    with pytest.raises(ContentRejected, match="extra data after its end"):
        content_guard.check_flattened_image(make_jpeg()[:-2])


def test_the_smuggled_text_is_not_repeated_in_the_error():
    with pytest.raises(ContentRejected) as error:
        content_guard.check_flattened_image(make_png() + SMUGGLED)
    assert "Israeli" not in str(error.value) and "123456789" not in str(error.value)


# --- metadata -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "chunk",
    [
        (b"tEXt", b"Author\x00Bnaya"),
        (b"iTXt", b"Comment\x00\x00\x00\x00\x00scan of exam"),
        (b"zTXt", b"Title\x00\x00" + zlib.compress(b"exam.pdf")),
        (b"eXIf", b"MM\x00*"),
        (b"tIME", b"\x07\xea\x0c\x03\x0a\x00\x00"),
    ],
)
def test_png_with_text_or_metadata_is_blocked(chunk):
    with pytest.raises(ContentRejected, match="metadata"):
        content_guard.check_flattened_image(make_png(chunk))


def test_png_with_an_unknown_chunk_is_blocked():
    with pytest.raises(ContentRejected):
        content_guard.check_flattened_image(make_png((b"prVt", b"hidden")))


def test_png_with_plain_colour_chunks_is_accepted():
    assert content_guard.check_flattened_image(make_png((b"sRGB", b"\x00"), (b"pHYs", b"\x00" * 9))).mime_type == "image/png"


@pytest.mark.parametrize(
    "segment",
    [
        jpeg_segment(0xE1, b"Exif\x00\x00MM\x00*"),  # EXIF
        jpeg_segment(0xE1, b"http://ns.adobe.com/xap/1.0/\x00<x:xmpmeta/>"),  # XMP
        jpeg_segment(0xFE, b"scanned by Bnaya"),  # comment
        jpeg_segment(0xED, b"Photoshop 3.0\x00"),  # APP13 / IPTC
    ],
)
def test_jpeg_with_metadata_is_blocked(segment):
    with pytest.raises(ContentRejected, match="metadata"):
        content_guard.check_flattened_image(make_jpeg(segment))


def test_jpeg_with_only_a_colour_profile_is_accepted():
    icc = jpeg_segment(0xE2, b"ICC_PROFILE\x00\x01\x01" + b"\x00" * 16)
    assert content_guard.check_flattened_image(make_jpeg(icc)).mime_type == "image/jpeg"


# --- nothing is stored or logged ------------------------------------------------------------


def test_rejections_never_log_or_repeat_the_content(caplog):
    caplog.set_level(logging.DEBUG)
    secret = b"Author\x00Student 123456782"
    with pytest.raises(ContentRejected) as error:
        content_guard.check_flattened_image(make_png((b"tEXt", secret)))
    assert "123456782" not in str(error.value)
    assert "123456782" not in caplog.text


def test_checked_pages_become_gemini_parts():
    parts = content_guard.to_gemini_parts(content_guard.confirmed_images([make_png()], True))
    assert parts[0].inline_data.mime_type == "image/png"


def test_images_reach_gemini_only_through_the_content_guard():
    """Every future upload endpoint (US 5.2.2 / 5.2.3) must use confirmed_images() and to_gemini_parts()."""
    import pathlib
    import re

    app_dir = pathlib.Path(content_guard.__file__).parent
    offenders = [
        path.name
        for path in app_dir.rglob("*.py")
        if path.name != "content_guard.py" and re.search(r"Part\.from_bytes|from_bytes\(", path.read_text(encoding="utf-8"))
    ]
    assert offenders == []
