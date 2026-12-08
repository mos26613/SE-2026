"""Tests for the streamed appeal letter (User Story 5.4.3, AB#49, tasks 171-174).

Gemini is replaced by a fake that answers in pieces. Run:  python -m pytest -v tests/test_appeal_letter_stream.py
"""
import json
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app import ai_quota, appeal, appeal_letter, main
from app.config import get_settings
from tests.test_appeal import settings
from tests.test_appeal_letter import DRAFT, LETTER_BODY, TEXT

URL = "/api/appeals/letter/stream"


class FakeStreamingGemini:
    """generate_content_stream() answers with the pieces given (an Exception in the list is raised there)."""

    def __init__(self, *answers):
        self.answers = list(answers)  # each answer: a list of pieces, or an Exception raised at once
        self.calls = []
        self.models = SimpleNamespace(generate_content_stream=self._stream)

    def _stream(self, model, contents, config):
        self.calls.append({"contents": contents, "config": config})
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer

        def pieces():
            for i, piece in enumerate(answer):
                if isinstance(piece, Exception):
                    raise piece
                usage = SimpleNamespace(prompt_token_count=100, candidates_token_count=50, total_token_count=150)
                yield SimpleNamespace(text=piece, usage_metadata=usage if i == len(answer) - 1 else None)

        return pieces()


def chunked(text: str, size: int = 20) -> list[str]:
    return [text[i:i + size] for i in range(0, len(text), size)]


@pytest.fixture
def fake(monkeypatch):
    from google import genai

    def install(*answers):
        client = FakeStreamingGemini(*answers)
        monkeypatch.setattr(genai, "Client", lambda **kwargs: client)
        monkeypatch.setattr(appeal, "RETRY_DELAY_SECONDS", 0)
        return client

    return install


@pytest.fixture
def usage():
    store = ai_quota.MemoryUsageStore()
    main.app.dependency_overrides[ai_quota.get_usage_store] = lambda: store
    yield store
    main.app.dependency_overrides.pop(ai_quota.get_usage_store, None)


@pytest.fixture
def client(usage):
    main.app.dependency_overrides[get_settings] = lambda: settings()
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def events(response) -> list[tuple[str, dict]]:
    out = []
    for block in response.text.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.splitlines())
        out.append((lines["event"], json.loads(lines["data"])))
    return out


def test_the_letter_arrives_in_parts_then_done(client, fake, usage):
    fake(chunked(TEXT))
    r = client.post(URL, json=LETTER_BODY)
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/event-stream")
    got = events(r)
    names = [name for name, _ in got]
    assert names[-1] == "done" and names.count("partial") >= 3 and "error" not in names
    first = got[0][1]["letter"]
    assert appeal_letter.GREETING in first and appeal_letter.SIGN_OFF in first  # the frame comes at once
    # The letter only grows, and the finished one equals what POST /letter would answer.
    partials = [data["letter"] for name, data in got if name == "partial"]
    assert DRAFT["request"] in partials[-1]
    done = got[-1][1]
    assert done["blanks"] == appeal_letter.BLANKS
    assert DRAFT["opening"] in done["letter"] and DRAFT["request"] in done["letter"]
    assert "OPENING" not in done["letter"] and all("ARGUMENT" not in p for p in partials)
    # One usage row with the tokens of the whole answer.
    assert len(usage.rows) == 1
    row = usage.rows[0]
    assert (row["purpose"], row["succeeded"], row["total_tokens"]) == ("appeal-letter", True, 150)
    assert r.headers[ai_quota.REMAINING_HEADER] == str(settings().ai_daily_request_limit - 1)


def test_streaming_matches_the_plain_endpoint(client, fake, monkeypatch):
    fake(chunked(TEXT, 7))
    streamed = events(client.post(URL, json=LETTER_BODY))[-1][1]
    from tests.test_appeal_letter import FakeGemini
    from google import genai
    monkeypatch.setattr(genai, "Client", lambda **kwargs: FakeGemini(TEXT))
    assert client.post("/api/appeals/letter", json=LETTER_BODY).json() == streamed


