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

- US 5.4.4 (AB#177): the student can ask for the letter again in another tone, `formal` (the default)
  or `brief` (at most BRIEF_ARGUMENTS arguments, each short). The tone goes into the instructions
  (appeal-letter v3), never into the student's texts.

- Bug AB#640: a letter needs at least one argument. When Gemini finds none (the analysis found no
  grounds), NoArguments says so instead of the general "try again", because trying again can only
  make up an argument. Math written as LaTeX is turned into plain text (plain_math.py). With exam
  pages, the comments and the answer may be empty: the analysis, which read the pages, carries them.

Nothing is stored on the server.
"""
import itertools
import json
import logging
import re
import time
from typing import Iterator, Literal

from pydantic import BaseModel, Field, ValidationError

from . import ai_gateway, appeal, log_privacy, prompts
from .appeal import HIDDEN_TEXT, AnalysisUnavailable, AppealRequest, _generate, _prompt, appeal_config
from .config import Settings
from .plain_math import plain_math

log = logging.getLogger(__name__)

# The analysis comes back from POST /api/appeals/analyze. Its length is capped there
# (appeal.ANALYSIS_MAX_OUTPUT_TOKENS), so this limit is above anything it returns (Bug AB#640: at 8,000 a
# long analysis of many exam pages was refused). It still bounds what a request can send.
MAX_ANALYSIS_CHARS = 20000
MAX_ARGUMENTS = 6
BRIEF_ARGUMENTS = 3

Tone = Literal["formal", "brief"]
TONE_ARGUMENTS: dict[str, int] = {"formal": MAX_ARGUMENTS, "brief": BRIEF_ARGUMENTS}

BLANK_LECTURER = "[שם המרצה]"
BLANK_DATE = "[תאריך]"
BLANK_STUDENT = "[שם הסטודנט]"
BLANK_ID = "[מספר זהות]"
BLANKS = [BLANK_LECTURER, BLANK_DATE, BLANK_STUDENT, BLANK_ID]

GREETING = "שלום רב,"
SIGN_OFF = "בכבוד רב,"

UNAVAILABLE = "The letter could not be written right now. Please try again."
NO_ARGUMENTS = "No point worth arguing was found, so there is no appeal letter to write."
# The code the letter stream puts on its error event for this case, so the dashboard knows it by the code and
# not by a status or by the text (Bug AB#640).
NO_ARGUMENTS_CODE = "no_arguments"


class NoArguments(AnalysisUnavailable):
    """Gemini wrote no argument: there is nothing to appeal. Trying again would not help (Bug AB#640)."""

    def __init__(self) -> None:
        super().__init__(NO_ARGUMENTS)


# --- Task 167: the prompt ---

# The instructions live in app/prompts/appeal-letter/ (US 5.1.4); this is the active version.
LETTER_PROMPT = prompts.load(
    "appeal-letter", hidden_text=HIDDEN_TEXT, blank_lecturer=BLANK_LECTURER, max_arguments=MAX_ARGUMENTS,
    tone="formal",
).text


def letter_prompt(settings: Settings, tone: Tone = "formal") -> prompts.Prompt:
    """The letter instructions at the active version, or the one PROMPT_VERSIONS picks, for `tone`.
    v1 and v2 have no {{tone}}: with them every letter is formal (the extra values are ignored)."""
    return prompts.load(
        "appeal-letter",
        overrides=settings.prompt_versions,
        hidden_text=HIDDEN_TEXT,
        blank_lecturer=BLANK_LECTURER,
        max_arguments=TONE_ARGUMENTS[tone],
        tone=tone,
    )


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
    tone: Tone = Field("formal", description="formal: the full letter; brief: a short one, at most 3 arguments")

    def texts_may_be_empty(self) -> bool:
        # After an analysis of the exam pages, the analysis holds what the pages say (Bug AB#640).
        return bool(self.analysis.strip())


class AppealLetter(BaseModel):
    letter: str
    blanks: list[str] = Field(description="The fixed blanks in the letter, for the student to fill in")


def _letter_prompt(req: AppealLetterRequest) -> str:
    text = _prompt(req, "(not given: it was on the exam pages; see the analysis)")
    if req.analysis.strip():
        text += f"\n\nEarlier analysis of the grounds:\n<<<\n{req.analysis.strip()}\n>>>"
    return text


def _clean(text: str) -> str:
    return " ".join(plain_math(str(text)).split())


def _check_parts(opening: str, arguments: list[str], request: str) -> None:
    if opening and arguments and request:
        return
    log.warning(
        "Gemini letter is missing a part (opening=%s, arguments=%d, request=%s)",
        bool(opening), len(arguments), bool(request),
    )
    if opening and request:  # a whole letter, with nothing to argue
        raise NoArguments()
    raise AnalysisUnavailable(UNAVAILABLE)


def parse_draft(raw: str, limit: int = MAX_ARGUMENTS) -> LetterDraft:
    """Gemini's JSON, checked: all three parts present and not empty. Raises AnalysisUnavailable."""
    try:
        draft = LetterDraft.model_validate(json.loads(raw))
    except (ValueError, ValidationError) as e:
        # Never the error text: a pydantic error quotes the letter, which quotes the student (US 1.3.4).
        log.warning("Gemini letter was not valid JSON: %s", log_privacy.describe_error(e))
        raise AnalysisUnavailable(UNAVAILABLE) from e
    arguments = [_clean(a) for a in draft.arguments if _clean(a)][:limit]
    opening, request = _clean(draft.opening), _clean(draft.request)
    _check_parts(opening, arguments, request)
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


# --- US 5.4.3 (AB#49): plain text with markers, so the letter can be streamed ---

# appeal-letter v2 writes "OPENING:", one "ARGUMENT:" per argument and "REQUEST:", each alone on a line.
# Lenient: "**OPENING:**" or text on the same line after the marker is accepted too.
_MARKER = re.compile(r"^[ \t*#]*(OPENING|ARGUMENT|REQUEST)[ \t*]*:[ \t*]*", re.M)
# While streaming, the last line may be a marker that is still being written ("ARGU").
_HALF_MARKER = re.compile(r"\n[ \t*#]*[A-Z]{1,8}$")
LETTER_MAX_OUTPUT_TOKENS = 1500  # a letter is about 300-600 words; a cap stops a runaway answer


def _sections(text: str, limit: int = MAX_ARGUMENTS) -> tuple[str, list[str], str]:
    """The opening, arguments and request found so far in `text` (cleaned; parts not reached yet are empty)."""
    opening, arguments, request = "", [], ""
    marks = list(_MARKER.finditer(text))
    for i, mark in enumerate(marks):
        body = _clean(text[mark.end():marks[i + 1].start() if i + 1 < len(marks) else len(text)])
        kind = mark.group(1)
        if kind == "OPENING":
            opening = opening or body
        elif kind == "ARGUMENT":
            if body:
                arguments.append(body)
        else:
            request = request or body
    return opening, arguments[:limit], request


def parse_sections(text: str, limit: int = MAX_ARGUMENTS) -> LetterDraft:
    """The finished v2/v3 answer, checked like parse_draft(): an opening, 1 to `limit` arguments and a request."""
    opening, arguments, request = _sections(text, limit)
    _check_parts(opening, arguments, request)
    return LetterDraft(opening=opening, arguments=arguments, request=request)


def _limit(req: AppealRequest) -> int:
    return TONE_ARGUMENTS[getattr(req, "tone", "formal")]


def partial_letter(req: AppealRequest, text_so_far: str) -> str:
    """The letter as far as Gemini has written it, in the same frame as the finished one (for streaming)."""
    opening, arguments, request = _sections(_HALF_MARKER.sub("", text_so_far), _limit(req))
    return build_letter(req, LetterDraft(opening=opening, arguments=arguments, request=request))


def write_letter(req: AppealLetterRequest, settings: Settings) -> AppealLetter:
    prompt = letter_prompt(settings, req.tone)
    if prompt.version == "v1":  # PROMPT_VERSIONS=appeal-letter:v1: the JSON version
        raw = _generate(
            prompt, _letter_prompt(req), settings, UNAVAILABLE,
            response_mime_type="application/json", response_schema=LetterDraft,
        )
        return AppealLetter(letter=build_letter(req, parse_draft(raw, _limit(req))), blanks=BLANKS)
    raw = _generate(prompt, _letter_prompt(req), settings, UNAVAILABLE, max_output_tokens=LETTER_MAX_OUTPUT_TOKENS)
    return AppealLetter(letter=build_letter(req, parse_sections(raw, _limit(req))), blanks=BLANKS)


class LetterTooSlow(TimeoutError):
    """The stream went on past GEMINI_TOTAL_SECONDS (its message holds "timed out", so it counts as a timeout)."""


def stream_letter(req: AppealLetterRequest, settings: Settings) -> Iterator[str | AppealLetter]:
    """The letter while Gemini writes it: yields the letter so far (str) after each piece, and last the
    finished, checked AppealLetter. Raises AnalysisUnavailable (with a message for the student) on failure.

    The fixed frame is yielded first, before Gemini answers, so the student sees the letter start at once.
    The whole letter must arrive within GEMINI_TOTAL_SECONDS, as for a call that is not streamed.
    """
    prompt = letter_prompt(settings, req.tone)
    if prompt.version == "v1":  # the JSON version can't be shown in parts: write it in one go
        yield write_letter(req, settings)
        return
    if not settings.gemini_api_key:
        raise AnalysisUnavailable("The appeal assistant is not available right now.")
    yield partial_letter(req, "")
    text = ""
    started = time.perf_counter()
    try:
        client = ai_gateway.client(settings)

        def chunks(thinking_level: str):
            config = appeal_config(prompt, thinking_level, max_output_tokens=LETTER_MAX_OUTPUT_TOKENS)
            return ai_gateway.generate_stream(
                client, settings, _letter_prompt(req), config,
                purpose=f"appeal [{prompt.id}] stream", retry_delay=appeal.RETRY_DELAY_SECONDS,
            )

        try:
            stream = chunks(settings.gemini_thinking_level)
            first = next(stream, None)
        except Exception as e:  # a model without thinking levels: the same fallback as _generate()
            if not settings.gemini_thinking_level or "thinking" not in str(e).lower():
                raise
            stream = chunks("")
            first = next(stream, None)
        for chunk in itertools.chain([first] if first is not None else [], stream):
            if time.perf_counter() - started > settings.gemini_total_seconds:
                stream.close()  # stops reading from Gemini
                raise LetterTooSlow(f"letter stream timed out after {settings.gemini_total_seconds:.0f} s")
            piece = getattr(chunk, "text", None) or ""
            if piece:
                text += piece
                yield partial_letter(req, text)
    except Exception as e:
        log.warning("Gemini letter stream failed: %s", e)
        raise AnalysisUnavailable(ai_gateway.student_message(e, UNAVAILABLE)) from e
    yield AppealLetter(letter=build_letter(req, parse_sections(text, _limit(req))), blanks=BLANKS)
