"""The study assistant's chat (User Story 5.3.1, AB#43).

The dashboard keeps the conversation (US 5.3.1 task 149: history per session, in the
browser tab) and sends the recent messages with every question. This module sends them
to Gemini and returns the reply. Nothing is stored on the server.

Privacy (Feature 5.2): the student decides what is sent. In the chat the student types every
word, so the messages are sent as written; there is no automatic detection here.

Answers from the student's real tasks (US 5.3.2, AB#44): Gemini gets the functions in
chat_tools.py. When it asks for one, we run it on the logged-in student's tasks and send the
result back, for up to MAX_TOOL_ROUNDS rounds, and Gemini answers from the results.
Refusing off-topic requests and prompt injection: US 5.3.4 (AB#46).
"""
import logging
import time
from datetime import datetime
from typing import Callable, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

from .config import Settings
from .chat_tools import FUNCTION_DECLARATIONS, TaskTools
from .models import LOCAL_TIMEZONE, TaskOut

log = logging.getLogger(__name__)

MAX_HISTORY = 20  # messages sent with each question, the newest last
MAX_MESSAGE_CHARS = 2000

SYSTEM_PROMPT = """You are the study assistant inside "Smart Student Task Hub", an app that collects a
university student's Moodle assignments, exams and deadlines in one dashboard.
Help the student plan and understand their study tasks. Keep answers short and practical.
Answer in the language the student writes in (usually Hebrew or English).
For anything about the student's own tasks, deadlines, exams or courses, call get_tasks or
get_deadlines and answer ONLY from their results. Never invent a task, course, date or grade.
If the results are empty, say that no matching tasks were found in their synced Moodle data.
Dates in the results are already in Israel time. Mention the course and the due date (with the
weekday) when you list tasks, soonest first.
Format answers with Markdown (short lists, **bold** for due dates). Write math with LaTeX:
$...$ inline, and for a formula on its own line put $$ on the line before and the line after it.
The current date and time in Israel are given below. Use them for anything about today, yesterday,
tomorrow or days of the week; never guess them and don't ask the student for their time zone."""


def system_prompt(now: datetime | None = None) -> str:
    """The system prompt with today's date and time in Israel. The model has no clock of its own:
    without this it invents the day of the week."""
    now = (now or datetime.now(LOCAL_TIMEZONE)).astimezone(LOCAL_TIMEZONE)
    return f"{SYSTEM_PROMPT}\nToday is {now:%A, %d %B %Y}, and the time is {now:%H:%M} (Israel time)."

MAX_TOOL_ROUNDS = 3  # function-call rounds per question; then Gemini must answer with what it has
RETRY_DELAY_SECONDS = 2.0
_TRANSIENT_MARKERS = ("500", "503", "504", "DEADLINE_EXCEEDED", "UNAVAILABLE", "INTERNAL")


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(..., max_length=MAX_MESSAGE_CHARS)

    @field_validator("content")
    @classmethod
    def not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Message must not be empty")
        return value


class ChatRequest(BaseModel):
    messages: list[ChatMessage] = Field(..., min_length=1, max_length=MAX_HISTORY)

    @model_validator(mode="after")
    def ends_with_question(self) -> "ChatRequest":
        if self.messages[-1].role != "user":
            raise ValueError("The last message must be the student's question")
        return self


class ChatReply(BaseModel):
    reply: str


class AssistantUnavailable(RuntimeError):
    """Gemini is not configured, or could not answer. The message is safe to show the student."""


def _is_transient(error: Exception) -> bool:
    return any(marker in str(error) for marker in _TRANSIENT_MARKERS)


def answer(
    messages: list[ChatMessage],
    settings: Settings,
    load_tasks: Optional[Callable[[], list[TaskOut]]] = None,
) -> str:
    """Send the conversation to Gemini and return its reply.

    `load_tasks` returns the logged-in student's tasks. Without it (None) Gemini gets no functions.
    """
    if not settings.gemini_api_key:
        raise AssistantUnavailable("The assistant is not available right now.")

    try:
        from google import genai
        from google.genai import types

        client = genai.Client(
            api_key=settings.gemini_api_key,
            http_options=types.HttpOptions(timeout=int(settings.gemini_timeout_seconds * 1000)),
        )
        contents = [
            types.Content(role="user" if m.role == "user" else "model", parts=[types.Part(text=m.content)])
            for m in messages
        ]
        tools = TaskTools(load_tasks) if load_tasks else None

        def config(allow_tools: bool):
            cfg = types.GenerateContentConfig(system_instruction=system_prompt(), temperature=0.4)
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
            try:
                return client.models.generate_content(
                    model=settings.gemini_model, contents=contents, config=config(allow_tools)
                )
            except Exception as e:
                if not _is_transient(e):
                    raise
                log.info("Gemini busy (%s), retrying once in %.0fs", str(e)[:60], RETRY_DELAY_SECONDS)
                time.sleep(RETRY_DELAY_SECONDS)
                return client.models.generate_content(
                    model=settings.gemini_model, contents=contents, config=config(allow_tools)
                )

        for round_number in range(MAX_TOOL_ROUNDS + 1):
            response = call(allow_tools=round_number < MAX_TOOL_ROUNDS)
            function_calls = (response.function_calls or []) if tools else []
            if not function_calls:
                break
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
    except Exception as e:  # network error, bad key, quota, timeout, a database error in a function...
        log.warning("Gemini chat call failed: %s", e)
        raise AssistantUnavailable("The assistant could not answer right now. Please try again.") from e

    if not text:
        raise AssistantUnavailable("The assistant could not answer right now. Please try again.")
    # Put back any real values the task results carried as placeholders (ADR 0003).
    return tools.anonymizer.restore(text) if tools else text
