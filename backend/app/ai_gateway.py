"""The AI Gateway: the one place in the backend that talks to Gemini (User Story 5.1.1, AB#35).

Every AI feature (the task filter in ai_filter.py, the study assistant in chat.py, the appeal
analysis and letter in appeal.py / appeal_letter.py) builds its own prompt and config, and then
calls Gemini only through this module. That gives one controlled entry point:

- The API key is read only from the settings (GEMINI_API_KEY in the environment / .env, never in code).
- One client setup: the same timeout everywhere.
- One retry rule: a transient error ("Google is busy") is retried once after a short wait.
- One log line per call (purpose, model, how long it took), and never the prompt or the answer,
  which can hold the student's data.
- Token tracking (US 5.1.2, AB#36): the tokens of every call go to the request's meter (ai_quota.py).

Rule for new code: do not import google.genai or create a genai.Client anywhere else.
tests/test_ai_gateway.py checks this.

The SDK is imported inside the functions, not at the top of the file, so the server starts and
the tests run even without the google-genai package, and tests can replace genai.Client.
"""
import logging
import time
from typing import Any

from . import ai_quota
from .config import Settings

log = logging.getLogger(__name__)

# Errors that usually mean "Google is busy right now" and are worth one more try.
TRANSIENT_MARKERS = ("500", "503", "504", "DEADLINE_EXCEEDED", "UNAVAILABLE", "INTERNAL")
DEFAULT_RETRY_DELAY_SECONDS = 2.0


class GatewayUnavailable(RuntimeError):
    """The gateway cannot call Gemini at all (no API key configured)."""


def is_available(settings: Settings) -> bool:
    return bool(settings.gemini_api_key)


def is_transient(error: Exception) -> bool:
    text = str(error)
    return any(marker in text for marker in TRANSIENT_MARKERS)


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
    logs ("task-filter", "chat", "appeal"...). A transient error is retried once after
    `retry_delay` seconds; any other error is raised to the caller, which decides what the
    student sees.
    """

    def call() -> Any:
        return gemini.models.generate_content(model=settings.gemini_model, contents=contents, config=config)

    started = time.perf_counter()
    try:
        try:
            response = call()
        except Exception as e:
            if not is_transient(e):
                raise
            log.info("Gemini busy for %s (%s), retrying once in %.0fs", purpose, str(e)[:60], retry_delay)
            time.sleep(retry_delay)
            response = call()
    except Exception as e:
        log.warning("AI gateway: %s call to %s failed: %s", purpose, settings.gemini_model, str(e)[:200])
        raise
    # Token tracking for the daily quota (US 5.1.2): added to the meter of the request in progress, if any.
    ai_quota.record_call(response, settings.gemini_model)
    log.info(
        "AI gateway: %s call to %s took %.0f ms", purpose, settings.gemini_model, (time.perf_counter() - started) * 1000
    )
    return response
