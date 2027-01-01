"""Reminders and events the student creates by typing free text (User Story 5.3.3, AB#45).

"Remind me to study for the exam on Thursday" goes to the study assistant. Gemini calls
create_reminder or create_event (chat_tools.py) with the details it understood. Nothing is created
then: the backend checks the details, works out the exact date from what the student wrote
(parse_when, task AB#156), and sends them back to the dashboard as a *proposal*. The chat shows it,
and only when the student presses Confirm (task AB#157) does the dashboard send it to
POST /api/reminders, which checks it again and saves it.

Saved in `personal_reminders` (supabase/migrations/20261209090000_personal_reminders.sql), one row per
item, with Row Level Security. The semester calendar shows them with the deadlines.

US 4.4.5 (AB#668, migration 20261229080000_reminder_calendar.sql): a reminder can belong to a task
(`moodle_id`), and `calendar_added_at` records that the student added it to Google Calendar
(google_calendar.add_reminder), so deleting it deletes its event too.

Dates are Israel time, like the rest of the backend.
"""
from __future__ import annotations

import re
import threading
import uuid
from datetime import date, datetime, time, timedelta, timezone
from typing import Literal, Optional, Protocol

from pydantic import BaseModel, Field, field_validator, model_validator

from .config import Settings
from .models import LOCAL_TIMEZONE

TABLE = "personal_reminders"
COLUMNS = "id,kind,title,starts_at,ends_at,created_at,moodle_id,calendar_added_at"
MAX_TITLE_CHARS = 200
MAX_DAYS_AHEAD = 400  # about a year and a month: further than that is almost certainly a mistake
DEFAULT_TIME = time(9, 0)  # when the student gave a day but no time
DEFAULT_EVENT_MINUTES = 60
MAX_EVENT_HOURS = 24
MAX_ITEMS = 500  # per student

Kind = Literal["reminder", "event"]


class WhenError(ValueError):
    """The date or time could not be understood, or is not allowed. The message says why."""


# --- Task 156: natural-language date and time -------------------------------------------------

_WEEKDAYS = {
    "monday": 0, "mon": 0, "tuesday": 1, "tue": 1, "tues": 1, "wednesday": 2, "wed": 2,
    "thursday": 3, "thu": 3, "thurs": 3, "friday": 4, "fri": 4, "saturday": 5, "sat": 5,
    "sunday": 6, "sun": 6,
    "שני": 0, "שלישי": 1, "רביעי": 2, "חמישי": 3, "שישי": 4, "שבת": 5, "ראשון": 6,
}
_RELATIVE_DAYS = {"today": 0, "tonight": 0, "tomorrow": 1, "היום": 0, "הערב": 0, "מחר": 1, "מחרתיים": 2}
# Longer phrases first: "afternoon" must not be read as "noon".
_PARTS_OF_DAY = {
    "afternoon": time(15, 0), "morning": time(9, 0), "noon": time(12, 0), "evening": time(19, 0),
    "tonight": time(20, 0), "night": time(20, 0),
    "אחר הצהריים": time(15, 0), "אחה\"צ": time(15, 0), "בבוקר": time(9, 0), "בצהריים": time(12, 0),
    "בערב": time(19, 0), "הערב": time(19, 0), "בלילה": time(20, 0),
}

# "in 5 hours", "in half an hour", "עוד 5 שעות", "בעוד שעתיים": how long from now (Bug AB#675).
_FROM_NOW = re.compile(
    r"\bin (?:(?P<n>\d{1,4})|(?P<half>half an)|an?) (?P<unit>hour|minute)s?\b"
    r"|(?<!\w)ב?עוד (?:(?P<he_n>\d{1,4}) (?P<he_unit>שעות|דקות)|"
    r"(?P<he_word>שעתיים|שעה וחצי|חצי שעה|רבע שעה|שעה|דקה))(?!\w)"
)
_HEBREW_MINUTES = {"שעתיים": 120, "שעה וחצי": 90, "שעה": 60, "חצי שעה": 30, "רבע שעה": 15, "דקה": 1}


def _find_from_now(text: str) -> Optional[timedelta]:
    """How long from now the text means, when it counts in hours or minutes. None when it does not."""
    m = _FROM_NOW.search(text)
    if not m:
        return None
    if m.group("he_word"):
        return timedelta(minutes=_HEBREW_MINUTES[m.group("he_word")])
    if m.group("half"):
        return timedelta(minutes=30)
    count = int(m.group("n") or m.group("he_n") or 1)
    in_hours = (m.group("unit") or m.group("he_unit")) in ("hour", "שעות")
    return timedelta(hours=count) if in_hours else timedelta(minutes=count)


