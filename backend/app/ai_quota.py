"""The daily AI quota and token tracking (User Story 5.1.2, AB#36).

Every AI request a student makes (the chat, the appeal analysis, the appeal letter) is metered:

- Task 120, tracking: ai_gateway.generate() adds the tokens of every Gemini call (the response's
  usage_metadata) to the meter of the request in progress. When the request ends, one row goes to
  the ai_usage table (supabase/migrations/20261203210000_ai_usage.sql): who, when, what for, the
  model, and the input / output / total tokens, with the chat's function-call rounds added together.
- Task 119, the quota: before Gemini is called, the student's rows of today (Israel time, so it
  resets at midnight) are counted. Over `ai_daily_request_limit` requests or `ai_daily_token_limit`
  tokens, the request is refused with 429 and a message for the student (task 121). The per-minute
  limit on the same endpoints is in rate_limit.RULES.

What does not count: the quick questions (no AI), an injection attempt refused before Gemini
(no call, so no row), and a request whose Gemini call failed (an error or a timeout: Gemini
returned nothing, so there are no tokens to record and no row is saved). A request where Gemini
did answer but the reply could not be used (for example, an empty answer) is saved with
succeeded=false: its tokens are tracked and count toward the token cap, but it is not one of the
day's requests.

If the usage table can't be read, the student is let through and the error is logged: a database
hiccup should not switch the assistant off. Two requests sent at the very same moment can both pass
at the limit; the per-minute limit keeps that to a request or two.
"""
import logging
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import datetime, time, timezone
from typing import Any, Iterator, Optional, Protocol

from fastapi import Depends, HTTPException, Response, status

from .auth import CurrentUser, get_current_user
from .config import Settings, get_settings
from .models import LOCAL_TIMEZONE

log = logging.getLogger(__name__)

USAGE_TABLE = "ai_usage"
REMAINING_HEADER = "X-AI-Requests-Remaining"


# --- task 120: the meter of the request in progress ---

@dataclass
class Meter:
    purpose: str
    calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0
    model: Optional[str] = None

    def add(self, response: Any, model: str) -> None:
        """Add one Gemini response. A response without usage data still counts as a call."""
        self.calls += 1
        self.model = model
        usage = getattr(response, "usage_metadata", None)
        prompt = _tokens(usage, "prompt_token_count")
        output = _tokens(usage, "candidates_token_count") + _tokens(usage, "thoughts_token_count")
        total = _tokens(usage, "total_token_count") or prompt + output
        self.input_tokens += prompt
        self.output_tokens += output
        self.total_tokens += total


def _tokens(usage: Any, name: str) -> int:
    value = getattr(usage, name, None) if usage is not None else None
    return int(value) if isinstance(value, (int, float)) else 0


_current: ContextVar[Optional[Meter]] = ContextVar("ai_meter", default=None)


def record_call(response: Any, model: str) -> None:
    """Called by ai_gateway.generate after every successful Gemini call."""
    meter = _current.get()
    if meter is not None:
        meter.add(response, model)


# --- the usage rows ---

@dataclass
class Usage:
    requests: int = 0
    tokens: int = 0


class UsageStore(Protocol):
    def used_since(self, user_id: str, since: datetime) -> Usage: ...
    def record(self, user_id: str, row: dict) -> None: ...


@dataclass
class MemoryUsageStore:
    """Dev mode and tests: the rows live in memory."""
    rows: list[dict] = field(default_factory=list)

    def used_since(self, user_id: str, since: datetime) -> Usage:
        mine = [r for r in self.rows if r["user_id"] == user_id and r["created_at"] >= since
                and r["purpose"] != "task-filter"]
        return Usage(requests=sum(1 for r in mine if r["succeeded"]), tokens=sum(r["total_tokens"] for r in mine))

    def record(self, user_id: str, row: dict) -> None:
        self.rows.append({"created_at": datetime.now(timezone.utc), **row, "user_id": user_id})

    def clear(self) -> None:
        self.rows.clear()


