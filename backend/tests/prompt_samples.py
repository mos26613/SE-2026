"""Fixed sample inputs for every AI feature, and what each one sends to Gemini (US 5.1.4, AB#38).

`capture_all()` runs every feature with a fake Gemini and records the exact request: the system
instructions and the contents. tests/test_prompts.py compares that with the files in
tests/golden/prompts/, which were recorded before the prompts moved into app/prompts/, so moving
them (or any later refactor) can't change what Gemini gets by accident.

When a prompt changes on purpose (a new version), record the new requests with:
    python -m tests.prompt_samples --update
and review the diff of tests/golden/prompts/ in the PR.
scripts/prompt_regression.py sends the same samples to the real Gemini to compare the answers.
"""
from __future__ import annotations

import base64
import json
import pathlib
import sys
from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

GOLDEN_DIR = pathlib.Path(__file__).parent / "golden" / "prompts"
# A fixed "now" for the chat, whose instructions carry today's date and time.
CHAT_NOW = datetime(2026, 12, 6, 18, 30, tzinfo=ZoneInfo("Asia/Jerusalem"))

# A real 1x1 PNG (from tests/test_content_guard.py's make_png), as an attached exam page.
PAGE_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg=="
)

APPEAL = {
    "course": "מבני נתונים",
    "assignment": "בוחן אמצע",
    "grader_comments": "שאלה 2: חסרה הוכחה לסיבוכיות. -10 נקודות. בדק: [הוסתר].",
    "my_answer": "שאלה 2: הסיבוכיות היא O(n log n) כי כל רמה בעץ עושה O(n) עבודה ויש log n רמות.",
    "confirmed": True,
}
ANALYSIS = "עילות אפשריות לערעור: בשאלה 2 ההוכחה מופיעה בתשובה."
TASKS = [
    {
        "moodle_id": "101",
        "title": "תרגיל בית 3 - עצים",
        "course_name": "מבני נתונים",
        "due_date": "2026-12-10T23:59:00+02:00",
    },
    {"moodle_id": "102", "title": "Midterm exam", "course_name": "Calculus 1", "due_date": "2026-12-15T09:00:00+02:00"},
    {"moodle_id": "103", "title": "הודעה: שינוי בשעות קבלה", "course_name": "מבני נתונים", "due_date": None},
]
CHAT = [
    {"role": "user", "content": "מה ההגשה הבאה שלי?"},
    {"role": "assistant", "content": "ההגשה הבאה היא **תרגיל בית 3** ב-10.12."},
    {"role": "user", "content": "Explain why a balanced BST has height $O(\\log n)$."},
]


class _FakeGemini:
    def __init__(self, answer: str):
        self.answer = answer
        self.calls: list[dict] = []
        self.models = SimpleNamespace(generate_content=self._generate)

    def _generate(self, model, contents, config):
        self.calls.append({"contents": contents, "config": config})
        return SimpleNamespace(text=self.answer, function_calls=None, candidates=[], usage_metadata=None)


def _plain(value):
    """The request as plain JSON: SDK objects through their own JSON dump, bytes as base64."""
    if hasattr(value, "model_dump"):
        return value.model_dump(mode="json", exclude_none=True)
    if isinstance(value, (list, tuple)):
        return [_plain(v) for v in value]
    if isinstance(value, bytes):
        return base64.b64encode(value).decode()
    return value


def _request(call: dict) -> dict:
    return {"system_instruction": call["config"].system_instruction, "contents": _plain(call["contents"])}


def capture_all(monkeypatch) -> dict[str, dict]:
    """{sample name: the request Gemini got}. `monkeypatch` is pytest's (or a compatible) patcher."""
    from google import genai

    from app import ai_filter, appeal, appeal_letter, chat
    from app.config import Settings
    from app.models import TaskIn

    settings = Settings(_env_file=None, supabase_url="", gemini_api_key="test-key", gemini_thinking_level="")
    for module in (ai_filter, appeal, chat):
        monkeypatch.setattr(module, "RETRY_DELAY_SECONDS", 0)
    captured = {}

    def run(name: str, answer: str, fn):
        fake = _FakeGemini(answer)
        monkeypatch.setattr(genai, "Client", lambda **kwargs: fake)
        fn()
        captured[name] = _request(fake.calls[0])

    run("task-filter", "[]", lambda: ai_filter.classify_tasks(
        [TaskIn(**t) for t in TASKS], settings
    ))

    monkeypatch.setattr(chat, "datetime", _FixedDatetime)
    run("chat", "ok", lambda: chat.answer([chat.ChatMessage(**m) for m in CHAT], settings))

    run("appeal-analysis", "ok", lambda: appeal.analyze(appeal.AppealRequest(**APPEAL), settings))
    run("appeal-analysis-with-pages", "ok", lambda: appeal.analyze_with_pages(
        appeal.AppealWithPagesRequest(**APPEAL, pages=[base64.b64encode(PAGE_PNG).decode()] * 2), settings
    ))
    letter = json.dumps({"opening": "a", "arguments": ["b"], "request": "c"})
    run("appeal-letter", letter, lambda: appeal_letter.write_letter(
        appeal_letter.AppealLetterRequest(**APPEAL, analysis=ANALYSIS), settings
    ))
    return captured


class _FixedDatetime(datetime):
    @classmethod
    def now(cls, tz=None):
        return CHAT_NOW if tz is None else CHAT_NOW.astimezone(tz)


def golden(name: str) -> dict:
    return json.loads((GOLDEN_DIR / f"{name}.json").read_text(encoding="utf-8"))


def _write_golden() -> None:
    import pytest

    with pytest.MonkeyPatch.context() as mp:
        requests = capture_all(mp)
    GOLDEN_DIR.mkdir(parents=True, exist_ok=True)
    for name, request in requests.items():
        path = GOLDEN_DIR / f"{name}.json"
        path.write_text(json.dumps(request, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print("wrote", path)


if __name__ == "__main__":
    if "--update" not in sys.argv:
        sys.exit("Usage: python -m tests.prompt_samples --update   (records tests/golden/prompts/*.json)")
    _write_golden()
