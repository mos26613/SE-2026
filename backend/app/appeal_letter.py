"""A formal appeal letter (User Story 5.4.2, AB#48).

After the analysis (US 5.4.1, appeal.py) the student can ask for the letter itself. The request
carries the same reviewed and confirmed texts, plus the analysis, so the letter argues the same
grounds.

- Task 167: the prompt (LETTER_PROMPT). A formal, polite letter in Hebrew, based only on the texts
  given. The model never writes names, ID numbers or dates, and never guesses what [הוסתר] hid.
- Task 169: the structure. Gemini returns only the parts that need writing (opening, arguments,
  request) as JSON, and build_letter() puts them between a fixed greeting and closing. So every
  letter has the greeting, numbered arguments and the closing, whatever the model writes.
- The student's name, ID, the lecturer's name and the date are fixed blanks (BLANKS). The AI never
  gets these details; the dashboard fills the blanks in the browser.

Nothing is stored on the server.
"""
import json
import logging

from pydantic import BaseModel, Field, ValidationError

from . import log_privacy
from .appeal import HIDDEN_TEXT, AnalysisUnavailable, AppealRequest, _generate, _prompt
from .config import Settings

log = logging.getLogger(__name__)

MAX_ANALYSIS_CHARS = 8000
MAX_ARGUMENTS = 6

BLANK_LECTURER = "[שם המרצה]"
BLANK_DATE = "[תאריך]"
BLANK_STUDENT = "[שם הסטודנט]"
BLANK_ID = "[מספר זהות]"
BLANKS = [BLANK_LECTURER, BLANK_DATE, BLANK_STUDENT, BLANK_ID]

GREETING = "שלום רב,"
SIGN_OFF = "בכבוד רב,"

UNAVAILABLE = "The letter could not be written right now. Please try again."

# --- Task 167: the prompt ---

LETTER_PROMPT = f"""You write a formal appeal letter for a university student, in Hebrew.
You get the course, the assignment, the grader's comments, the student's answer and usually an
earlier analysis of possible grounds for an appeal.

Return JSON with exactly these fields:
- "opening": one or two sentences saying which assignment the student asks to be re-checked and why, in general.
- "arguments": a list of 1 to {MAX_ARGUMENTS} arguments. Each one is a short paragraph that names the
  question or section, quotes the relevant words of the grader's comment, and explains, quoting the
  student's answer, why the answer deserves more credit.
- "request": one or two sentences asking politely for a re-check of these points and, if found
  justified, an updated grade.

Rules:
- Formal, respectful and calm. Never accuse or pressure the lecturer. No exaggeration.
- Base every argument only on the texts given. Never invent course rules, grades, points, dates
  or anything the lecturer said.
- Argue only points with real grounds. Skip comments that look justified (the analysis lists them
  as weak points).
- Do not write a greeting, a closing, a signature, names, ID numbers or dates: they are added
  around your text. If you must refer to the lecturer, write "{BLANK_LECTURER}".
- "{HIDDEN_TEXT}" marks something the student hid on purpose. Never guess what it was, and leave
  it out of the letter.
- Plain text inside the fields, no Markdown symbols, no numbering (the arguments are numbered for you)."""


class LetterDraft(BaseModel):
    """What Gemini writes. The response schema sent to Gemini, and how its JSON is checked."""

    opening: str
    arguments: list[str]
    request: str


class AppealLetterRequest(AppealRequest):
    analysis: str = Field(
        "",
        max_length=MAX_ANALYSIS_CHARS,
        description="The analysis from POST /api/appeals/analyze, if the student got one",
    )


class AppealLetter(BaseModel):
    letter: str
    blanks: list[str] = Field(description="The fixed blanks in the letter, for the student to fill in")


def _letter_prompt(req: AppealLetterRequest) -> str:
    text = _prompt(req)
    if req.analysis.strip():
        text += f"\n\nEarlier analysis of the grounds:\n<<<\n{req.analysis.strip()}\n>>>"
    return text


def _clean(text: str) -> str:
    return " ".join(str(text).split())


def parse_draft(raw: str) -> LetterDraft:
    """Gemini's JSON, checked: all three parts present and not empty. Raises AnalysisUnavailable."""
    try:
        draft = LetterDraft.model_validate(json.loads(raw))
    except (ValueError, ValidationError) as e:
        # Never the error text: a pydantic error quotes the letter, which quotes the student (US 1.3.4).
        log.warning("Gemini letter was not valid JSON: %s", log_privacy.describe_error(e))
        raise AnalysisUnavailable(UNAVAILABLE) from e
    arguments = [_clean(a) for a in draft.arguments if _clean(a)][:MAX_ARGUMENTS]
    opening, request = _clean(draft.opening), _clean(draft.request)
    if not (opening and arguments and request):
        log.warning(
            "Gemini letter is missing a part (opening=%s, arguments=%d, request=%s)",
            bool(opening), len(arguments), bool(request),
        )
        raise AnalysisUnavailable(UNAVAILABLE)
    return LetterDraft(opening=opening, arguments=arguments, request=request)


# --- Task 169: the fixed frame around the model's text ---

def build_letter(req: AppealRequest, draft: LetterDraft) -> str:
    numbered = "\n\n".join(f"{i}. {argument}" for i, argument in enumerate(draft.arguments, start=1))
    return "\n".join([
        f"תאריך: {BLANK_DATE}",
        "",
        "לכבוד",
        BLANK_LECTURER,
        f"הקורס: {req.course}",
        "",
        f"הנדון: בקשה לבדיקה חוזרת של {req.assignment}",
        "",
        GREETING,
        "",
        draft.opening,
        "",
        numbered,
        "",
        draft.request,
        "",
        SIGN_OFF,
        BLANK_STUDENT,
        f"ת.ז. {BLANK_ID}",
    ])


def write_letter(req: AppealLetterRequest, settings: Settings) -> AppealLetter:
    raw = _generate(
        LETTER_PROMPT,
        _letter_prompt(req),
        settings,
        UNAVAILABLE,
        response_mime_type="application/json",
        response_schema=LetterDraft,
    )
    return AppealLetter(letter=build_letter(req, parse_draft(raw)), blanks=BLANKS)
