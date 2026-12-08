"""Tests for the AI Gateway (User Story 5.1.1, AB#35).

Gemini is replaced by a fake client, so the tests need no key and no internet.
"""
import logging
import pathlib
import re

import pytest
from google import genai

from app import ai_gateway
from app.config import Settings

APP_DIR = pathlib.Path(ai_gateway.__file__).parent


def settings(**overrides) -> Settings:
    values = {"supabase_url": "", "gemini_api_key": "test-key", "gemini_model": "test-model", **overrides}
    return Settings(_env_file=None, **values)


class FakeModels:
    def __init__(self, answers):
        self.answers = list(answers)
        self.calls = []

    def generate_content(self, **kwargs):
        self.calls.append(kwargs)
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


class FakeClient:
    def __init__(self, answers):
        self.models = FakeModels(answers)


def test_client_uses_the_key_and_timeout_from_the_settings(monkeypatch):
    seen = {}
    monkeypatch.setattr(genai, "Client", lambda **kwargs: seen.update(kwargs) or "client")

    assert ai_gateway.client(settings(gemini_timeout_seconds=12)) == "client"
    assert seen["api_key"] == "test-key"
    assert seen["http_options"].timeout == 12_000


def test_no_api_key_means_unavailable_and_no_client(monkeypatch):
    monkeypatch.setattr(genai, "Client", lambda **kwargs: pytest.fail("must not create a client"))

    assert ai_gateway.is_available(settings(gemini_api_key="")) is False
    with pytest.raises(ai_gateway.GatewayUnavailable):
        ai_gateway.client(settings(gemini_api_key=""))


def test_generate_sends_the_model_contents_and_config():
    fake = FakeClient(["answer"])

    response = ai_gateway.generate(fake, settings(), "hello", {"temperature": 0}, purpose="test")

    assert response == "answer"
    assert fake.models.calls == [{"model": "test-model", "contents": "hello", "config": {"temperature": 0}}]


def test_a_busy_server_is_retried_once():
    fake = FakeClient([RuntimeError("503 UNAVAILABLE"), "answer"])

    assert ai_gateway.generate(fake, settings(), "x", None, purpose="test", retry_delay=0) == "answer"
    assert len(fake.models.calls) == 2


def test_a_server_busy_every_time_raises_to_the_caller_after_the_last_attempt():
    fake = FakeClient([RuntimeError("503 UNAVAILABLE")] * 3)

    with pytest.raises(RuntimeError):
        ai_gateway.generate(fake, settings(), "x", None, purpose="test", retry_delay=0)
    assert len(fake.models.calls) == 3  # GEMINI_MAX_ATTEMPTS (US 5.1.3)


def test_other_errors_are_not_retried():
    fake = FakeClient([RuntimeError("400 INVALID_ARGUMENT"), "never used"])

    with pytest.raises(RuntimeError, match="INVALID_ARGUMENT"):
        ai_gateway.generate(fake, settings(), "x", None, purpose="test", retry_delay=0)
    assert len(fake.models.calls) == 1


def test_the_prompt_is_never_logged(caplog):
    caplog.set_level(logging.DEBUG)
    secret_prompt = "student 123456782 answer text"

    ai_gateway.generate(FakeClient(["ok"]), settings(), secret_prompt, None, purpose="test")

    assert "test" in caplog.text  # the purpose is logged
    assert secret_prompt not in caplog.text


def test_no_module_calls_gemini_outside_the_gateway():
    """'No direct Gemini calls elsewhere': only ai_gateway.py may import the SDK or call the model."""
    forbidden = re.compile(
        r"from google import genai|import google\.genai|from google\.genai|genai\.Client|generate_content\("
    )
    offenders = [
        path.name
        for path in APP_DIR.rglob("*.py")
        if path.name != "ai_gateway.py" and forbidden.search(path.read_text(encoding="utf-8"))
    ]
    assert offenders == []


# --- graceful handling of AI errors (User Story 5.1.3, AB#37, task 126) ---------------------------

from google.genai import errors as genai_errors  # noqa: E402


class FakeTimeout(Exception):
    """What httpx raises when Gemini doesn't answer in time (its class name ends in Timeout)."""


FakeTimeout.__name__ = "ReadTimeout"


@pytest.fixture(autouse=True)
def _fresh_counts():
    ai_gateway.reset_error_counts()
    yield
    ai_gateway.reset_error_counts()


@pytest.fixture
def sleeps(monkeypatch):
    waited = []
    monkeypatch.setattr(ai_gateway.time, "sleep", waited.append)
    return waited


@pytest.mark.parametrize(
    "error, kind",
    [
        (FakeTimeout("read operation timed out"), "timeout"),
        (TimeoutError(), "timeout"),
        (RuntimeError("504 DEADLINE_EXCEEDED"), "timeout"),
        (RuntimeError("503 UNAVAILABLE. The model is overloaded."), "busy"),
        (genai_errors.ServerError(500, {"error": {"message": "internal", "status": "INTERNAL"}}), "busy"),
        (genai_errors.ClientError(429, {"error": {"message": "quota", "status": "RESOURCE_EXHAUSTED"}}), "quota"),
        (
            genai_errors.ClientError(400, {"error": {"message": "API key not valid", "status": "INVALID_ARGUMENT"}}),
            "auth",
        ),
        (RuntimeError("403 PERMISSION_DENIED"), "auth"),
        (ValueError("something else"), "other"),
    ],
)
def test_errors_are_sorted_by_kind(error, kind):
    assert ai_gateway.error_kind(error) == kind


