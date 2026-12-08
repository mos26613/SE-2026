"""The AI Gateway: the one place in the backend that talks to Gemini (User Story 5.1.1, AB#35).

Every AI feature (the task filter in ai_filter.py, the study assistant in chat.py, the appeal
analysis and letter in appeal.py / appeal_letter.py) builds its own prompt and config, and then
calls Gemini only through this module. That gives one controlled entry point:

- The API key is read only from the settings (GEMINI_API_KEY in the environment / .env, never in code).
- One client setup: the same timeout everywhere.
- One retry rule (US 5.1.3, AB#37): a transient error ("Google is busy", a timeout) is retried
  with exponential backoff, up to GEMINI_MAX_ATTEMPTS calls, and never past GEMINI_TOTAL_SECONDS
  for the whole request, so a student never waits for minutes. Errors that a retry can't fix (a
  bad key, the quota, blocked content) are not retried.
- One log line per call (purpose, model, how long it took), and never the prompt or the answer,
  which can hold the student's data. A failed call logs its kind (timeout / busy / quota / auth /
  other) and how many attempts were made, and is counted for GET /health (error_counts()).
- One set of messages for the student per kind of error (student_message()).
- Token tracking (US 5.1.2, AB#36): the tokens of every call go to the request's meter (ai_quota.py).

Rule for new code: do not import google.genai or create a genai.Client anywhere else.
tests/test_ai_gateway.py checks this.

The SDK is imported inside the functions, not at the top of the file, so the server starts and
the tests run even without the google-genai package, and tests can replace genai.Client.
"""
import logging
import random
import threading
import time
from collections import Counter
from typing import Any, Iterator

from . import ai_quota
from .config import Settings

log = logging.getLogger(__name__)

# Errors that usually mean "Google is busy right now" and are worth another try.
TRANSIENT_MARKERS = ("500", "503", "504", "DEADLINE_EXCEEDED", "UNAVAILABLE", "INTERNAL")
TIMEOUT_MARKERS = ("DEADLINE_EXCEEDED", "timed out", "timeout", "Timeout")
QUOTA_MARKERS = ("429", "RESOURCE_EXHAUSTED")
AUTH_MARKERS = ("401", "403", "API key", "API_KEY", "PERMISSION_DENIED", "UNAUTHENTICATED")
# The first retry waits this long, each next one twice as long (plus up to 25% jitter).
DEFAULT_RETRY_DELAY_SECONDS = 1.0

# The kinds of failure, for the logs, /health and the student's message.
TIMEOUT, BUSY, QUOTA, AUTH, OTHER = "timeout", "busy", "quota", "auth", "other"
RETRIED_KINDS = {TIMEOUT, BUSY}

# What the student sees for each kind. Safe to show: they never contain the error itself.
STUDENT_MESSAGES = {
    TIMEOUT: "The assistant is taking too long to answer right now. Please try again in a minute.",
    BUSY: "The assistant is busy right now. Please try again in a minute.",
    QUOTA: "The assistant has reached its usage limit for now. Please try again later.",
}

_errors: Counter = Counter()
_errors_lock = threading.Lock()
_last_error_at: float | None = None


class GatewayUnavailable(RuntimeError):
    """The gateway cannot call Gemini at all (no API key configured)."""


def is_available(settings: Settings) -> bool:
    return bool(settings.gemini_api_key)


def is_transient(error: Exception) -> bool:
    return error_kind(error) in RETRIED_KINDS


def error_kind(error: BaseException) -> str:
    """timeout / busy / quota / auth / other, from the SDK's status code or the error's text."""
    if isinstance(error, TimeoutError) or "Timeout" in type(error).__name__:
        return TIMEOUT
    code = getattr(error, "code", None)
    text = f"{code} {error}" if isinstance(code, int) else str(error)
    if any(marker in text for marker in TIMEOUT_MARKERS):
        return TIMEOUT
    if any(marker in text for marker in QUOTA_MARKERS):
        return QUOTA
    if any(marker in text for marker in AUTH_MARKERS):
        return AUTH
    if any(marker in text for marker in TRANSIENT_MARKERS):
        return BUSY
    return OTHER


def student_message(error: BaseException, default: str) -> str:
    """The message for the student when an AI call failed with `error` (or anything it wraps).

    Timeouts, a busy server and the quota get their own message; anything else (a bad key, a bug)
    gets the feature's `default`, so no internal detail ever reaches the student."""
    seen = set()
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        kind = getattr(error, "ai_error_kind", None) or error_kind(error)
        if kind in STUDENT_MESSAGES:
            return STUDENT_MESSAGES[kind]
        error = error.__cause__
    return default


def error_counts() -> dict:
    """Failed AI calls since the server started, by kind, for GET /health (task 125)."""
    with _errors_lock:
        return {"failed_calls": dict(_errors), "last_failure_at": _last_error_at}


def reset_error_counts() -> None:
    global _last_error_at
    with _errors_lock:
        _errors.clear()
        _last_error_at = None


def _count_error(kind: str) -> None:
    global _last_error_at
    with _errors_lock:
        _errors[kind] += 1
        _last_error_at = time.time()


def types() -> Any:
    """The SDK's types module (GenerateContentConfig, Content, Part, Tool...), for building configs."""
    from google.genai import types as genai_types

    return genai_types


