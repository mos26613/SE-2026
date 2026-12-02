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


# --- the server's own log lines (review on #61) ----------------------------------------------


def _filtered(record):
    log_privacy.SanitizingFilter().filter(record)
    return record


def test_uvicorn_access_lines_still_format():
    """uvicorn's access formatter unpacks record.args; the filter must keep them as a tuple."""
    from uvicorn.logging import AccessFormatter

    record = logging.LogRecord(
        "uvicorn.access", logging.INFO, __file__, 1, '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:5000", "GET", "/health?email=dana@example.com", "1.1", 200), None,
    )
    formatter = AccessFormatter('%(client_addr)s - "%(request_line)s" %(status_code)s', use_colors=False)
    line = formatter.format(_filtered(record))
    # uvicorn adds the status phrase ("200 OK").
    assert line == '127.0.0.1:5000 - "GET /health?email=d***@example.com HTTP/1.1" 200 OK'


def test_uvicorn_startup_line_keeps_its_number():
    from uvicorn.logging import DefaultFormatter

    record = logging.LogRecord("uvicorn.error", logging.INFO, __file__, 1, "Started server process [%d]", (4321,), None)
    line = DefaultFormatter("%(levelprefix)s %(message)s", use_colors=False).format(_filtered(record))
    assert line.endswith("Started server process [4321]")


def test_args_keep_their_shape_and_are_masked_one_by_one():
    record = _filtered(
        logging.LogRecord("x", logging.INFO, __file__, 1, "%s owes %d (%s)", ("dana@example.com", 3, None), None)
    )
    assert record.args == ("d***@example.com", 3, None)
    assert record.getMessage() == "d***@example.com owes 3 (None)"

    record = _filtered(logging.LogRecord("x", logging.INFO, __file__, 1, "%(who)s", ({"who": "Bearer abc123"},), None))
    assert record.getMessage() == "Bearer [REDACTED]"


def test_exceptions_passed_as_arguments_are_masked():
    record = _filtered(
        logging.LogRecord("x", logging.INFO, __file__, 1, "failed: %s", (ValueError("user moshe@example.com"),), None)
    )
    assert "moshe@example.com" not in record.getMessage()


# --- describe_error (task 1.3.4.2) -----------------------------------------------------------


def test_describe_error_never_includes_the_input():
    from pydantic import BaseModel, ValidationError

    class Letter(BaseModel):
        opening: str
        arguments: list[str]

    try:
        Letter.model_validate({"opening": 5, "arguments": "My answer to question 3 was correct, ID 123456782"})
    except ValidationError as e:
        text = log_privacy.describe_error(e)
    assert "opening: string_type" in text and "arguments: list_type" in text
    assert "My answer" not in text and "123456782" not in text


def test_describe_error_for_json_and_other_errors():
    import json

    try:
        json.loads('{"opening": "Dear Dr. Cohen, my answer')
    except json.JSONDecodeError as e:
        text = log_privacy.describe_error(e)
    assert text.startswith("JSONDecodeError at line 1") and "Cohen" not in text
    assert log_privacy.describe_error(RuntimeError("student text here")) == "RuntimeError"


def test_a_bad_letter_from_gemini_is_logged_without_its_text(caplog):
    from app import appeal_letter
    from app.appeal import AnalysisUnavailable

    caplog.set_level(logging.WARNING)
    with pytest.raises(AnalysisUnavailable):
        appeal_letter.parse_draft(
            '{"opening": "I wrote that the answer is 42", "arguments": "not a list", "request": ""}'
        )
    assert "Gemini letter was not valid JSON" in caplog.text
    assert "answer is 42" not in caplog.text and "not a list" not in caplog.text