def test_retries_back_off_exponentially(sleeps, monkeypatch):
    monkeypatch.setattr(ai_gateway.random, "uniform", lambda a, b: 0)  # no jitter
    fake = FakeClient([RuntimeError("503 UNAVAILABLE"), RuntimeError("503 UNAVAILABLE"), "answer"])

    assert ai_gateway.generate(fake, settings(), "x", None, purpose="test", retry_delay=1) == "answer"
    assert sleeps == [1, 2]
    assert ai_gateway.error_counts()["failed_calls"] == {}  # it worked in the end: not a failure


def test_jitter_adds_at_most_a_quarter(sleeps):
    fake = FakeClient([RuntimeError("503 UNAVAILABLE"), "answer"])
    ai_gateway.generate(fake, settings(), "x", None, purpose="test", retry_delay=2)
    assert 2 <= sleeps[0] <= 2.5


@pytest.mark.parametrize(
    "error",
    [
        genai_errors.ClientError(429, {"error": {"message": "quota", "status": "RESOURCE_EXHAUSTED"}}),
        RuntimeError("400 API key not valid"),
        ValueError("a bug"),
    ],
)
def test_errors_a_retry_cannot_fix_are_not_retried(sleeps, error):
    fake = FakeClient([error, "unused"])
    with pytest.raises(type(error)):
        ai_gateway.generate(fake, settings(), "x", None, purpose="test", retry_delay=1)
    assert len(fake.models.calls) == 1 and sleeps == []


def test_no_retry_that_would_pass_the_total_time_budget(sleeps):
    # A call that timed out took the whole per-call timeout; a second one would end after the budget.
    fake = FakeClient([FakeTimeout("timed out"), "unused"])
    slow = settings(gemini_timeout_seconds=25, gemini_total_seconds=45)
    clock = iter([0.0, 25.0, 25.0])  # start, after the first call, ...
    original = ai_gateway.time.perf_counter
    ai_gateway.time.perf_counter = lambda: next(clock, 25.0)
    try:
        with pytest.raises(FakeTimeout):
            ai_gateway.generate(fake, slow, "x", None, purpose="test", retry_delay=1)
    finally:
        ai_gateway.time.perf_counter = original
    assert len(fake.models.calls) == 1 and sleeps == []


def test_max_attempts_comes_from_the_settings(sleeps):
    fake = FakeClient([RuntimeError("503 UNAVAILABLE")] * 5)
    with pytest.raises(RuntimeError):
        ai_gateway.generate(fake, settings(gemini_max_attempts=1), "x", None, purpose="test", retry_delay=0)
    assert len(fake.models.calls) == 1


def test_a_failure_is_logged_with_its_kind_and_counted_never_the_prompt(sleeps, caplog):
    fake = FakeClient([FakeTimeout("timed out")] * 3)
    with caplog.at_level(logging.INFO, logger="app.ai_gateway"):
        with pytest.raises(FakeTimeout) as raised:
            ai_gateway.generate(fake, settings(), "secret prompt 123456782", None, purpose="chat", retry_delay=0)

    assert raised.value.ai_error_kind == "timeout"
    failure = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert len(failure) == 1
    assert "chat" in failure[0] and "kind=timeout" in failure[0] and "attempts=3" in failure[0]
    assert all("secret prompt" not in r.getMessage() for r in caplog.records)

    counts = ai_gateway.error_counts()
    assert counts["failed_calls"] == {"timeout": 1}
    assert counts["last_failure_at"] is not None


@pytest.mark.parametrize(
    "error, expected",
    [
        (FakeTimeout("timed out"), "taking too long"),
        (RuntimeError("503 UNAVAILABLE"), "busy right now"),
        (RuntimeError("429 RESOURCE_EXHAUSTED"), "usage limit"),
        (RuntimeError("400 API key not valid"), "DEFAULT"),
        (ValueError("a bug with details"), "DEFAULT"),
    ],
)
def test_student_messages_by_kind_and_never_the_error(error, expected):
    message = ai_gateway.student_message(error, "DEFAULT")
    assert expected in message
    assert "API key" not in message and "details" not in message


def test_student_message_looks_at_the_wrapped_error():
    try:
        try:
            raise RuntimeError("503 UNAVAILABLE")
        except RuntimeError as inner:
            raise KeyError("wrapper") from inner
    except KeyError as outer:
        assert "busy" in ai_gateway.student_message(outer, "DEFAULT")


def test_health_shows_the_ai_error_counts(sleeps):
    from fastapi.testclient import TestClient

    from app import main

    fake = FakeClient([RuntimeError("429 RESOURCE_EXHAUSTED")])
    with pytest.raises(RuntimeError):
        ai_gateway.generate(fake, settings(), "x", None, purpose="test", retry_delay=0)

    body = TestClient(main.app).get("/health").json()
    assert body["ai_errors"]["failed_calls"] == {"quota": 1}


def test_with_the_default_settings_a_timeout_gets_one_retry(sleeps, monkeypatch):
    """Review of PR #89: with timeout 25 and total 45 a timed-out call was never retried (25 + 1 + 25 > 45)."""
    defaults = settings()
    monkeypatch.setattr(ai_gateway.random, "uniform", lambda a, b: b)  # the longest jitter
    t = defaults.gemini_timeout_seconds
    clock = iter([0.0, t, t + 1.25 + t, t + 1.25 + t])  # start, first timeout, second timeout, ...
    monkeypatch.setattr(ai_gateway.time, "perf_counter", lambda: next(clock))
    fake = FakeClient([FakeTimeout("timed out"), FakeTimeout("timed out"), "unused"])

    with pytest.raises(FakeTimeout) as raised:
        ai_gateway.generate(fake, defaults, "x", None, purpose="test", retry_delay=1)

    assert len(fake.models.calls) == 2  # one retry, and no third call that would end after the budget
    assert sleeps == [1.25]
    assert raised.value.ai_error_kind == "timeout"