def test_a_cut_off_letter_ends_with_a_retryable_error(client, fake, usage):
    fake(chunked(TEXT.split("REQUEST:")[0]))
    got = events(client.post(URL, json=LETTER_BODY))
    assert got[-1] == ("error", {"detail": appeal_letter.UNAVAILABLE, "retryable": True})
    assert "done" not in [name for name, _ in got]
    assert usage.rows[0]["succeeded"] is False


def test_an_error_mid_stream_is_not_retried(client, fake):
    gemini = fake(["OPENING:\nפתיחה\n", RuntimeError("503 UNAVAILABLE")], chunked(TEXT))
    got = events(client.post(URL, json=LETTER_BODY))
    assert got[-1][0] == "error" and got[-1][1]["retryable"] is True
    assert len(gemini.calls) == 1  # the student was already reading: Try again is theirs to press


def test_busy_gemini_before_the_first_piece_is_retried(client, fake):
    gemini = fake(RuntimeError("503 UNAVAILABLE"), chunked(TEXT))
    got = events(client.post(URL, json=LETTER_BODY))
    assert got[-1][0] == "done"
    assert len(gemini.calls) == 2


def test_a_model_without_thinking_levels_falls_back(client, fake):
    gemini = fake(RuntimeError("400 thinking_level is not supported"), chunked(TEXT))
    assert events(client.post(URL, json=LETTER_BODY))[-1][0] == "done"
    assert gemini.calls[0]["config"].thinking_config is not None
    assert gemini.calls[1]["config"].thinking_config is None


def test_config_is_plain_text_with_a_length_cap(client, fake):
    gemini = fake(chunked(TEXT))
    client.post(URL, json=LETTER_BODY)
    config = gemini.calls[0]["config"]
    assert config.response_schema is None
    assert config.max_output_tokens == appeal_letter.LETTER_MAX_OUTPUT_TOKENS
    assert config.thinking_config.thinking_level.name == settings().gemini_thinking_level.upper()


def test_over_the_quota_is_a_plain_429_before_any_stream(client, fake, usage):
    gemini = fake(chunked(TEXT))
    for _ in range(settings().ai_daily_request_limit):
        usage.record("dev-user", {"purpose": "chat", "model": "m", "input_tokens": 0, "output_tokens": 0,
                                  "total_tokens": 0, "succeeded": True})
    from app.auth import CurrentUser, get_current_user
    main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id="dev-user", access_token="")
    r = client.post(URL, json=LETTER_BODY)
    assert r.status_code == 429
    assert r.headers[ai_quota.REMAINING_HEADER] == "0"
    assert gemini.calls == []


def test_without_gemini_key(fake, usage):
    fake([])
    main.app.dependency_overrides[get_settings] = lambda: settings(gemini_api_key="")
    try:
        got = events(TestClient(main.app).post(URL, json=LETTER_BODY))
    finally:
        main.app.dependency_overrides.clear()
    assert got[-1][0] == "error"


@pytest.mark.parametrize("confirmed", [False, "yes"])
def test_nothing_is_sent_without_confirmation(client, fake, confirmed):
    gemini = fake([])
    assert client.post(URL, json={**LETTER_BODY, "confirmed": confirmed}).status_code == 422
    assert gemini.calls == []


def test_login_is_required(fake):
    fake([])
    main.app.dependency_overrides[get_settings] = lambda: settings(supabase_url="https://x.supabase.co")
    try:
        assert TestClient(main.app).post(URL, json=LETTER_BODY).status_code == 401
    finally:
        main.app.dependency_overrides.clear()


def test_our_own_code_adds_little_time(client, fake):
    """Task 173: with an instant Gemini, the server's part of the 5 seconds is small."""
    fake(chunked(TEXT))
    client.post(URL, json=LETTER_BODY)  # warm up
    fake(chunked(TEXT))
    started = time.perf_counter()
    got = events(client.post(URL, json=LETTER_BODY))
    assert got[-1][0] == "done"
    assert time.perf_counter() - started < 0.2
