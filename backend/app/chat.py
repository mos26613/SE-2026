"""The study assistant's chat (User Story 5.3.1, AB#43).

The dashboard keeps the conversation (US 5.3.1 task 149: history per session, in the
browser tab) and sends the recent messages with every question. This module sends them
to Gemini and returns the reply. Nothing is stored on the server.

Privacy (Feature 5.2): the student decides what is sent. In the chat the student types every
word, so the messages are sent as written; there is no automatic detection here.

Answers from the student's real tasks (US 5.3.2, AB#44): Gemini gets the functions in
chat_tools.py. When it asks for one, we run it on the logged-in student's tasks and send the
result back, for up to MAX_TOOL_ROUNDS rounds, and Gemini answers from the results.
Staying in scope and resisting misuse (US 5.3.4, AB#46):
- task 159: the scope rules at the end of SYSTEM_PROMPT. Anything study-related is answered in
  full; anything else gets one short sentence, so an off-topic chat stays cheap. Answers are
  capped at MAX_OUTPUT_TOKENS and only the last MAX_HISTORY_SENT messages go to Gemini.
- task 160: chat_guard.py. An obvious injection attempt is refused without calling Gemini, and
  earlier attempts are dropped from the history. Task text from Moodle is data, never orders
  (the prompt says so, and chat_tools removes text that looks like orders).
- task 161: the functions only reach the logged-in student's tasks (see chat_tools.py).
"""
import logging
import re
from datetime import datetime
from typing import Callable, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

from . import ai_gateway, prompts
from .config import Settings
from .chat_guard import looks_like_injection, refusal_for
from .chat_tools import FUNCTION_DECLARATIONS, TaskTools
from .models import LOCAL_TIMEZONE, TaskOut
from .reminders import Proposal

log = logging.getLogger(__name__)

MAX_HISTORY = 20  # most messages a request may carry, the newest last
MAX_HISTORY_SENT = 10  # of those, how many go to Gemini: the whole history is paid for with every question
MAX_OUTPUT_TOKENS = 2048  # longest answer; enough for a worked solution, not for an endless essay
MAX_MESSAGE_CHARS = 2000  # longest question a student may send
# Longest earlier answer sent back to Gemini: about MAX_OUTPUT_TOKENS of English. A longer one is cut, never
# refused: the assistant wrote it, so the student could not shorten it (Bug AB#655).
# The history comes from the browser, so one request can carry up to MAX_HISTORY_SENT times this much text.
# That is intended: the daily token quota (ai_quota.py) limits the total.
MAX_ANSWER_CHARS = 8000

# The instructions live in app/prompts/chat/ (US 5.1.4); this is the active version.
# system_prompt() adds today's date and time after them.
SYSTEM_PROMPT = prompts.load("chat").text


def system_prompt(now: datetime | None = None, base: str | None = None) -> str:
    """The system prompt (`base`, default the active chat prompt) with today's date and time in
    Israel. The model has no clock of its own: without this it invents the day of the week."""
    now = (now or datetime.now(LOCAL_TIMEZONE)).astimezone(LOCAL_TIMEZONE)
    base = SYSTEM_PROMPT if base is None else base
    return f"{base}\nToday is {now:%A, %d %B %Y}, and the time is {now:%H:%M} (Israel time)."


MAX_TOOL_ROUNDS = 3  # function-call rounds per question; then Gemini must answer with what it has
# How long to wait before the gateway's one retry when Google is busy (tests set it to 0).
RETRY_DELAY_SECONDS = ai_gateway.DEFAULT_RETRY_DELAY_SECONDS


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str

    @field_validator("content")
    @classmethod
    def not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Message must not be empty")
        return value

    @model_validator(mode="after")
    def fit_length(self) -> "ChatMessage":
        if self.role == "assistant":
            self.content = self.content[:MAX_ANSWER_CHARS]
        elif len(self.content) > MAX_MESSAGE_CHARS:
            raise ValueError(f"A question can be up to {MAX_MESSAGE_CHARS} characters")
        return self


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(..., min_length=1, max_length=MAX_HISTORY)

    @model_validator(mode="after")
    def ends_with_question(self) -> "ChatRequest":
        if self.messages[-1].role != "user":
            raise ValueError("The last message must be the student's question")
        return self