def _find_time(text: str) -> Optional[time]:
    """A clock time in the text: 18:00, 18.30, 6pm, 6:30 pm, at 18, בשעה 18. None when there is none."""
    m = re.search(r"\b(\d{1,2})[:.](\d{2})\s*(am|pm)?\b", text)
    if m:
        hour, minute, half = int(m.group(1)), int(m.group(2)), m.group(3)
    else:
        m = re.search(r"\b(\d{1,2})\s*(am|pm)\b", text) or re.search(r"(?:\bat|בשעה)\s+(\d{1,2})\b(?!\s*/)", text)
        if not m:
            for words, value in _PARTS_OF_DAY.items():
                if words in text:
                    return value
            return None
        hour, minute = int(m.group(1)), 0
        half = m.group(2) if m.lastindex and m.lastindex >= 2 else None
    if half == "pm" and hour < 12:
        hour += 12
    if half == "am" and hour == 12:
        hour = 0
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise WhenError(f"{hour}:{minute:02d} is not a time of day")
    return time(hour, minute)


def _find_day(text: str, today: date) -> Optional[date]:
    """The day the text names: an ISO date, 10/12 (day/month, as in Israel), today, tomorrow,
    (next) Thursday, in 3 days, next week. None when it names no day."""
    m = re.search(r"\b(\d{4})-(\d{2})-(\d{2})\b", text)
    if m:
        try:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            raise WhenError(f"{m.group(0)} is not a real date")
    m = re.search(r"\b(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?\b", text)
    if m:
        day, month = int(m.group(1)), int(m.group(2))
        year = int(m.group(3)) if m.group(3) else today.year
        if year < 100:
            year += 2000
        try:
            found = date(year, month, day)
        except ValueError:
            raise WhenError(f"{m.group(0)} is not a real date (day/month)")
        if not m.group(3) and found < today:
            found = date(year + 1, month, day)
        return found
    m = re.search(r"\bin (\d{1,3}) days?\b|(?<!\w)ב?עוד (\d{1,3}) ימים", text)
    if m:
        return today + timedelta(days=int(m.group(1) or m.group(2)))
    if re.search(r"\bnext week\b|בשבוע הבא", text):
        return today + timedelta(days=7)
    for word, offset in _RELATIVE_DAYS.items():
        if re.search(rf"(?<!\w){re.escape(word)}(?!\w)", text):
            return today + timedelta(days=offset)
    for word, weekday in _WEEKDAYS.items():
        if re.search(rf"(?<!\w){re.escape(word)}(?!\w)", text):
            ahead = (weekday - today.weekday()) % 7
            if ahead == 0 or re.search(rf"\bnext {re.escape(word)}\b", text):
                ahead = ahead or 7
            return today + timedelta(days=ahead)
    return None


def parse_when(value: str, now: Optional[datetime] = None) -> tuple[datetime, bool]:
    """When `value` means, in Israel time, from `now`. Returns (the moment, whether a time was given).

    Accepts what Gemini sends (2026-12-10 or 2026-12-10T18:00) and what a student writes (Thursday,
    tomorrow at 6pm, 10/12 18:00, in 3 days, in 5 hours, יום חמישי בשעה 18:00). A day without a time is 09:00.
    Raises WhenError when no day can be found, the moment is in the past, or too far ahead.
    """
    now = (now or datetime.now(LOCAL_TIMEZONE)).astimezone(LOCAL_TIMEZONE)
    text = " ".join(str(value or "").split()).lower()
    if not text:
        raise WhenError("No date was given")
    m = re.fullmatch(r"(\d{4}-\d{2}-\d{2})[t ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(z|[+-]\d{2}:?\d{2})?", text)
    if m:  # an ISO date and time from the model
        try:
            moment = datetime.fromisoformat(text.upper().replace("Z", "+00:00"))
        except ValueError:
            raise WhenError(f"{value!r} is not a real date and time")
        moment = moment.replace(tzinfo=LOCAL_TIMEZONE) if moment.tzinfo is None else moment.astimezone(LOCAL_TIMEZONE)
        given = True
    else:
        day = _find_day(text, now.date())
        from_now = _find_from_now(text)
        if from_now is not None and day in (None, now.date()):  # "in 5 hours" needs no day; "today, in 5 hours"
            # Added in UTC, so the hour is right on the days the clock changes.
            start = now.replace(second=0, microsecond=0).astimezone(timezone.utc)
            return _in_range((start + from_now).astimezone(LOCAL_TIMEZONE), now), True
        if day is None:
            raise WhenError(
                f"Could not tell which day {value!r} means. Give a day, for example Thursday or 2026-12-10."
            )
        clock = _find_time(re.sub(r"\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}/\d{1,2}(?:/\d{2,4})?\b", " ", text))
        given = clock is not None
        moment = datetime.combine(day, clock or DEFAULT_TIME, LOCAL_TIMEZONE)
    return _in_range(moment, now), given


