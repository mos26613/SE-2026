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


def as_text(draft) -> str:
    """A draft written the way appeal-letter v2 answers: plain text with OPENING:/ARGUMENT:/REQUEST: markers."""
    parts = ["OPENING:", draft.get("opening", "")]
    for argument in draft.get("arguments", []):
        parts += ["ARGUMENT:", argument]
    parts += ["REQUEST:", draft.get("request", "")]
    return "\n".join(parts)


TEXT = as_text(DRAFT)


def post(client, **changes):
    return client.post("/api/appeals/letter", json={**LETTER_BODY, **changes})


def test_letter_has_greeting_numbered_arguments_closing_and_blanks(client, fake):
    fake(TEXT)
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
    gemini = fake(TEXT)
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
    assert config.response_schema is None  # v2 writes plain text, so it can be streamed (US 5.4.3)
    assert config.max_output_tokens == appeal_letter.LETTER_MAX_OUTPUT_TOKENS


def test_prompt_rules(client, fake):
    gemini = fake(TEXT)
    post(client)
    prompt = gemini.calls[0]["config"].system_instruction
    assert "Hebrew" in prompt
    assert "Never invent" in prompt
    assert "Never guess" in prompt and "[הוסתר]" in prompt
    assert "Do not write a greeting, a closing, a signature, names, ID numbers or dates" in prompt


def test_analysis_is_optional(client, fake):
    gemini = fake(TEXT)
    r = client.post("/api/appeals/letter", json=VALID)
    assert r.status_code == 200
    assert "Earlier analysis" not in gemini.calls[0]["contents"]


def test_arguments_are_capped(client, fake):
    many = {**DRAFT, "arguments": [f"טענה {i}" for i in range(10)]}
    fake(as_text(many))
    letter = post(client).json()["letter"]
    assert f"{appeal_letter.MAX_ARGUMENTS}. " in letter
    assert f"{appeal_letter.MAX_ARGUMENTS + 1}. " not in letter


@pytest.mark.parametrize(
    "raw",
    [
        "just a letter without the markers",
        as_text({"opening": "x", "request": "y"}),  # no arguments
        as_text({**DRAFT, "arguments": ["", " "]}),  # only empty arguments
        as_text({**DRAFT, "opening": "  "}),
        as_text({**DRAFT, "request": ""}),
        TEXT.split("REQUEST:")[0],  # cut off before the request (max_output_tokens)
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
    gemini = fake(RuntimeError("503 UNAVAILABLE"), TEXT)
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


# --- US 5.4.3 (AB#49): the v2 text format, the v1 fallback and streaming ---


def test_markers_may_be_bold_or_share_the_line():
    raw = "**OPENING:** פתיחה\n**ARGUMENT:**\nטענה ראשונה\nARGUMENT: טענה שנייה\nREQUEST:\nבקשה"
    draft = appeal_letter.parse_sections(raw)
    assert draft.opening == "פתיחה"
    assert draft.arguments == ["טענה ראשונה", "טענה שנייה"]
    assert draft.request == "בקשה"


def test_partial_letter_hides_a_marker_still_being_written():
    req = appeal_letter.AppealLetterRequest(**LETTER_BODY)
    letter = appeal_letter.partial_letter(req, "OPENING:\nפתיחה\nARGU")
    assert "פתיחה" in letter and "ARGU" not in letter
    assert appeal_letter.GREETING in letter and appeal_letter.SIGN_OFF in letter


def test_prompt_version_v1_still_uses_json(fake):
    gemini = fake(json.dumps(DRAFT, ensure_ascii=False))
    main.app.dependency_overrides[get_settings] = lambda: settings(prompt_versions="appeal-letter:v1")
    try:
        r = TestClient(main.app).post("/api/appeals/letter", json=LETTER_BODY)
    finally:
        main.app.dependency_overrides.clear()
    assert r.status_code == 200
    assert DRAFT["opening"] in r.json()["letter"]
    assert gemini.calls[0]["config"].response_schema is appeal_letter.LetterDraft
