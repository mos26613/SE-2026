"""Tests for grounds for an appeal (User Story 5.4.1, AB#47, tasks 164-166).

Gemini is replaced by a fake. Run:  python -m pytest -v tests/test_appeal.py
"""
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from google import genai

from app import appeal, appeal_letter, main
from app.config import Settings, get_settings


def settings(**overrides) -> Settings:
    return Settings(_env_file=None, **{"supabase_url": "", "gemini_api_key": "test-key", **overrides})


class FakeGemini:
    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls = []
        self.models = SimpleNamespace(generate_content=self._generate)

    def _generate(self, model, contents, config):
        self.calls.append({"contents": contents, "config": config})
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return SimpleNamespace(text=answer)


@pytest.fixture
def fake(monkeypatch):
    def install(*answers):
        client = FakeGemini(*answers)
        monkeypatch.setattr(genai, "Client", lambda **kwargs: client)
        monkeypatch.setattr(appeal, "RETRY_DELAY_SECONDS", 0)
        return client

    return install


@pytest.fixture
def client():
    main.app.dependency_overrides[get_settings] = lambda: settings()
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


VALID = {
    "course": "מבני נתונים",
    "assignment": "תרגיל בית 3",
    "grader_comments": "סעיף 2: חסרה הוכחה לסיבוכיות. -10 נקודות. הוגש על ידי [הוסתר].",
    "my_answer": "סעיף 2: הסיבוכיות היא O(n log n) כי כל רמה בעץ עושה O(n) עבודה ויש log n רמות.",
    "confirmed": True,
}


def post(client, **changes):
    return client.post("/api/appeals/analyze", json={**VALID, **changes})


def test_analysis_comes_back(client, fake):
    gemini = fake("עילות אפשריות לערעור: ...")
    r = post(client)
    assert r.status_code == 200
    assert r.json() == {"analysis": "עילות אפשריות לערעור: ...", "has_grounds": True}
    sent = gemini.calls[0]["contents"]
    for field in ("course", "assignment", "grader_comments", "my_answer"):
        assert VALID[field] in sent
    assert "[הוסתר]" in sent  # the student's marks reach Gemini as the fixed word, nothing else


def test_the_english_marker_reaches_gemini_as_the_one_marker_the_prompt_names(client, fake):
    # Bug AB#626: in English the dashboard writes [hidden] where the student hid something.
    gemini = fake("ok")
    r = post(client, grader_comments="Missing proof. Graded by [hidden].", my_answer="Student [hidden], line 4.")
    assert r.status_code == 200
    sent = gemini.calls[0]["contents"]
    assert "Graded by [הוסתר]." in sent and "Student [הוסתר], line 4." in sent
    assert "[hidden]" not in sent


def test_instructions_ground_the_analysis_and_respect_hidden_parts(client, fake):
    gemini = fake("ok")
    post(client)
    prompt = gemini.calls[0]["config"].system_instruction
    assert "Never invent" in prompt
    assert "[הוסתר]" in prompt and "Never guess" in prompt
    assert "Do not write the appeal letter" in prompt


@pytest.mark.parametrize("confirmed", [False, None, "yes", 1])
def test_nothing_is_sent_without_confirmation(client, fake, confirmed):
    gemini = fake("unused")
    body = (
        {**VALID, "confirmed": confirmed}
        if confirmed is not None
        else {k: v for k, v in VALID.items() if k != "confirmed"}
    )
    r = client.post("/api/appeals/analyze", json=body)
    assert r.status_code == 422
    assert gemini.calls == []


@pytest.mark.parametrize("field", ["course", "assignment", "grader_comments", "my_answer"])
@pytest.mark.parametrize("value", ["", "   \n "])
def test_required_fields(client, fake, field, value):
    gemini = fake("unused")
    r = post(client, **{field: value})
    assert r.status_code == 422
    assert gemini.calls == []


