"""Quick questions in the chat, answered without AI (User Story 5.3.5, AB#572).

The chat panel has four buttons: next assignment, this week, this month, overdue. Their answers
come straight from the student's own synced tasks (the same list as GET /api/tasks), with no
Gemini call, so they are instant, free, and never count toward the daily AI quota (US 5.1.2).

The windows are the summary widgets' rules (summary.py), measured from the moment of the
request, so a button and a widget always agree:
- Only open tasks with a due date count. Done tasks and tasks without a date are left out.
- overdue:  the deadline has passed (due < now), from the very second it passes. Most recent first.
- week:     due within the next 7 days (now <= due < now + 7 days). Soonest first.
- month:    due within the next 30 days. Soonest first.
- next:     the open task with the soonest deadline that has not passed yet.

Task 575: the answer is Markdown in the chat's own format (course, title, due date with
weekday and time). Moodle text is escaped, so a "$" or "*" in a title shows as written instead
of turning into math or bold.
"""
import re
from datetime import datetime, timedelta, timezone
from enum import Enum

from pydantic import BaseModel, Field

from .models import LOCAL_TIMEZONE, TaskOut
from .summary import WEEK_DAYS

MONTH_DAYS = 30
MAX_LISTED = 10  # longer lists end with "…and N more"


class QuickQuestion(str, Enum):
    next = "next"
    week = "week"
    month = "month"
    overdue = "overdue"


# What the student "asked": shown in the chat as their message (the button's label).
QUESTION_TEXT = {
    QuickQuestion.next: "What's my next assignment?",
    QuickQuestion.week: "What's due this week?",
    QuickQuestion.month: "What's due this month?",
    QuickQuestion.overdue: "What's overdue?",
}


class QuickAnswer(BaseModel):
    question: str = Field(..., description="The question as the chat shows it, in the student's name")
    reply: str = Field(..., description="The answer, in Markdown like the assistant's replies")
    count: int = Field(..., description="How many tasks match (all of them, also those past MAX_LISTED)")


_MARKDOWN_SPECIAL = re.compile(r"([\\`*_\[\]()#$<>|~])")


def _escape(text: str) -> str:
    return _MARKDOWN_SPECIAL.sub(r"\\\1", " ".join(text.split()))


def _aware(due: datetime) -> datetime:
    return due if due.tzinfo else due.replace(tzinfo=LOCAL_TIMEZONE)


def _when(due: datetime) -> str:
    """'Thu 10 Dec, 23:59' in Israel time."""
    local = due.astimezone(LOCAL_TIMEZONE)
    return f"{local:%a} {local.day} {local:%b}, {local:%H:%M}"


def _ago(due: datetime, now: datetime) -> str:
    seconds = (now - due).total_seconds()
    if seconds < 3600:
        n, unit = max(1, int(seconds // 60)), "minute"
    elif seconds < 86400:
        n, unit = int(seconds // 3600), "hour"
    else:
        n, unit = int(seconds // 86400), "day"
    return f"{n} {unit}{'s' if n != 1 else ''} ago"


def _line(task: TaskOut, now: datetime, overdue: bool) -> str:
    title = _escape(task.title)
    if task.moodle_url and task.moodle_url.startswith(("https://", "http://")):
        title = f"[{title}](<{task.moodle_url}>)"
    course = f"**{_escape(task.course_name)}**: " if task.course_name else ""
    due = _aware(task.due_date)
    late = f" ({_ago(due, now)})" if overdue else ""
    return f"- {course}{title}, due {_when(due)}{late}"


def _open_with_date(tasks: list[TaskOut]) -> list[TaskOut]:
    return [t for t in tasks if t.status == "open" and t.due_date is not None]


def select(tasks: list[TaskOut], question: QuickQuestion, now: datetime) -> list[TaskOut]:
    """The tasks that answer `question`, in the order they are shown."""
    now_utc = now.astimezone(timezone.utc)
    dated = _open_with_date(tasks)
    if question is QuickQuestion.overdue:
        late = [t for t in dated if _aware(t.due_date) < now_utc]
        return sorted(late, key=lambda t: _aware(t.due_date), reverse=True)

    upcoming = sorted((t for t in dated if _aware(t.due_date) >= now_utc), key=lambda t: _aware(t.due_date))
    if question is QuickQuestion.next:
        return upcoming[:1]
    days = WEEK_DAYS if question is QuickQuestion.week else MONTH_DAYS
    end = now_utc + timedelta(days=days)
    return [t for t in upcoming if _aware(t.due_date) < end]


_EMPTY = {
    QuickQuestion.next: "You have no upcoming deadlines. 🎉",
    QuickQuestion.week: "Nothing is due in the next 7 days. 🎉",
    QuickQuestion.month: "Nothing is due in the next 30 days. 🎉",
    QuickQuestion.overdue: "Nothing is overdue. 🎉",
}


def _heading(question: QuickQuestion, count: int) -> str:
    tasks = f"{count} task{'s' if count != 1 else ''}"
    return {
        QuickQuestion.next: "Your next assignment:",
        QuickQuestion.week: f"{tasks} due in the next 7 days:",
        QuickQuestion.month: f"{tasks} due in the next 30 days:",
        QuickQuestion.overdue: f"{tasks} past the deadline:",
    }[question]


def answer(tasks: list[TaskOut], question: QuickQuestion, now: datetime | None = None) -> QuickAnswer:
    """Answer one quick question from `tasks`. `now` is injectable so tests don't depend on the clock."""
    now = (now or datetime.now(LOCAL_TIMEZONE)).astimezone(LOCAL_TIMEZONE)
    found = select(tasks, question, now)
    if not found:
        reply = _EMPTY[question]
    else:
        overdue = question is QuickQuestion.overdue
        lines = [_heading(question, len(found)), ""]
        lines += [_line(t, now, overdue) for t in found[:MAX_LISTED]]
        if len(found) > MAX_LISTED:
            lines.append(f"- …and {len(found) - MAX_LISTED} more. See the task list for all of them.")
        reply = "\n".join(lines)
    return QuickAnswer(question=QUESTION_TEXT[question], reply=reply, count=len(found))
