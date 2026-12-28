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


@pytest.mark.parametrize(
    "raw",
    [as_text({"opening": "x", "request": "y"}), as_text({**DRAFT, "arguments": ["", " "]})],
)
def test_a_letter_with_no_argument_says_there_is_nothing_to_appeal(client, fake, raw):
    """Bug AB#640: trying again can only make an argument up, so it is not offered."""
    gemini = fake(raw)
    r = post(client)
    assert r.status_code == 422
    assert r.json()["detail"] == appeal_letter.NO_ARGUMENTS
    assert len(gemini.calls) == 1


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


def test_a_long_analysis_of_many_pages_is_accepted(client, fake):
    # Bug AB#640: at 8,000 characters the letter refused a long analysis that our own endpoint wrote.
    long_analysis = (ANALYSIS + "\n") * (9000 // len(ANALYSIS) + 1)
    assert len(long_analysis) > 9000
    gemini = fake(TEXT)
    assert post(client, analysis=long_analysis).status_code == 200
    assert long_analysis.strip() in gemini.calls[0]["contents"]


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


# --- US 5.4.4 (AB#177): writing the letter again in another tone ---

MANY = as_text({**DRAFT, "arguments": [f"טענה מספר {i}" for i in range(1, 8)]})


def test_the_tone_is_formal_by_default(client, fake):
    gemini = fake(TEXT)
    assert post(client).status_code == 200
    prompt = gemini.calls[0]["config"].system_instruction
    assert "write the formal letter" in prompt
    assert "1 to 6 in all" in prompt
    assert "{{" not in prompt


def test_a_brief_letter_asks_for_a_short_letter_with_at_most_three_arguments(client, fake):
    gemini = fake(MANY)
    r = post(client, tone="brief")
    assert r.status_code == 200
    prompt = gemini.calls[0]["config"].system_instruction
    assert "write the brief letter" in prompt and "1 to 3 in all" in prompt
    letter = r.json()["letter"]
    assert "3. טענה מספר 3" in letter and "טענה מספר 4" not in letter
    # Same frame, same blanks: only the length changes.
    assert r.json()["blanks"] == BLANKS
    assert appeal_letter.GREETING in letter and appeal_letter.SIGN_OFF in letter


def test_the_tone_changes_only_the_instructions_never_the_students_texts(client, fake):
    gemini = fake(TEXT, TEXT)
    post(client, tone="formal")
    post(client, tone="brief")
    formal, brief = gemini.calls
    assert formal["contents"] == brief["contents"]
    assert "brief" not in brief["contents"] and "tone" not in brief["contents"]
    assert formal["config"].system_instruction != brief["config"].system_instruction


@pytest.mark.parametrize("tone", ["casual", "", None, 1, "BRIEF"])
def test_an_unknown_tone_is_refused_without_calling_gemini(client, fake, tone):
    gemini = fake(TEXT)
    assert post(client, tone=tone).status_code == 422
    assert gemini.calls == []


def test_brief_with_an_older_prompt_version_still_gives_a_letter(fake):
    gemini = fake(MANY)
    main.app.dependency_overrides[get_settings] = lambda: settings(prompt_versions="appeal-letter:v2")
    try:
        r = TestClient(main.app).post("/api/appeals/letter", json={**LETTER_BODY, "tone": "brief"})
    finally:
        main.app.dependency_overrides.clear()
    assert r.status_code == 200
    assert "Length:" not in gemini.calls[0]["config"].system_instruction  # v2 has no tones
    assert "טענה מספר 4" not in r.json()["letter"]


def test_latex_in_the_letter_becomes_plain_text(client, fake):
    """Bug AB#640: a student can't send $\\lim_{x\\to 1}$ to a lecturer."""
    latex = {**DRAFT, "arguments": [r"בעמוד 1 חושב $\lim_{x\to 1} f(x) = \infty$ ו-$\frac{1}{x}$."]}
    fake(as_text(latex))
    letter = post(client).json()["letter"]
    assert "lim x→1 f(x) = ∞" in letter and "1/x" in letter
    assert "$" not in letter and "\\" not in letter


def test_after_an_analysis_of_the_pages_the_texts_may_be_empty(client, fake):
    """Bug AB#640: with exam pages, the comments and the answer were on the pages; the analysis has them."""
    gemini = fake(TEXT)
    assert post(client, grader_comments="", my_answer="").status_code == 200
    assert "see the analysis" in gemini.calls[0]["contents"]


def test_without_an_analysis_the_texts_are_required(client, fake):
    gemini = fake("unused")
    assert post(client, grader_comments="", my_answer="", analysis="").status_code == 422
    assert gemini.calls == []