@pytest.mark.parametrize(
    "field,limit",
    [("course", appeal.MAX_COURSE_CHARS), ("assignment", appeal.MAX_ASSIGNMENT_CHARS),
     ("grader_comments", appeal.MAX_COMMENTS_CHARS), ("my_answer", appeal.MAX_ANSWER_CHARS)],
)
def test_length_limits(client, fake, field, limit):
    fake("ok", "unused")
    assert post(client, **{field: "א" * limit}).status_code == 200
    assert post(client, **{field: "א" * (limit + 1)}).status_code == 422


def test_login_is_required(fake):
    fake("unused")
    main.app.dependency_overrides[get_settings] = lambda: settings(supabase_url="https://x.supabase.co")
    try:
        assert post(TestClient(main.app)).status_code == 401
    finally:
        main.app.dependency_overrides.clear()


def test_no_key_gives_a_clear_503(fake):
    gemini = fake("unused")
    main.app.dependency_overrides[get_settings] = lambda: settings(gemini_api_key="")
    try:
        r = post(TestClient(main.app))
    finally:
        main.app.dependency_overrides.clear()
    assert r.status_code == 503 and gemini.calls == []
    assert r.json()["detail"] == "The appeal assistant is not available right now."


def test_gemini_failure_is_a_friendly_503_and_busy_is_retried_once(client, fake):
    fake(RuntimeError("400 API key not valid"))
    r = post(client)
    assert r.status_code == 503 and "API key" not in r.json()["detail"]

    gemini = fake(RuntimeError("503 UNAVAILABLE"), "ok")
    assert post(client).status_code == 200
    assert len(gemini.calls) == 2


def test_empty_answer_is_an_error(client, fake):
    fake("  ")
    assert post(client).status_code == 503


# US 5.1.3 (AB#37): a slow or busy Gemini gets a clear message, after the gateway's retries.
def test_a_timeout_gets_a_clear_message_after_the_retries(client, fake):
    gemini = fake(*[TimeoutError("read timed out")] * 3)
    r = post(client)
    assert r.status_code == 503
    assert "taking too long" in r.json()["detail"]
    assert len(gemini.calls) == 3


@pytest.mark.parametrize(
    "answer,has_grounds",
    [
        ("עילות אפשריות לערעור:\nבסעיף 2 ...\nהמלצה: כדאי לערער.\nVERDICT: APPEAL", True),
        ("עילות אפשריות לערעור:\nאין.\nהמלצה: לא כדאי.\n\nVERDICT: NO_APPEAL", False),
        ("עילות אפשריות לערעור:\nאין.\n**VERDICT: NO_APPEAL**", False),
        ("עילות אפשריות לערעור:\nבסעיף 2 ...", True),  # no verdict: the letter is still offered
    ],
)
def test_the_verdict_says_if_there_are_grounds_and_is_not_shown(client, fake, answer, has_grounds):
    """Bug AB#640: the dashboard offers the letter only when there is something to argue."""
    fake(answer)
    body = post(client).json()
    assert body["has_grounds"] is has_grounds
    assert "VERDICT" not in body["analysis"]
    assert body["analysis"].startswith("עילות אפשריות לערעור:")


def test_latex_in_the_analysis_becomes_plain_text(client, fake):
    fake(r"בעמוד 1 חושבו $\lim_{x\to 1}$ ו-$\lim_{x\to \pm\infty}$.")
    assert post(client).json()["analysis"] == "בעמוד 1 חושבו lim x→1 ו-lim x→±∞."


def test_the_analysis_is_capped_so_the_letter_can_take_it_back(client, fake):
    # Bug AB#640: an uncapped analysis of many pages could be longer than the letter accepts.
    gemini = fake("עילות אפשריות לערעור ...")
    assert post(client).status_code == 200
    assert gemini.calls[0]["config"].max_output_tokens == appeal.ANALYSIS_MAX_OUTPUT_TOKENS
    # Even in English (about 4 characters a token), the longest analysis fits the letter's limit.
    assert appeal.ANALYSIS_MAX_OUTPUT_TOKENS * 4 < appeal_letter.MAX_ANALYSIS_CHARS
