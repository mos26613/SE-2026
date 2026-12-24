"""Grounds for an appeal (User Story 5.4.1, AB#47).

The student pastes the grader's comments and their own answer, marks what must not be sent
(those parts arrive here already replaced with [הוסתר], Feature 5.2), reviews exactly what will
be sent and confirms. Only then does the dashboard call POST /api/appeals/analyze, and this
module asks Gemini where the answer may deserve more credit. The formal letter (US 5.4.2,
AB#48) is in appeal_letter.py.

The student can also attach the pages of the exam (User Story 5.4.5, AB#585): they go through the
marking, flattening and confirm screens of Feature 5.2 in the dashboard, then POST
/api/appeals/analyze-with-pages sends them here as base64 PNGs. content_guard.py (US 5.2.4) checks
them before Gemini sees anything, and they are never stored or logged.

Bug AB#640: with exam pages attached, the grader's comments and the answer may be left empty (they are
on the pages). The analysis (appeal-analysis v2) ends with a VERDICT line that says whether there is
anything worth arguing; read_verdict() takes it off and the dashboard offers the letter only then.
Math the model writes as LaTeX is turned into plain text (plain_math.py).

Nothing is stored on the server. Gemini is called through the AI Gateway (ai_gateway.py, US 5.1.1).
"""
import base64
import binascii
import logging
import re

from pydantic import BaseModel, Field, StrictBool, field_validator, model_validator

from . import ai_gateway, content_guard, prompts
from .plain_math import plain_math
from .config import Settings

log = logging.getLogger(__name__)

HIDDEN_TEXT = "[הוסתר]"  # what the dashboard puts in place of a marked part
# The dashboard writes the marker in the student's language (Bug AB#626): [hidden] in English. The prompts name
# one marker, so the English one is turned into HIDDEN_TEXT before anything reaches Gemini.
HIDDEN_TEXT_EN = "[hidden]"
MAX_COURSE_CHARS = 200
MAX_ASSIGNMENT_CHARS = 300
MAX_COMMENTS_CHARS = 4000
MAX_ANSWER_CHARS = 8000

# The instructions live in app/prompts/ (US 5.1.4): appeal-analysis, plus appeal-pages when exam
# pages are attached. These are the active versions.
SYSTEM_PROMPT = prompts.load("appeal-analysis", hidden_text=HIDDEN_TEXT).text

# Added to the instructions when the student attached exam pages (US 5.4.5).
PAGES_RULES = "\n\n" + prompts.load("appeal-pages").text

# A flattened page is at most content_guard.MAX_IMAGE_BYTES; base64 makes it 4/3 as long.
MAX_PAGE_BASE64_CHARS = (content_guard.MAX_IMAGE_BYTES + 2) // 3 * 4
# All the pages of one request together (review of PR #88): 20 pages of 10 MB would be 270 MB of base64
# in memory, and Gemini takes at most 100 MB of inline data per request
# (https://ai.google.dev/gemini-api/docs/file-input-methods). A flattened exam page is usually 0.5-2 MB.
MAX_TOTAL_PAGE_BYTES = 40 * 1024 * 1024
MAX_TOTAL_PAGE_BASE64_CHARS = (MAX_TOTAL_PAGE_BYTES + 2) // 3 * 4
TOO_MUCH_MESSAGE = (
    f"All the pages together may be up to {MAX_TOTAL_PAGE_BYTES // (1024 * 1024)} MB. Attach fewer pages."
)

# How long to wait before the gateway's one retry when Google is busy (tests set it to 0).
RETRY_DELAY_SECONDS = ai_gateway.DEFAULT_RETRY_DELAY_SECONDS


def _text_field(max_chars: int, description: str):
    return Field(..., max_length=max_chars, description=description)