def _in_range(moment: datetime, now: datetime) -> datetime:
    if moment < now - timedelta(minutes=1):
        raise WhenError(f"{moment:%A %d %B %Y %H:%M} is in the past")
    if moment > now + timedelta(days=MAX_DAYS_AHEAD):
        raise WhenError(f"{moment:%d %B %Y} is too far ahead")
    return moment


# --- What is proposed, and what is saved ------------------------------------------------------

class ReminderIn(BaseModel):
    """A reminder or an event the student confirmed (POST /api/reminders). Checked again here: the
    dashboard sends back what the chat proposed, and nothing from the browser is trusted."""

    kind: Kind
    title: str = Field(..., min_length=1, max_length=MAX_TITLE_CHARS)
    starts_at: datetime = Field(..., description="When the reminder goes off, or the event starts")
    ends_at: Optional[datetime] = Field(None, description="When the event ends (events only)")
    moodle_id: Optional[str] = Field(
        None, min_length=1, max_length=100, description="The task the reminder is about, if any (US 4.4.5)"
    )

    @field_validator("title")
    @classmethod
    def _title(cls, value: str) -> str:
        value = " ".join(value.split())
        if not value:
            raise ValueError("The title must not be empty")
        return value

    @field_validator("starts_at", "ends_at")
    @classmethod
    def _aware(cls, value: Optional[datetime]) -> Optional[datetime]:
        if value is None:
            return None
        return value.replace(tzinfo=LOCAL_TIMEZONE) if value.tzinfo is None else value

    @model_validator(mode="after")
    def _check(self) -> "ReminderIn":
        now = datetime.now(LOCAL_TIMEZONE)
        if self.starts_at < now - timedelta(minutes=5):
            raise ValueError("This time has already passed. Ask the assistant again with a new time.")
        if self.starts_at > now + timedelta(days=MAX_DAYS_AHEAD):
            raise ValueError("This date is too far ahead.")
        if self.kind == "reminder" and self.ends_at is not None:
            raise ValueError("A reminder has no end time")
        if self.ends_at is not None:
            if self.ends_at <= self.starts_at:
                raise ValueError("The event must end after it starts")
            if self.ends_at - self.starts_at > timedelta(hours=MAX_EVENT_HOURS):
                raise ValueError(f"An event can last at most {MAX_EVENT_HOURS} hours")
        return self


class Proposal(ReminderIn):
    """What the assistant prepared, for the student to confirm in the chat (task 157)."""

    id: str = Field(default_factory=lambda: uuid.uuid4().hex, description="Identifies the proposal in the chat")
    time_given: bool = Field(True, description="False when the student gave no time and 09:00 was assumed")


class ReminderOut(ReminderIn):
    id: str
    created_at: datetime
    calendar_added_at: Optional[datetime] = Field(
        None, description="When it was added to the student's Google Calendar (US 4.4.5); null when it is not there"
    )

    @model_validator(mode="after")
    def _check(self) -> "ReminderOut":  # a saved item may be in the past: no time checks
        return self


def propose(
    kind: str,
    title: str,
    when: str,
    end: Optional[str] = None,
    duration_minutes=None,
    now: Optional[datetime] = None,
) -> Proposal:
    """Build a proposal from the model's arguments. Raises WhenError/ValueError with a reason."""
    if kind not in ("reminder", "event"):
        raise ValueError("kind must be reminder or event")
    starts_at, time_given = parse_when(when, now)
    ends_at = None
    if kind == "event":
        if end:
            # "18:00" or "6pm" alone means that time on the day the event starts.
            end = str(end)
            ends_at, _ = parse_when(end if re.search(r"\d{4}-\d{2}-\d{2}", end) else f"{starts_at:%Y-%m-%d} {end}", now)
        else:
            try:
                minutes = int(duration_minutes) if duration_minutes not in (None, "") else DEFAULT_EVENT_MINUTES
            except (TypeError, ValueError):
                minutes = DEFAULT_EVENT_MINUTES
            ends_at = starts_at + timedelta(minutes=max(5, min(minutes, MAX_EVENT_HOURS * 60)))
    return Proposal(kind=kind, title=str(title or ""), starts_at=starts_at, ends_at=ends_at, time_given=time_given)


