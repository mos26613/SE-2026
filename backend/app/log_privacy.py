"""Keep personal data out of the server logs (User Story 1.3.4, AB#241).

Every log line the backend writes to stdout passes through `SanitizingFilter`, which masks:

- email addresses           student@g.jct.ac.il       -> s***@g.jct.ac.il
- Authorization headers     Authorization: Bearer ... -> Authorization: [REDACTED]
- bearer tokens and JWTs    eyJhbGciOi...             -> [REDACTED_TOKEN]
- Israeli ID numbers        123456782                 -> [ID]   (9 digits standing alone)

The filter is attached to the handlers (not only to one logger), so it also covers log lines from
libraries (httpx, supabase, uvicorn) and from a `log.exception()` traceback. It changes only what is
written to the log, never the data the code works with.

`install()` is called once when the app starts (main.py). The rules are documented in
docs/security/logging-privacy.md.
"""
from __future__ import annotations

import json
import logging
import re

EMAIL = re.compile(r"\b([A-Za-z0-9])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b")
AUTH_HEADER = re.compile(
    r"(?i)\b(authorization|apikey|x-api-key)(['\"]?\s*[:=]\s*['\"]?)[^'\",\s}]+(?:\s+[^'\",\s}]+)?"
)
BEARER = re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+")
JWT = re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*")
ISRAELI_ID = re.compile(r"(?<![\d-])\d{9}(?![\d-])")

SANITIZED_LOGGERS = ("", "uvicorn", "uvicorn.error", "uvicorn.access")


def sanitize(text: str) -> str:
    """Mask personal data and secrets in one piece of text."""
    text = AUTH_HEADER.sub(lambda m: f"{m.group(1)}{m.group(2)}[REDACTED]", text)
    text = BEARER.sub("Bearer [REDACTED]", text)
    text = JWT.sub("[REDACTED_TOKEN]", text)
    text = EMAIL.sub(lambda m: f"{m.group(1)}***@{m.group(2)}", text)
    text = ISRAELI_ID.sub("[ID]", text)
    return text


def _clean_arg(value):
    """A log argument with personal data masked. Numbers and None stay as they are, so %d still works."""
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if isinstance(value, str):
        return sanitize(value)
    if isinstance(value, bytes):
        return sanitize(value.decode("utf-8", "replace"))
    return sanitize(str(value))  # exceptions and other objects: their text could hold an email


class SanitizingFilter(logging.Filter):
    """Masks personal data in each record without changing its shape. Never drops a record.

    The message template and every argument are cleaned one by one, and `args` keeps its type (tuple
    or dict). Formatters that read the arguments themselves, like uvicorn's access log
    (`"%s - "%s %s HTTP/%s" %d"` built from the args), keep working.
    """

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = sanitize(record.msg)
        if isinstance(record.args, tuple):
            record.args = tuple(_clean_arg(a) for a in record.args)
        elif isinstance(record.args, dict):
            record.args = {k: _clean_arg(v) for k, v in record.args.items()}
        if record.exc_info and not record.exc_text:
            record.exc_text = logging.Formatter().formatException(record.exc_info)
        if record.exc_text:
            record.exc_text = sanitize(record.exc_text)
            record.exc_info = None  # the formatter would print the raw traceback again
        if record.stack_info:
            record.stack_info = sanitize(record.stack_info)
        return True


def describe_error(error: BaseException) -> str:
    """What went wrong, without the data: for log lines about content we must not log.

    Pydantic errors list only the field and the error type (never `input_value`, which can quote the
    student's text or Gemini's answer); JSON errors give the position; anything else only its type.
    """
    from pydantic import ValidationError

    if isinstance(error, ValidationError):
        problems = [f"{'.'.join(str(part) for part in e['loc']) or '(root)'}: {e['type']}" for e in error.errors()[:5]]
        return f"ValidationError ({error.error_count()} errors): " + "; ".join(problems)
    if isinstance(error, json.JSONDecodeError):
        return f"JSONDecodeError at line {error.lineno} column {error.colno}"
    return type(error).__name__


_FILTER = SanitizingFilter()


def install(logger_names: tuple[str, ...] = SANITIZED_LOGGERS) -> None:
    """Attach the filter to every handler of the given loggers (root and uvicorn by default).

    Safe to call more than once. Handlers added later (e.g. by uvicorn after startup) are covered
    the next time it is called; main.py also calls it on startup for that reason.
    """
    for name in logger_names:
        for handler in logging.getLogger(name).handlers:
            if _FILTER not in handler.filters:
                handler.addFilter(_FILTER)