class AppealRequest(BaseModel):
    course: str = _text_field(MAX_COURSE_CHARS, "Course name")
    assignment: str = _text_field(MAX_ASSIGNMENT_CHARS, "Assignment or exam name")
    grader_comments: str = _text_field(MAX_COMMENTS_CHARS, "The grader's comments, after the student's marking")
    # Shown as "Why I think I deserve the points" (Bug AB#640): the answer, an explanation, or both.
    my_answer: str = _text_field(MAX_ANSWER_CHARS, "The student's answer or explanation, after the student's marking")
    # The dashboard sends true only after the student reviewed the text and ticked the box.
    # Anything else is refused, so a request can't skip the review step.
    confirmed: StrictBool = Field(
        ..., description="Must be true: the student reviewed exactly this text and confirmed sending it"
    )

    @field_validator("confirmed")
    @classmethod
    def must_be_confirmed(cls, value: bool) -> bool:
        if value is not True:
            raise ValueError("The student must review and confirm the text before it is sent")
        return value

    @field_validator("course", "assignment")
    @classmethod
    def not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field is required")
        return value.replace(HIDDEN_TEXT_EN, HIDDEN_TEXT)

    @field_validator("grader_comments", "my_answer")
    @classmethod
    def stripped(cls, value: str) -> str:
        return value.strip().replace(HIDDEN_TEXT_EN, HIDDEN_TEXT)

    def texts_may_be_empty(self) -> bool:
        """The comments and the answer may be empty when they are somewhere else (Bug AB#640)."""
        return False

    @model_validator(mode="after")
    def texts_given(self):
        if not self.texts_may_be_empty():
            missing = [name for name in ("grader_comments", "my_answer") if not getattr(self, name)]
            if missing:
                raise ValueError(f"Required: {', '.join(missing)}")
        return self


class AppealWithPagesRequest(AppealRequest):
    """The appeal texts plus the confirmed, flattened exam pages (US 5.4.5, AB#585)."""

    pages: list[str] = Field(
        ...,
        max_length=content_guard.MAX_IMAGES,
        description="The flattened pages as base64 PNG, in order. Checked by content_guard before anything is sent",
    )

    def texts_may_be_empty(self) -> bool:
        # The exam pages hold the answer and the grader's marks (Bug AB#640).
        return True

    @field_validator("pages")
    @classmethod
    def each_page_fits(cls, pages: list[str]) -> list[str]:
        for page in pages:
            if len(page) > MAX_PAGE_BASE64_CHARS:
                raise ValueError(f"Each page may be up to {content_guard.MAX_IMAGE_BYTES // (1024 * 1024)} MB")
        return pages


class AppealAnalysis(BaseModel):
    analysis: str
    # False when the analysis found nothing worth arguing: the dashboard then offers no letter (Bug AB#640).
    has_grounds: bool = True


# The last line of an appeal-analysis v2 answer. Lenient: "**VERDICT: NO_APPEAL**" is read too.
_VERDICT = re.compile(r"^[ \t*#]*VERDICT[ \t*]*:[ \t*]*(NO[_ ]APPEAL|APPEAL)\b[ \t*.]*$", re.M | re.I)


def read_verdict(text: str) -> AppealAnalysis:
    """The analysis without its VERDICT line, and whether it found grounds.

    No verdict (appeal-analysis v1, or a model that left it out) counts as grounds found: the student
    can still ask for the letter, as before."""
    found = list(_VERDICT.finditer(text))
    has_grounds = not found or found[-1][1].upper().replace(" ", "_") == "APPEAL"
    analysis = plain_math(_VERDICT.sub("", text)).strip()
    return AppealAnalysis(analysis=re.sub(r"\n{3,}", "\n\n", analysis), has_grounds=has_grounds)


class AnalysisUnavailable(RuntimeError):
    """Gemini is not configured, or could not answer. The message is safe to show the student."""


NOT_GIVEN = "(not given: see the attached exam pages)"


def _prompt(req: AppealRequest, not_given: str = NOT_GIVEN) -> str:
    return (
        f"Course: {req.course}\n"
        f"Assignment: {req.assignment}\n\n"
        f"Grader's comments:\n<<<\n{req.grader_comments or not_given}\n>>>\n\n"
        f"Student's answer or explanation:\n<<<\n{req.my_answer or not_given}\n>>>"
    )


def analysis_prompt(settings: Settings, with_pages: bool = False) -> prompts.Prompt:
    """The appeal-analysis instructions (plus appeal-pages when exam pages are attached), at the
    active versions or those PROMPT_VERSIONS picks."""
    base = prompts.load("appeal-analysis", overrides=settings.prompt_versions, hidden_text=HIDDEN_TEXT)
    if not with_pages:
        return base
    pages = prompts.load("appeal-pages", overrides=settings.prompt_versions)
    return prompts.Prompt(f"{base.id}+{pages.name}", pages.version, base.text + "\n\n" + pages.text)