class ChatReply(BaseModel):
    reply: str
    # US 5.3.3: reminders and events the assistant prepared; the chat asks the student to confirm each.
    proposals: list[Proposal] = Field(default_factory=list)


class AssistantUnavailable(RuntimeError):
    """Gemini is not configured, or could not answer. The message is safe to show the student."""


CUT_SHORT_NOTE = "\n\n_(The answer was cut short. Ask me to continue.)_"

# Bug AB#675: the reply says a reminder or an event was prepared. True only when create_reminder or create_event ran in
# this answer: otherwise there is no Confirm card, and the student waits for nothing. The model can copy such
# a sentence from its earlier replies, because the history holds their text but not the function calls.
_CLAIMS_PROPOSAL = re.compile(
    r"\bI(?:'ve|’ve| have|'m|’m| am|'ll|’ll| will)?(?: just| now)? "
    r"(?:prepar|creat|add|set|schedul)\w*[^.!?\n]{0,40}\b(?:reminder|event)"
    r"|(?<!\w)(?<!לא )(?:הכנתי|יצרתי|הוספתי|קבעתי|אני (?:יוצרת?|מכינה?|מוסיפה?|קובעת?))(?!\w)"
    r"[^.!?\n]{0,40}(?:תזכ|אירוע)",
    re.IGNORECASE,
)
NOTHING_PREPARED_NOTE = (
    "[Note from the app, not from the student] You did not call create_reminder or create_event in this answer, so "
    "the student sees no Confirm button. If they want a reminder or an event and you know what and when, call the "
    "function now. Otherwise answer again without saying that you prepared one; if a detail is missing, ask for it."
)


def _nothing_prepared(question: str) -> str:
    """What the student sees when the model still claims a reminder it did not prepare."""
    if re.search(r"[\u0590-\u05FF]", question):
        return "לא הוכנה כאן תזכורת חדשה. כדי להוסיף אחת, אפשר לכתוב מה להזכיר ומתי, למשל: מחר בשעה 18:00."
    return (
        "No new reminder was prepared here. To add one, write what to remind you about and when, "
        "for example: tomorrow at 18:00."
    )


def _history_for_model(messages: list[ChatMessage]) -> list[ChatMessage]:
    """The messages Gemini gets: earlier injection attempts (and the reply to each) left out, then the
    last MAX_HISTORY_SENT, starting with one of the student's (Gemini expects a conversation to)."""
    kept: list[ChatMessage] = []
    skip_reply = False
    for m in messages:
        if m.role == "user":
            skip_reply = looks_like_injection(m.content)
            if not skip_reply:
                kept.append(m)
        elif not skip_reply:
            kept.append(m)
    kept = kept[-MAX_HISTORY_SENT:]
    while kept and kept[0].role != "user":
        kept = kept[1:]
    return kept


def _was_cut_short(response) -> bool:
    candidates = getattr(response, "candidates", None) or []
    reason = getattr(candidates[0], "finish_reason", None) if candidates else None
    return reason is not None and "MAX_TOKENS" in str(reason)


