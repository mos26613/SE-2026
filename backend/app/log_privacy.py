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

import logging
import re

EMAIL = re.compile(r"\b([A-Za-z0-9])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b")
AUTH_HEADER = re.compile(r"(?i)\b(authorization|apikey|x-api-key)(['\"]?\s*[:=]\s*['\"]?)[^'\",\s}]+(?:\s+[^'\",\s}]+)?")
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


class SanitizingFilter(logging.Filter):
    """Rewrites each record's final message (and traceback) with `sanitize()`. Never drops a record."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            message = record.getMessage()
        except Exception:  # a bad format string: keep what we have rather than lose the line
            message = str(record.msg)
        record.msg = sanitize(message)
        record.args = None
        if record.exc_info and not record.exc_text:
            record.exc_text = logging.Formatter().formatException(record.exc_info)
        if record.exc_text:
            record.exc_text = sanitize(record.exc_text)
            record.exc_info = None  # the formatter would print the raw traceback again
        if record.stack_info:
            record.stack_info = sanitize(record.stack_info)
        return True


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