# --- Stores (the same two kinds as semester.py) -----------------------------------------------

class ReminderStore(Protocol):
    def list(self, user_id: str) -> list[ReminderOut]: ...

    def add(self, user_id: str, item: ReminderIn) -> ReminderOut: ...

    def delete(self, user_id: str, item_id: str) -> bool: ...

    def get(self, user_id: str, item_id: str) -> Optional[ReminderOut]: ...

    def set_calendar_added(self, user_id: str, item_id: str, at: Optional[datetime]) -> None: ...


class MemoryReminderStore:
    def __init__(self) -> None:
        self._rows: dict[str, list[ReminderOut]] = {}
        self._lock = threading.Lock()

    def list(self, user_id: str) -> list[ReminderOut]:
        with self._lock:
            return sorted(self._rows.get(user_id, []), key=lambda r: r.starts_at)

    def add(self, user_id: str, item: ReminderIn) -> ReminderOut:
        saved = ReminderOut(id=str(uuid.uuid4()), created_at=datetime.now(LOCAL_TIMEZONE), **item.model_dump())
        with self._lock:
            self._rows.setdefault(user_id, []).append(saved)
        return saved

    def delete(self, user_id: str, item_id: str) -> bool:
        with self._lock:
            rows = self._rows.get(user_id, [])
            kept = [r for r in rows if r.id != item_id]
            self._rows[user_id] = kept
            return len(kept) != len(rows)

    def get(self, user_id: str, item_id: str) -> Optional[ReminderOut]:
        with self._lock:
            return next((r for r in self._rows.get(user_id, []) if r.id == item_id), None)

    def set_calendar_added(self, user_id: str, item_id: str, at: Optional[datetime]) -> None:
        with self._lock:
            self._rows[user_id] = [
                r.model_copy(update={"calendar_added_at": at}) if r.id == item_id else r
                for r in self._rows.get(user_id, [])
            ]


class SupabaseReminderStore:
    def __init__(self, settings: Settings, access_token: str) -> None:
        import httpx
        from supabase import ClientOptions, create_client

        options = ClientOptions(
            postgrest_client_timeout=httpx.Timeout(
                settings.db_timeout_seconds, connect=settings.db_connect_timeout_seconds
            ),
        )
        self._client = create_client(settings.supabase_url, settings.supabase_key, options=options)
        # Act as the student, not as an admin, so Row Level Security applies.
        self._client.postgrest.auth(access_token)

    def list(self, user_id: str) -> list[ReminderOut]:
        res = (
            self._client.table(TABLE)
            .select(COLUMNS)
            .eq("user_id", user_id)
            .order("starts_at")
            .limit(MAX_ITEMS)
            .execute()
        )
        return [ReminderOut(**row) for row in res.data or []]

    def add(self, user_id: str, item: ReminderIn) -> ReminderOut:
        row = {
            "user_id": user_id,
            "kind": item.kind,
            "title": item.title,
            "starts_at": item.starts_at.isoformat(),
            "ends_at": item.ends_at.isoformat() if item.ends_at else None,
            "moodle_id": item.moodle_id,
        }
        res = self._client.table(TABLE).insert(row).execute()
        return ReminderOut(**res.data[0])

    def delete(self, user_id: str, item_id: str) -> bool:
        res = self._client.table(TABLE).delete().eq("user_id", user_id).eq("id", item_id).execute()
        return bool(res.data)

    def get(self, user_id: str, item_id: str) -> Optional[ReminderOut]:
        res = self._client.table(TABLE).select(COLUMNS).eq("user_id", user_id).eq("id", item_id).limit(1).execute()
        return ReminderOut(**res.data[0]) if res.data else None

    def set_calendar_added(self, user_id: str, item_id: str, at: Optional[datetime]) -> None:
        (
            self._client.table(TABLE)
            .update({"calendar_added_at": at.isoformat() if at else None})
            .eq("user_id", user_id)
            .eq("id", item_id)
            .execute()
        )
