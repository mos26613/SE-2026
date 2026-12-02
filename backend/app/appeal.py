"""Grounds for an appeal (User Story 5.4.1, AB#47).

The student pastes the grader's comments and their own answer, marks what must not be sent
(those parts arrive here already replaced with [הוסתר], Feature 5.2), reviews exactly what will
be sent and confirms. Only then does the dashboard call POST /api/appeals/analyze, and this
module asks Gemini where the answer may deserve more credit. The formal letter (US 5.4.2,
AB#48) is in appeal_letter.py.

Nothing is stored on the server. Gemini is called directly for now; the AI Gateway (US 5.2.4,
AB#567) will take over these calls when it is ready.
"""
import logging
import time
from pydantic import BaseModel, Field, StrictBool, field_validator

from .config import Settings

log = logging.getLogger(__name__)

HIDDEN_TEXT = "[הוסתר]"  # what the dashboard puts in place of a marked part
MAX_COURSE_CHARS = 200
MAX_ASSIGNMENT_CHARS = 300
MAX_COMMENTS_CHARS = 4000
MAX_ANSWER_CHARS = 8000

SYSTEM_PROMPT = f"""You help a university student decide whether to appeal a grade.
You get the course, the assignment, the grader's comments and the student's answer.
Compare them carefully and answer in the language of the grader's comments (usually Hebrew).

Write plain text, no Markdown symbols, in this order:
1. Possible grounds for an appeal: each point where the answer may deserve more credit than the
   comments give, quoting the relevant words from the answer and the comment.
2. Weak points: comments that look justified, so the student does not argue them.
3. Recommendation: whether an appeal seems worth it, in one or two sentences.

Rules:
- Base everything only on the texts given. Never invent course rules, grades or what the lecturer said.
- "{HIDDEN_TEXT}" marks something the student hid on purpose. Never guess what it was.
- Be honest: if there are no real grounds, say so politely.
- Do not write the appeal letter itself."""

RETRY_DELAY_SECONDS = 2.0
_TRANSIENT_MARKERS = ("500", "503", "504", "DEADLINE_EXCEEDED", "UNAVAILABLE", "INTERNAL")


def _text_field(max_chars: int, description: str):
    return Field(..., max_length=max_chars, description=description)


class AppealRequest(BaseModel):
    course: str = _text_field(MAX_COURSE_CHARS, "Course name")
    assignment: str = _text_field(MAX_ASSIGNMENT_CHARS, "Assignment or exam name")
    grader_comments: str = _text_field(MAX_COMMENTS_CHARS, "The grader's comments, after the student's marking")
    my_answer: str = _text_field(MAX_ANSWER_CHARS, "The student's answer, after the student's marking")
    # The dashboard sends true only after the student reviewed the text and ticked the box.
    # Anything else is refused, so a request can't skip the review step.
    confirmed: StrictBool = Field(..., description="Must be true: the student reviewed exactly this text and confirmed sending it")

    @field_validator("confirmed")
    @classmethod
    def must_be_confirmed(cls, value: bool) -> bool:
        if value is not True:
            raise ValueError("The student must review and confirm the text before it is sent")
        return value

    @field_validator("course", "assignment", "grader_comments", "my_answer")
    @classmethod
    def not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field is required")
        return value


class AppealAnalysis(BaseModel):
    analysis: str


class AnalysisUnavailable(RuntimeError):
    """Gemini is not configured, or could not answer. The message is safe to show the student."""


def _prompt(req: AppealRequest) -> str:
    return (
        f"Course: {req.course}\n"
        f"Assignment: {req.assignment}\n\n"
        f"Grader's comments:\n<<<\n{req.grader_comments}\n>>>\n\n"
        f"Student's answer:\n<<<\n{req.my_answer}\n>>>"
    )


def _generate(system_prompt: str, contents: str, settings: Settings, unavailable: str, **config_extra) -> str:
    """One Gemini call with the appeal settings: retried once on a transient error, empty answers refused.

    Shared by the analysis (US 5.4.1) and the letter (US 5.4.2). Raises AnalysisUnavailable with
    `unavailable`, a message safe to show the student."""
    if not settings.gemini_api_key:
        raise AnalysisUnavailable("The appeal assistant is not available right now.")
    try:
        from google import genai
        from google.genai import types

        client = genai.Client(
            api_key=settings.gemini_api_key,
            http_options=types.HttpOptions(timeout=int(settings.gemini_timeout_seconds * 1000)),
        )
        config = types.GenerateContentConfig(system_instruction=system_prompt, temperature=0.3, **config_extra)

        def call():
            return client.models.generate_content(model=settings.gemini_model, contents=contents, config=config)

        try:
            response = call()
        except Exception as e:
            if not any(m in str(e) for m in _TRANSIENT_MARKERS):
                raise
            log.info("Gemini busy (%s), retrying once in %.0fs", str(e)[:60], RETRY_DELAY_SECONDS)
            time.sleep(RETRY_DELAY_SECONDS)
            response = call()
        text = (response.text or "").strip()
    except Exception as e:
        log.warning("Gemini appeal call failed: %s", e)
        raise AnalysisUnavailable(unavailable) from e
    if not text:
        raise AnalysisUnavailable(unavailable)
    return text


def analyze(req: AppealRequest, settings: Settings) -> str:
    return _generate(SYSTEM_PROMPT, _prompt(req), settings, "The analysis could not be done right now. Please try again.")
