"""Server logs never contain emails, Authorization headers, tokens or ID numbers (US 1.3.4, AB#241)."""
import io
import logging

import pytest

from app import log_privacy
from app.log_privacy import sanitize

JWT = "eyJhbGciOiJFUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJlLXZhbHVl"


@pytest.mark.parametrize(
    "raw, must_not_contain, expected_part",
    [
        ("login failed for student@g.jct.ac.il", "student@", "s***@g.jct.ac.il"),
        ("headers: {'authorization': 'Bearer abc.def.ghi'}", "abc.def.ghi", "[REDACTED]"),
        ("Authorization: Bearer secret-token-123", "secret-token-123", "Authorization: [REDACTED]"),
        ("calling with bearer xyz789token", "xyz789token", "Bearer [REDACTED]"),
        (f"token={JWT}", JWT, "[REDACTED_TOKEN]"),
        ("apikey: sb_secret_abcdef", "sb_secret_abcdef", "[REDACTED]"),
        ("appeal for 123456782 rejected", "123456782", "[ID]"),
    ],
)
def test_sanitize_masks_personal_data_and_secrets(raw, must_not_contain, expected_part):
    clean = sanitize(raw)
    assert must_not_contain not in clean
    assert expected_part in clean


def test_ordinary_text_and_other_numbers_are_kept():
    text = "Synced 12 tasks for course 78317 in 42 ms, phone 050-1234567, moodle_id 971083"
    assert sanitize(text) == text


@pytest.fixture
def captured():
    """A logger with a stdout-like handler, the way main.py sets up the root logger."""
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    logger = logging.getLogger("test-log-privacy")
    logger.handlers = [handler]
    logger.propagate = False
    logger.setLevel(logging.INFO)
    log_privacy.install(("test-log-privacy",))
    yield logger, stream
    logger.handlers = []


def test_log_lines_with_arguments_are_sanitized(captured):
    logger, stream = captured
    logger.info("Password reset for %s with header %s", "dana@example.com", "Authorization: Bearer t0ken")
    out = stream.getvalue()
    assert "dana@example.com" not in out and "t0ken" not in out
    assert "d***@example.com" in out


def test_tracebacks_are_sanitized(captured):
    logger, stream = captured
    try:
        raise ValueError("user moshe@example.com sent token " + JWT)
    except ValueError:
        logger.exception("Saving tasks failed")
    out = stream.getvalue()
    assert "Saving tasks failed" in out and "ValueError" in out
    assert "moshe@example.com" not in out and JWT not in out


def test_install_is_idempotent(captured):
    logger, _ = captured
    log_privacy.install(("test-log-privacy",))
    log_privacy.install(("test-log-privacy",))
    assert logger.handlers[0].filters.count(log_privacy._FILTER) == 1



def test_uvicorn_and_root_loggers_are_covered_by_default():
    assert log_privacy.SANITIZED_LOGGERS == ("", "uvicorn", "uvicorn.error", "uvicorn.access")