def client(settings: Settings) -> Any:
    """A Gemini client with the project's settings. Raises GatewayUnavailable without an API key."""
    if not is_available(settings):
        raise GatewayUnavailable("GEMINI_API_KEY is not set")
    from google import genai

    return genai.Client(
        api_key=settings.gemini_api_key,
        http_options=types().HttpOptions(timeout=int(settings.gemini_timeout_seconds * 1000)),
    )


def generate(
    gemini: Any,
    settings: Settings,
    contents: Any,
    config: Any,
    *,
    purpose: str,
    retry_delay: float = DEFAULT_RETRY_DELAY_SECONDS,
) -> Any:
    """Make one generate_content call through the gateway and return the SDK's response.

    `gemini` is a client from client(); a feature that makes several calls in one request
    (the chat's function-call rounds) reuses the same client. `purpose` is a short name for the
    logs ("task-filter", "chat", "appeal"...). A timeout or a busy server is retried with
    exponential backoff (`retry_delay`, then twice that...), up to settings.gemini_max_attempts
    calls, and only while another attempt still fits in settings.gemini_total_seconds. The last
    error is raised to the caller with `ai_error_kind` set on it; the caller decides what the
    student sees (student_message() has the standard texts).
    """

    def call() -> Any:
        return gemini.models.generate_content(model=settings.gemini_model, contents=contents, config=config)

    started = time.perf_counter()
    attempt = 0
    while True:
        attempt += 1
        try:
            response = call()
            break
        except Exception as e:
            delay = _retry_delay_or_none(e, attempt, started, settings, retry_delay, purpose)
            if delay is None:
                _fail(e, attempt, started, settings, purpose)
                raise
            time.sleep(delay)
    # Token tracking for the daily quota (US 5.1.2): added to the meter of the request in progress, if any.
    ai_quota.record_call(response, settings.gemini_model)
    _log_done(started, attempt, settings, purpose)
    return response


def generate_stream(
    gemini: Any,
    settings: Settings,
    contents: Any,
    config: Any,
    *,
    purpose: str,
    retry_delay: float = DEFAULT_RETRY_DELAY_SECONDS,
) -> Iterator[Any]:
    """Like generate(), but yields the response chunks while Gemini writes them (US 5.4.3, AB#49).

    The same retry rules apply until the first chunk arrives. After that the student is already
    reading the answer, so an error is raised to the caller (with `ai_error_kind`), never retried.
    The tokens of the whole answer (on its last chunk) go to the request's meter, as in generate().
    """
    started = time.perf_counter()
    attempt = 0
    while True:
        attempt += 1
        try:
            chunks = iter(gemini.models.generate_content_stream(
                model=settings.gemini_model, contents=contents, config=config
            ))
            first = next(chunks, None)
            break
        except Exception as e:
            delay = _retry_delay_or_none(e, attempt, started, settings, retry_delay, purpose)
            if delay is None:
                _fail(e, attempt, started, settings, purpose)
                raise
            time.sleep(delay)
    # Each chunk's usage_metadata counts the whole answer so far, so the last one that has it is the
    # total. It is recorded however the stream ends: a student who closes the page half way still
    # used those tokens (the request itself then counts as failed, as for any other failure).
    counted = first if getattr(first, "usage_metadata", None) else None
    try:
        if first is not None:
            yield first
        for chunk in chunks:
            if getattr(chunk, "usage_metadata", None):
                counted = chunk
            yield chunk
    except GeneratorExit:  # the caller stopped reading: not a failure
        raise
    except Exception as e:
        _fail(e, attempt, started, settings, purpose)
        raise
    finally:
        if counted is not None:
            ai_quota.record_call(counted, settings.gemini_model)
    _log_done(started, attempt, settings, purpose)


def _retry_delay_or_none(
    error: Exception, attempt: int, started: float, settings: Settings, retry_delay: float, purpose: str
) -> float | None:
    """How long to wait before the next attempt, or None when there is none (US 5.1.3)."""
    kind = error_kind(error)
    delay = retry_delay * 2 ** (attempt - 1) * (1 + random.uniform(0, 0.25)) if retry_delay else 0.0
    elapsed = time.perf_counter() - started
    # Another attempt only if it can still finish within the request's time budget.
    fits = elapsed + delay + settings.gemini_timeout_seconds <= settings.gemini_total_seconds
    if kind in RETRIED_KINDS and attempt < settings.gemini_max_attempts and fits:
        log.info("Gemini %s for %s (attempt %d), retrying in %.1fs", kind, purpose, attempt, delay)
        return delay
    return None


def _fail(error: Exception, attempt: int, started: float, settings: Settings, purpose: str) -> None:
    """Count, log and mark a failed call; the caller re-raises the error."""
    kind = error_kind(error)
    _count_error(kind)
    log.warning(
        "AI gateway: %s call to %s failed: kind=%s attempts=%d after %.0f ms: %s",
        purpose, settings.gemini_model, kind, attempt, (time.perf_counter() - started) * 1000, str(error)[:200],
    )
    try:
        error.ai_error_kind = kind
    except AttributeError:  # an exception type that doesn't take new attributes
        pass


def _log_done(started: float, attempt: int, settings: Settings, purpose: str) -> None:
    log.info(
        "AI gateway: %s call to %s took %.0f ms (%d attempt%s)", purpose, settings.gemini_model,
        (time.perf_counter() - started) * 1000, attempt, "" if attempt == 1 else "s",
    )