def appeal_config(prompt: prompts.Prompt, thinking_level: str, **config_extra):
    """The Gemini settings for the appeal calls.

    US 5.4.3 (AB#49), the letter in under 5 seconds: the model's thinking is set to
    GEMINI_THINKING_LEVEL ("minimal" by default, as for the task filter) instead of the model's
    default. The analysis and the letter compare texts the student gave; long thinking added seconds
    without better letters. Empty GEMINI_THINKING_LEVEL = the model's default."""
    types = ai_gateway.types()
    config = types.GenerateContentConfig(system_instruction=prompt.text, temperature=0.3, **config_extra)
    if thinking_level:
        config.thinking_config = types.ThinkingConfig(thinking_level=thinking_level.upper())
    return config


def _generate(
    prompt: prompts.Prompt, contents, settings: Settings, unavailable: str, **config_extra
) -> str:
    """One Gemini call with the appeal settings: retried once on a transient error, empty answers refused.

    Shared by the analysis (US 5.4.1) and the letter (US 5.4.2). Raises AnalysisUnavailable with
    `unavailable`, a message safe to show the student."""
    if not settings.gemini_api_key:
        raise AnalysisUnavailable("The appeal assistant is not available right now.")
    try:
        client = ai_gateway.client(settings)

        def call(thinking_level: str):
            config = appeal_config(prompt, thinking_level, **config_extra)
            return ai_gateway.generate(
                client, settings, contents, config, purpose=f"appeal [{prompt.id}]", retry_delay=RETRY_DELAY_SECONDS
            )

        try:
            response = call(settings.gemini_thinking_level)
        except Exception as e:
            if not (settings.gemini_thinking_level and "thinking" in str(e).lower()):
                raise
            log.info("Model rejected the thinking level, retrying without it")  # as in ai_filter.py
            response = call("")
        text = (response.text or "").strip()
    except Exception as e:
        log.warning("Gemini appeal call failed: %s", e)
        # A timeout, a busy server or Google's quota get their own message (US 5.1.3).
        raise AnalysisUnavailable(ai_gateway.student_message(e, unavailable)) from e
    if not text:
        raise AnalysisUnavailable(unavailable)
    return text


ANALYSIS_UNAVAILABLE = "The analysis could not be done right now. Please try again."


# Bug AB#640: the letter takes the analysis back (appeal_letter.MAX_ANALYSIS_CHARS). Without a cap, a long
# analysis (many exam pages) could pass that limit, and the letter would refuse our own text. 4,000 tokens is
# far longer than an analysis needs, and stays well under the letter's limit in Hebrew and in English.
ANALYSIS_MAX_OUTPUT_TOKENS = 4000


def analyze(req: AppealRequest, settings: Settings) -> AppealAnalysis:
    return read_verdict(_generate(
        analysis_prompt(settings), _prompt(req), settings, ANALYSIS_UNAVAILABLE,
        max_output_tokens=ANALYSIS_MAX_OUTPUT_TOKENS,
    ))


def _decode_pages(pages: list[str]) -> list[bytes]:
    try:
        return [base64.b64decode(page, validate=True) for page in pages]
    except (binascii.Error, ValueError):
        # Safe to show: says nothing about the content.
        raise content_guard.ContentRejected("A page could not be read. Flatten the pages again and retry.") from None


def analyze_with_pages(req: AppealWithPagesRequest, settings: Settings) -> AppealAnalysis:
    """The analysis with the exam pages attached (US 5.4.5).

    Raises content_guard.ContentRejected before any AI call when the pages may not be sent: no
    confirmation, not a flattened PNG, metadata, data after the image, too many or too large.
    """
    content_guard.require_confirmation(req.confirmed)
    if sum(len(page) for page in req.pages) > MAX_TOTAL_PAGE_BASE64_CHARS:
        raise content_guard.ContentRejected(TOO_MUCH_MESSAGE)
    images = content_guard.confirmed_images(_decode_pages(req.pages), req.confirmed)
    count = len(images)
    intro = f"The student attached {count} exam {'page' if count == 1 else 'pages'}, in order:"
    contents = [_prompt(req) + "\n\n" + intro, *content_guard.to_gemini_parts(images)]
    return read_verdict(_generate(
        analysis_prompt(settings, with_pages=True), contents, settings, ANALYSIS_UNAVAILABLE,
        max_output_tokens=ANALYSIS_MAX_OUTPUT_TOKENS,
    ))