def answer(
    messages: list[ChatMessage],
    settings: Settings,
    load_tasks: Optional[Callable[[], list[TaskOut]]] = None,
    proposals: Optional[list[Proposal]] = None,
) -> str:
    """Send the conversation to Gemini and return its reply.

    `load_tasks` returns the logged-in student's tasks. Without it (None) Gemini gets no functions.
    `proposals` (US 5.3.3), when given, receives the reminders and events Gemini prepared: they are
    not created, the student confirms them in the chat.
    """
    question = messages[-1].content
    if looks_like_injection(question):
        log.info("Chat refused a prompt-injection attempt without calling Gemini")
        return refusal_for(question)
    messages = _history_for_model(messages)

    if not settings.gemini_api_key:
        raise AssistantUnavailable("The assistant is not available right now.")

    try:
        # All Gemini calls go through the AI Gateway (US 5.1.1). One client for all the rounds.
        types = ai_gateway.types()
        client = ai_gateway.client(settings)
        contents = [
            types.Content(role="user" if m.role == "user" else "model", parts=[types.Part(text=m.content)])
            for m in messages
        ]
        tools = TaskTools(load_tasks) if load_tasks else None
        prompt = prompts.load("chat", overrides=settings.prompt_versions)

        def config(allow_tools: bool):
            cfg = types.GenerateContentConfig(
                system_instruction=system_prompt(base=prompt.text), temperature=0.4, max_output_tokens=MAX_OUTPUT_TOKENS
            )
            if tools:
                cfg.tools = [types.Tool(function_declarations=FUNCTION_DECLARATIONS)]
                # We run the functions ourselves (they need the student's login), never the SDK.
                cfg.automatic_function_calling = types.AutomaticFunctionCallingConfig(disable=True)
                if not allow_tools:  # out of rounds: answer now with what was found
                    cfg.tool_config = types.ToolConfig(
                        function_calling_config=types.FunctionCallingConfig(mode="NONE")
                    )
            return cfg

        def call(allow_tools: bool):
            return ai_gateway.generate(
                client, settings, contents, config(allow_tools),
                purpose=f"chat [{prompt.id}]", retry_delay=RETRY_DELAY_SECONDS,
            )

        false_claim = False
        corrected = False  # the model is told at most once that it prepared nothing
        for round_number in range(MAX_TOOL_ROUNDS + 1):
            response = call(allow_tools=round_number < MAX_TOOL_ROUNDS)
            function_calls = (response.function_calls or []) if tools else []
            if not function_calls:
                draft = response.text or ""
                false_claim = bool(tools and not tools.proposals and _CLAIMS_PROPOSAL.search(draft))
                if not false_claim or corrected or round_number == MAX_TOOL_ROUNDS:
                    break
                corrected = True
                log.info("Chat said it prepared a reminder without calling the function; asking again")
                contents.append(types.Content(role="model", parts=[types.Part(text=draft)]))
                contents.append(types.Content(role="user", parts=[types.Part(text=NOTHING_PREPARED_NOTE)]))
                continue
            # Keep Gemini's own turn as it sent it (it carries the thought signatures newer
            # models require), then answer every call it made in one turn.
            contents.append(response.candidates[0].content)
            contents.append(
                types.Content(
                    role="user",
                    parts=[
                        types.Part.from_function_response(name=fc.name, response=tools.run(fc.name, fc.args))
                        for fc in function_calls
                    ],
                )
            )
        if tools and tools.calls:
            log.info("Chat used %s", ", ".join(name for name, _ in tools.calls))
        text = (response.text or "").strip()
        if false_claim:
            text = _nothing_prepared(question)
        elif text and _was_cut_short(response):
            text += CUT_SHORT_NOTE
    except Exception as e:  # network error, bad key, quota, timeout, a database error in a function...
        log.warning("Gemini chat call failed: %s", e)
        # A timeout, a busy server or Google's quota get their own message (US 5.1.3).
        raise AssistantUnavailable(
            ai_gateway.student_message(e, "The assistant could not answer right now. Please try again.")
        ) from e

    if not text:
        raise AssistantUnavailable("The assistant could not answer right now. Please try again.")
    if tools and proposals is not None:
        proposals.extend(tools.proposals)
    # Put back any real values the task results carried as placeholders (ADR 0003).
    return tools.anonymizer.restore(text) if tools else text
