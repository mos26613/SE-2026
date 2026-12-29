"""Bulk export of the student's upcoming deadlines (User Story 3.4.2, AB#434).

GET /api/tasks/export?format=ics|csv returns every upcoming task (deadline not yet passed, not
filtered out by the AI, not done) as one file:

- ICS (iCalendar, RFC 5545): opens in Google Calendar, Outlook and Apple Calendar. One VEVENT per
  task, at the deadline, with a stable UID so importing the file twice updates instead of
  duplicating.
- CSV: one row per task, UTF-8 with a BOM so Excel shows Hebrew correctly.

US 4.4.5 (AB#668): the ICS file also holds the student's own upcoming reminders and events, each with
an alert at its time (an event: half an hour before), for a student whose calendar is not Google.

Both formats are produced by generators that yield the file piece by piece, and the endpoint
streams them (StreamingResponse), so the file is never built as one big string in memory. The task
list itself is still read in one query (store.list_tasks), as for the dashboard; at our size (at most
a few hundred tasks per student) that is a few hundred KB. Reading the database page by page would
be the next step if a student ever had tens of thousands of tasks.
"""
from __future__ import annotations

import csv
import io
from collections.abc import Iterable, Iterator
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from .models import TaskOut

PRODID = "-//MASHAB//Smart Student Task Hub//EN"
UID_DOMAIN = "task-hub.se-2026"
CSV_COLUMNS = ["title", "course", "due_date", "category", "priority", "summary", "moodle_url", "moodle_id"]
EVENT_LENGTH = timedelta(minutes=30)  # calendars need an end; the deadline is the start
# CSV dates are written in Israel time, so Excel shows the same hour as Moodle (ICS uses UTC, which
# calendar apps convert to the viewer's time zone by themselves).
LOCAL_TIMEZONE = ZoneInfo("Asia/Jerusalem")


def upcoming(tasks: Iterable[TaskOut], now: datetime | None = None) -> Iterator[TaskOut]:
    """Tasks with a deadline still ahead, still open (not done, not removed) and not filtered out, in order."""
    now = now or datetime.now(timezone.utc)
    for task in tasks:
        if task.due_date is None or task.status != "open" or not task.is_relevant:
            continue
        due = task.due_date if task.due_date.tzinfo else task.due_date.replace(tzinfo=timezone.utc)
        if due >= now:
            yield task


# --- ICS ----------------------------------------------------------------------------------


def _ics_escape(text: str) -> str:
    # RFC 5545 3.3.11: backslash, semicolon and comma are escaped; newlines become \n.
    return (
        text.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\r\n", "\\n").replace("\n", "\\n")
    )


def _ics_fold(line: str) -> str:
    """Lines longer than 75 octets are folded (RFC 5545 3.1), without splitting a UTF-8 character."""
    encoded = line.encode("utf-8")
    if len(encoded) <= 75:
        return line + "\r\n"
    parts, current, size = [], "", 0
    for char in line:
        char_size = len(char.encode("utf-8"))
        limit = 75 if not parts else 74  # continuation lines start with a space
        if size + char_size > limit:
            parts.append(current)
            current, size = "", 0
        current += char
        size += char_size
    parts.append(current)
    return "\r\n ".join(parts) + "\r\n"


def _ics_time(value: datetime) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


REMINDER_LENGTH = timedelta(minutes=15)
EVENT_ALERT = "-PT30M"


def upcoming_reminders(reminders: Iterable, now: datetime | None = None) -> Iterator:
    """The reminders and events (ReminderOut) that have not happened yet, soonest first."""
    now = now or datetime.now(timezone.utc)

    def start(r):
        return r.starts_at if r.starts_at.tzinfo else r.starts_at.replace(tzinfo=timezone.utc)

    yield from sorted((r for r in reminders if start(r) >= now), key=start)


