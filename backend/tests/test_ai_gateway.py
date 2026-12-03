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


def test_a_server_busy_twice_raises_to_the_caller():
    fake = FakeClient([RuntimeError("503 UNAVAILABLE"), RuntimeError("503 UNAVAILABLE")])

    with pytest.raises(RuntimeError):
        ai_gateway.generate(fake, settings(), "x", None, purpose="test", retry_delay=0)
    assert len(fake.models.calls) == 2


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