class SupabaseUsageStore:
    """The ai_usage table, as the logged-in student: RLS lets them insert and read only their own rows."""

    def __init__(self, settings: Settings, access_token: str) -> None:
        import httpx
        from supabase import ClientOptions, create_client

        options = ClientOptions(
            postgrest_client_timeout=httpx.Timeout(
                settings.db_timeout_seconds, connect=settings.db_connect_timeout_seconds
            )
        )
        self._client = create_client(settings.supabase_url, settings.supabase_key, options=options)
        self._client.postgrest.auth(access_token)

    def used_since(self, user_id: str, since: datetime) -> Usage:
        res = (
            self._client.table(USAGE_TABLE)
            .select("total_tokens,succeeded")
            .eq("user_id", user_id)
            .gte("created_at", since.isoformat())
            .neq("purpose", "task-filter")
            .execute()
        )
        return Usage(
            requests=sum(1 for r in res.data if r.get("succeeded")),
            tokens=sum(int(r.get("total_tokens") or 0) for r in res.data),
        )

    def record(self, user_id: str, row: dict) -> None:
        self._client.table(USAGE_TABLE).insert({**row, "user_id": user_id}).execute()


_memory_usage = MemoryUsageStore()  # dev mode (no SUPABASE_URL)


def get_usage_store(
    user: CurrentUser = Depends(get_current_user), settings: Settings = Depends(get_settings)
) -> UsageStore:
    if settings.dev_mode:
        return _memory_usage
    return SupabaseUsageStore(settings, user.access_token)


# --- task 119: the quota ---

def start_of_today(now: Optional[datetime] = None) -> datetime:
    """Midnight in Israel today, as a UTC moment: the quota resets then."""
    local = (now or datetime.now(LOCAL_TIMEZONE)).astimezone(LOCAL_TIMEZONE)
    return datetime.combine(local.date(), time(0), tzinfo=LOCAL_TIMEZONE).astimezone(timezone.utc)


def quota_message(settings: Settings) -> str:
    """Task 121: what the student reads when the day's AI requests are used up."""
    return (
        f"You've used your {settings.ai_daily_request_limit} AI requests for today. They reset at midnight. "
        "The quick questions in a new chat still work."
    )


def check(store: UsageStore, user_id: str, settings: Settings, now: Optional[datetime] = None) -> Optional[int]:
    """Refuse with 429 when the student is over today's quota. Returns the requests left before this
    one, or None when the usage could not be read (the student is let through)."""
    if not settings.ai_quota_enabled:
        return None
    try:
        used = store.used_since(user_id, start_of_today(now))
    except Exception:
        log.exception("Reading AI usage failed; letting the request through")
        return None
    if used.requests >= settings.ai_daily_request_limit or used.tokens >= settings.ai_daily_token_limit:
        log.info("AI quota reached (%s requests, %s tokens today)", used.requests, used.tokens)
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, quota_message(settings), headers={REMAINING_HEADER: "0"})
    return settings.ai_daily_request_limit - used.requests


@contextmanager
def metered(
    store: UsageStore,
    user_id: str,
    settings: Settings,
    purpose: str,
    response: Optional[Response] = None,
    *,
    check_quota: bool = True,
) -> Iterator[Meter]:
    """Wrap one AI request: check the quota, meter the Gemini calls inside, save one usage row.

    On success, `response` gets the X-AI-Requests-Remaining header (the requests left after this one).
    check_quota=False when the caller already called check() (a streamed answer checks before it starts).
    """
    left = check(store, user_id, settings) if check_quota else None
    meter = Meter(purpose=purpose)
    token = _current.set(meter)
    succeeded = False
    try:
        yield meter
        succeeded = True
    finally:
        _current.reset(token)
        if meter.calls:
            _save(store, user_id, meter, succeeded)
        if succeeded and response is not None and left is not None:
            response.headers[REMAINING_HEADER] = str(max(0, left - (1 if meter.calls else 0)))


def _save(store: UsageStore, user_id: str, meter: Meter, succeeded: bool) -> None:
    row = {
        "purpose": meter.purpose,
        "model": meter.model,
        "input_tokens": meter.input_tokens,
        "output_tokens": meter.output_tokens,
        "total_tokens": meter.total_tokens,
        "succeeded": succeeded,
    }
    try:
        store.record(user_id, row)
    except Exception:
        log.exception("Saving AI usage failed")