def _reminder_lines(reminder, stamp: str) -> list[str]:
    end = reminder.ends_at or reminder.starts_at + REMINDER_LENGTH
    alert = "PT0M" if reminder.kind == "reminder" else EVENT_ALERT
    return [
        "BEGIN:VEVENT",
        f"UID:reminder-{_ics_escape(reminder.id)}@{UID_DOMAIN}",
        f"DTSTAMP:{stamp}",
        f"DTSTART:{_ics_time(reminder.starts_at)}",
        f"DTEND:{_ics_time(end)}",
        f"SUMMARY:{_ics_escape(reminder.title)}",
        "BEGIN:VALARM", "ACTION:DISPLAY", f"DESCRIPTION:{_ics_escape(reminder.title)}", f"TRIGGER:{alert}",
        "END:VALARM",
        "END:VEVENT",
    ]


def ics_lines(tasks: Iterable[TaskOut], now: datetime | None = None, reminders: Iterable = ()) -> Iterator[str]:
    """The calendar file, one (folded) line at a time: the deadlines, then the reminders (US 4.4.5)."""
    stamp = _ics_time(now or datetime.now(timezone.utc))
    yield "BEGIN:VCALENDAR\r\n"
    yield "VERSION:2.0\r\n"
    yield f"PRODID:{PRODID}\r\n"
    yield "CALSCALE:GREGORIAN\r\n"
    yield "METHOD:PUBLISH\r\n"
    yield "X-WR-CALNAME:Moodle deadlines\r\n"
    for task in tasks:
        due = task.due_date
        title = task.title if not task.course_name else f"{task.title} ({task.course_name})"
        description = "\n".join(part for part in (task.ai_summary, task.moodle_url) if part)
        lines = [
            "BEGIN:VEVENT",
            f"UID:{_ics_escape(task.moodle_id)}@{UID_DOMAIN}",
            f"DTSTAMP:{stamp}",
            f"DTSTART:{_ics_time(due)}",
            f"DTEND:{_ics_time(due + EVENT_LENGTH)}",
            f"SUMMARY:{_ics_escape(title)}",
        ]
        if description:
            lines.append(f"DESCRIPTION:{_ics_escape(description)}")
        if task.moodle_url:
            lines.append(f"URL:{task.moodle_url}")
        if task.ai_category:
            lines.append(f"CATEGORIES:{_ics_escape(task.ai_category)}")
        lines += ["BEGIN:VALARM", "ACTION:DISPLAY", f"DESCRIPTION:{_ics_escape(title)}", "TRIGGER:-PT24H", "END:VALARM"]
        lines.append("END:VEVENT")
        for line in lines:
            yield _ics_fold(line)
    for reminder in reminders:
        for line in _reminder_lines(reminder, stamp):
            yield _ics_fold(line)
    yield "END:VCALENDAR\r\n"


# --- CSV ----------------------------------------------------------------------------------


def _csv_safe(value: object) -> str:
    """Text that starts with = + - @ could run as a formula in Excel: prefix it with a quote."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def _csv_time(value: datetime | None) -> str:
    """The deadline in Israel time, e.g. 2026-12-05T23:59:00+02:00."""
    if value is None:
        return ""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(LOCAL_TIMEZONE).isoformat()


def csv_rows(tasks: Iterable[TaskOut]) -> Iterator[str]:
    """The CSV file, one row at a time (the first piece starts with a UTF-8 BOM for Excel)."""
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\r\n")

    def flush() -> str:
        text = buffer.getvalue()
        buffer.seek(0)
        buffer.truncate(0)
        return text

    writer.writerow(CSV_COLUMNS)
    yield "\ufeff" + flush()
    for task in tasks:
        writer.writerow(
            [
                _csv_safe(task.title),
                _csv_safe(task.course_name),
                _csv_time(task.due_date),
                _csv_safe(task.ai_category),
                task.ai_priority if task.ai_priority is not None else "",
                _csv_safe(task.ai_summary),
                _csv_safe(task.moodle_url),
                _csv_safe(task.moodle_id),
            ]
        )
        yield flush()


def encode(pieces: Iterable[str], batch_size: int = 64 * 1024) -> Iterator[bytes]:
    """Group small text pieces into ~64 KB UTF-8 chunks for the HTTP stream."""
    batch: list[str] = []
    size = 0
    for piece in pieces:
        batch.append(piece)
        size += len(piece)
        if size >= batch_size:
            yield "".join(batch).encode("utf-8")
            batch, size = [], 0
    if batch:
        yield "".join(batch).encode("utf-8")
