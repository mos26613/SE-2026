"""The study assistant's chat (User Story 5.3.1, AB#43).

The dashboard keeps the conversation (US 5.3.1 task 149: history per session, in the
browser tab) and sends the recent messages with every question. This module sends them
to Gemini and returns the reply. Nothing is stored on the server.

Privacy (Feature 5.2): the student decides what is sent. In the chat the student types every
word, so the messages are sent as written; there is no automatic detection here.

Answers from the student's real tasks (function calls) come in US 5.3.2 (AB#44);
refusing off-topic requests and prompt injection in US 5.3.4 (AB#46).
"""
import logging
import time
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from .config import Settings
from .models import LOCAL_TIMEZONE

log = logging.getLogger(__name__)

MAX_HISTORY = 20  # messages sent with each question, the newest last
MAX_MESSAGE_CHARS = 2000

SYSTEM_PROMPT = """You are the study assistant inside "Smart Student Task Hub", an app that collects a
university student's Moodle assignments, exams and deadlines in one dashboard.
Help the student plan and understand their study tasks. Keep answers short and practical.
Answer in the language the student writes in (usually Hebrew or English).
You cannot see the student's task list yet: if a question needs it, say so briefly and suggest
checking the dashboard instead of guessing dates or assignments.
The current date and time in Israel are given below. Use them for anything about today, yesterday,
tomorrow or days of the week; never guess them and don't ask the student for their time zone."""


def system_prompt(now: datetime | None = None) -> str:
    """The system prompt with today's date and time in Israel. The model has no clock of its own:
    without this it invents the day of the week."""
    now = (now or datetime.now(LOCAL_TIMEZONE)).astimezone(LOCAL_TIMEZONE)
    return f"{SYSTEM_PROMPT}\nToday is {now:%A, %d %B %Y}, and the time is {now:%H:%M} (Israel time)."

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


def answer(messages: list[ChatMessage], settings: Settings) -> str:
    """Send the conversation to Gemini and return its reply."""
    if not settings.gemini_api_key:
        raise AssistantUnavailable("The assistant is not available right now.")

    contents = [
        {"role": "user" if m.role == "user" else "model", "parts": [{"text": m.content}]}
        for m in messages
    ]

    try:
        from google import genai
        from google.genai import types

        client = genai.Client(
            api_key=settings.gemini_api_key,
            http_options=types.HttpOptions(timeout=int(settings.gemini_timeout_seconds * 1000)),
        )
        config = types.GenerateContentConfig(system_instruction=system_prompt(), temperature=0.4)

        def call():
            return client.models.generate_content(model=settings.gemini_model, contents=contents, config=config)

        try:
            response = call()
        except Exception as e:
            if not _is_transient(e):
                raise
            log.info("Gemini busy (%s), retrying once in %.0fs", str(e)[:60], RETRY_DELAY_SECONDS)
            time.sleep(RETRY_DELAY_SECONDS)
            response = call()
        text = (response.text or "").strip()
    except Exception as e:  # network error, bad key, quota, timeout...
        log.warning("Gemini chat call failed: %s", e)
        raise AssistantUnavailable("The assistant could not answer right now. Please try again.") from e

    if not text:
        raise AssistantUnavailable("The assistant could not answer right now. Please try again.")
    return text
