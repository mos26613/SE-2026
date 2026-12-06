"""How the backend writes its logs (User Story 3.2.4, AB#402).

One format for every log line, with an exact UTC timestamp:

    2026-12-03T18:04:11.532Z INFO task-api: Sync finished: user=... received=12 ...

Two settings, from the environment or .env (see config.py):

- LOG_LEVEL   DEBUG / INFO / WARNING / ERROR (default INFO)
- LOG_FORMAT  text (default, easy to read in `docker compose logs`) or json (one JSON object per
              line, for a log service). In JSON the fields given with `extra=` (for example the
              counts of a sync) are separate keys, so they can be searched without parsing text.

Personal data is still masked in every line by log_privacy (US 1.3.4): `configure_logging()` installs
its filter, and the JSON formatter masks the `extra=` values too, which the filter does not see.
"""
from __future__ import annotations

import json
import logging
import time

from . import log_privacy

TEXT_FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"
# The loggers that get our format. uvicorn sets up its own handlers when it starts, after this module
# is imported, so main.py calls configure_logging() again on startup.
FORMATTED_LOGGERS = ("", "uvicorn", "uvicorn.access")

# Attributes every LogRecord has. Anything else on a record came from `extra=`, except uvicorn's
# `color_message` (the same message with terminal colour codes), which is left out too.
_STANDARD_ATTRS = set(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {
    "message", "asctime", "taskName", "color_message",
}


class UTCFormatter(logging.Formatter):
    """Text lines with an ISO-8601 UTC timestamp, to the millisecond."""

    converter = time.gmtime

    def formatTime(self, record: logging.LogRecord, datefmt: str | None = None) -> str:
        return time.strftime("%Y-%m-%dT%H:%M:%S", self.converter(record.created)) + f".{int(record.msecs):03d}Z"


class JSONFormatter(UTCFormatter):
    """One JSON object per line: time, level, logger, message, the `extra=` fields and the traceback."""

    def format(self, record: logging.LogRecord) -> str:
        entry = {
            "time": self.formatTime(record),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key, value in vars(record).items():
            if key not in _STANDARD_ATTRS and not key.startswith("_"):
                entry[key] = _safe_value(value)
        if record.exc_info and not record.exc_text:
            record.exc_text = self.formatException(record.exc_info)
        if record.exc_text:
            entry["traceback"] = log_privacy.sanitize(record.exc_text)
        return json.dumps(entry, ensure_ascii=False, default=str)


def _safe_value(value):
    """An `extra=` value with personal data masked. Numbers, booleans and None stay as they are."""
    if value is None or isinstance(value, (bool, int, float)):
        return value
    return log_privacy.sanitize(str(value))


def make_formatter(log_format: str) -> logging.Formatter:
    return JSONFormatter() if log_format == "json" else UTCFormatter(TEXT_FORMAT)


def configure_logging(level: str = "INFO", log_format: str = "text") -> None:
    """Set the level and the format of the backend's logs. Safe to call more than once.

    The root logger gets one stream handler (if it has none yet) and the level. The handlers of the
    root and uvicorn loggers get the formatter, and every handler gets the privacy filter.
    """
    root = logging.getLogger()
    if not root.handlers:
        root.addHandler(logging.StreamHandler())
    root.setLevel(level.upper())

    formatter = make_formatter(log_format)
    for name in FORMATTED_LOGGERS:
        for handler in logging.getLogger(name).handlers:
            if _is_test_capture(handler):
                continue
            handler.setFormatter(formatter)
    log_privacy.install()


def _is_test_capture(handler: logging.Handler) -> bool:
    # pytest's caplog handlers keep their own format, so the tests can read plain messages.
    return type(handler).__module__.startswith("_pytest")
