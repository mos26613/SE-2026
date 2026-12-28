"""Tests for attaching the redacted exam pages to the appeal (User Story 5.4.5, AB#585, task 589).

POST /api/appeals/analyze-with-pages takes the appeal texts and the flattened pages (base64 PNG).
Gemini is replaced by a fake, and the pages are tiny PNGs built by hand. Run:
    python -m pytest -v tests/test_appeal_pages.py
"""
import base64
import logging

import pytest

from app import ai_quota, appeal
from tests import test_appeal
from tests.test_content_guard import SMUGGLED, make_jpeg, make_png

URL = "/api/appeals/analyze-with-pages"
VALID = test_appeal.VALID
# The fake Gemini and the test client of the 5.4.1 tests.
client = test_appeal.client
fake = test_appeal.fake


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


PAGE = make_png()


def post(client, **changes):
    return client.post(URL, json={**VALID, "pages": [b64(PAGE), b64(PAGE)], **changes})


def test_confirmed_pages_reach_gemini_as_images_with_the_text(client, fake):
    gemini = fake("עילות אפשריות לערעור: בעמוד 2 ...")
    r = post(client)
    assert r.status_code == 200
    assert r.json() == {"analysis": "עילות אפשריות לערעור: בעמוד 2 ...", "has_grounds": True}

    contents = gemini.calls[0]["contents"]
    text, *parts = contents
    for field in ("course", "assignment", "grader_comments", "my_answer"):
        assert VALID[field] in text
    assert "2 exam pages" in text
    assert len(parts) == 2
    assert all(p.inline_data.mime_type == "image/png" and p.inline_data.data == PAGE for p in parts)

    rules = gemini.calls[0]["config"].system_instruction
    assert appeal.SYSTEM_PROMPT in rules
    assert "black box" in rules and "Never guess" in rules


def test_one_page_is_described_in_the_singular(client, fake):
    gemini = fake("ok")
    assert post(client, pages=[b64(PAGE)]).status_code == 200
    assert "1 exam page," in gemini.calls[0]["contents"][0]


@pytest.mark.parametrize("confirmed", [False, "true", 1, None])
def test_nothing_is_sent_without_confirmation(client, fake, confirmed):
    gemini = fake("unused")
    assert post(client, confirmed=confirmed).status_code == 422
    assert gemini.calls == []


def test_a_request_without_pages_is_refused(client, fake):
    gemini = fake("unused")
    r = post(client, pages=[])
    assert r.status_code == 422 and r.json()["detail"] == "There is nothing to send."
    assert gemini.calls == []


@pytest.mark.parametrize(
    "page, message",
    [
        (b"%PDF-1.7\n1 0 obj", "PDF files have a text layer"),
        (make_jpeg(), "Only flattened page images (PNG)"),
        (b"plain text, not an image", "Only flattened page images (PNG)"),
        (make_png((b"tEXt", b"Author\x00" + SMUGGLED)), "text or metadata"),
        (make_png((b"eXIf", b"MM\x00*")), "text or metadata"),
        (PAGE + SMUGGLED, "extra data after its end"),
    ],
)
def test_non_images_and_pages_with_metadata_are_refused_before_any_ai_call(client, fake, page, message):
    gemini = fake("unused")
    r = post(client, pages=[b64(PAGE), b64(page)])
    assert r.status_code == 422
    assert message in r.json()["detail"]
    assert "Israel" not in r.json()["detail"]  # the error never repeats what is in the file
    assert gemini.calls == []


def test_a_page_that_is_not_base64_is_refused(client, fake):
    gemini = fake("unused")
    r = post(client, pages=["not base64 at all!"])
    assert r.status_code == 422 and "could not be read" in r.json()["detail"]
    assert gemini.calls == []


def test_too_many_pages_are_refused(client, fake):
    gemini = fake("unused")
    assert post(client, pages=[b64(PAGE)] * 21).status_code == 422
    assert gemini.calls == []


def test_the_course_and_assignment_are_still_checked(client, fake):
    gemini = fake("unused")
    assert post(client, course="  ").status_code == 422
    assert post(client, assignment="").status_code == 422
    assert gemini.calls == []


def test_the_comments_and_answer_may_be_on_the_pages(client, fake):
    """Bug AB#640: with pages attached, the grader's comments and the answer are not required."""
    gemini = fake("ok")
    assert post(client, grader_comments="", my_answer="  ").status_code == 200
    text = gemini.calls[0]["contents"][0]
    assert text.count(appeal.NOT_GIVEN) == 2


def test_the_pages_are_not_logged_or_stored(client, fake, caplog):
    fake("ok")
    page = make_png((b"pHYs", b"\x00\x00\x0b\x13\x00\x00\x0b\x13\x01"))
    with caplog.at_level(logging.DEBUG):
        assert post(client, pages=[b64(page)]).status_code == 200
    encoded = b64(page)
    assert all(encoded not in r.getMessage() and VALID["my_answer"] not in r.getMessage() for r in caplog.records)

    # Only the token counts are saved for the daily quota (US 5.1.2), never the pages or the texts.
    rows = ai_quota._memory_usage.rows
    assert rows, "the request should count toward the daily AI quota"
    assert encoded not in repr(rows) and VALID["my_answer"] not in repr(rows)


def test_a_refused_request_does_not_use_the_quota(client, fake):
    fake("unused")
    assert post(client, pages=[b64(b"%PDF-1.7")]).status_code == 422
    assert ai_quota._memory_usage.rows == []


def test_gemini_failure_is_a_friendly_503(client, fake):
    fake(RuntimeError("400 API key not valid"))
    r = post(client)
    assert r.status_code == 503 and "API key" not in r.json()["detail"]


def test_all_pages_together_have_a_size_limit(client, fake, monkeypatch):
    """Review of PR #88: a total limit, so 20 large pages can't fill the server's memory or pass Gemini's limit."""
    gemini = fake("unused")
    monkeypatch.setattr(appeal, "MAX_TOTAL_PAGE_BASE64_CHARS", len(b64(PAGE)) * 2)
    assert post(client, pages=[b64(PAGE)] * 2).status_code == 200  # exactly at the limit

    r = post(client, pages=[b64(PAGE)] * 3)
    assert r.status_code == 422
    assert r.json()["detail"] == appeal.TOO_MUCH_MESSAGE
    assert len(gemini.calls) == 1  # only the first request reached Gemini


def test_the_total_limit_is_well_under_geminis_inline_limit():
    assert appeal.MAX_TOTAL_PAGE_BASE64_CHARS < 100 * 1024 * 1024


def test_the_analysis_with_pages_is_capped_too(client, fake):
    gemini = fake("עילות אפשריות לערעור: בעמוד 2 ...")
    assert post(client).status_code == 200
    assert gemini.calls[0]["config"].max_output_tokens == appeal.ANALYSIS_MAX_OUTPUT_TOKENS
