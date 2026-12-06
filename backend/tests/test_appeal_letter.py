"""Tests for the formal appeal letter (User Story 5.4.2, AB#48, tasks 167-169).

Gemini is replaced by a fake. Run:  python -m pytest -v tests/test_appeal_letter.py
"""
import json
import re

import pytest
from fastapi.testclient import TestClient

from app import appeal_letter, main
from app.appeal_letter import BLANKS
from app.config import get_settings
from tests.test_appeal import VALID, FakeGemini, settings


@pytest.fixture
def fake(monkeypatch):
    from google import genai

    from app import appeal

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


ANALYSIS = "1. עילות אפשריות: בסעיף 2 התשובה מסבירה את הסיבוכיות.\n2. נקודות חלשות: אין.\n3. המלצה: כדאי לערער."
LETTER_BODY = {**VALID, "analysis": ANALYSIS}

DRAFT = {
    "opening": "אני מבקש בדיקה חוזרת של סעיף 2 בתרגיל בית 3.",
    "arguments": [
        "בסעיף 2 נכתב \"חסרה הוכחה לסיבוכיות\", אך בתשובתי הסברתי ש\"כל רמה בעץ עושה O(n) עבודה ויש log n רמות\".",
        "  ",  # an empty argument is dropped
    ],
    "request": "אבקש לבדוק שוב את הסעיף ולעדכן את הציון אם הטענה תימצא מוצדקת.",
}


def post(client, **changes):
    return client.post("/api/appeals/letter", json={**LETTER_BODY, **changes})


def test_letter_has_greeting_numbered_arguments_closing_and_blanks(client, fake):
    fake(json.dumps(DRAFT, ensure_ascii=False))
    r = post(client)
    assert r.status_code == 200
    body = r.json()
    letter = body["letter"]
    assert body["blanks"] == BLANKS
    for blank in BLANKS:
        assert blank in letter
    assert appeal_letter.GREETING in letter and appeal_letter.SIGN_OFF in letter
    assert (
        letter.index(appeal_letter.GREETING)
        < letter.index(DRAFT["opening"])
        < letter.index("1. ")
        < letter.index(DRAFT["request"])
        < letter.index(appeal_letter.SIGN_OFF)
    )
    assert "2. " not in letter  # the blank argument was dropped
    assert f"הקורס: {VALID['course']}" in letter
    assert VALID["assignment"] in letter
    assert letter.rstrip().endswith(f"ת.ז. {appeal_letter.BLANK_ID}")


def test_gemini_gets_the_texts_and_analysis_but_no_personal_details(client, fake):
    gemini = fake(json.dumps(DRAFT))
    post(client)
    call = gemini.calls[0]
    sent = call["contents"]
    for field in ("course", "assignment", "grader_comments", "my_answer"):
        assert VALID[field] in sent
    assert ANALYSIS in sent
    assert "[הוסתר]" in sent
    # The request has no field for names, IDs or dates, so the only digits sent are the student's own texts.
    assert not re.search(r"\d{9}", sent)
    config = call["config"]
    assert config.response_mime_type == "application/json"
    assert config.response_schema is appeal_letter.LetterDraft


def test_prompt_rules(client, fake):
    gemini = fake(json.dumps(DRAFT))
    post(client)
    prompt = gemini.calls[0]["config"].system_instruction
    assert "Hebrew" in prompt
    assert "Never invent" in prompt
    assert "Never guess" in prompt and "[הוסתר]" in prompt
    assert "Do not write a greeting, a closing, a signature, names, ID numbers or dates" in prompt


def test_analysis_is_optional(client, fake):
    gemini = fake(json.dumps(DRAFT))
    r = client.post("/api/appeals/letter", json=VALID)
    assert r.status_code == 200
    assert "Earlier analysis" not in gemini.calls[0]["contents"]


def test_arguments_are_capped(client, fake):
    many = {**DRAFT, "arguments": [f"טענה {i}" for i in range(10)]}
    fake(json.dumps(many))
    letter = post(client).json()["letter"]
    assert f"{appeal_letter.MAX_ARGUMENTS}. " in letter
    assert f"{appeal_letter.MAX_ARGUMENTS + 1}. " not in letter


@pytest.mark.parametrize(
    "raw",
    [
        "not json",
        json.dumps({"opening": "x", "request": "y"}),  # no arguments
        json.dumps({**DRAFT, "arguments": ["", " "]}),  # only empty arguments
        json.dumps({**DRAFT, "opening": "  "}),
        json.dumps({**DRAFT, "request": ""}),
    ],
)
def test_broken_answers_give_503(client, fake, raw):
    fake(raw)
    r = post(client)
    assert r.status_code == 503
    assert r.json()["detail"] == appeal_letter.UNAVAILABLE


def test_gemini_error_gives_503_after_the_retries(client, fake):
    gemini = fake(*[RuntimeError("503 UNAVAILABLE")] * 3)
    r = post(client)
    assert r.status_code == 503
    assert len(gemini.calls) == 3  # GEMINI_MAX_ATTEMPTS (US 5.1.3)


def test_busy_gemini_is_retried_once(client, fake):
    gemini = fake(RuntimeError("503 UNAVAILABLE"), json.dumps(DRAFT))
    assert post(client).status_code == 200
    assert len(gemini.calls) == 2


@pytest.mark.parametrize("confirmed", [False, "yes", 1])
def test_nothing_is_sent_without_confirmation(client, fake, confirmed):
    gemini = fake("unused")
    assert post(client, confirmed=confirmed).status_code == 422
    assert gemini.calls == []


def test_analysis_length_limit(client, fake):
    gemini = fake("unused")
    assert post(client, analysis="א" * (appeal_letter.MAX_ANALYSIS_CHARS + 1)).status_code == 422
    assert gemini.calls == []


def test_without_gemini_key(fake):
    fake("unused")
    main.app.dependency_overrides[get_settings] = lambda: settings(gemini_api_key="")
    try:
        r = TestClient(main.app).post("/api/appeals/letter", json=LETTER_BODY)
        assert r.status_code == 503
    finally:
        main.app.dependency_overrides.clear()


def test_login_is_required(fake):
    fake("unused")
    main.app.dependency_overrides[get_settings] = lambda: settings(supabase_url="https://x.supabase.co")
    try:
        assert TestClient(main.app).post("/api/appeals/letter", json=LETTER_BODY).status_code == 401
    finally:
        main.app.dependency_overrides.clear()
