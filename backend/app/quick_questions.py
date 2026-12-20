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

Bug AB#626: `lang="he"` gives the question and the answer in Hebrew, for the app's Hebrew view.
The tasks themselves (course names, titles) are Moodle's and are never translated.

Task 575: the answer is Markdown in the chat's own format (course, title, due date with
weekday and time). Moodle text is escaped, so a "$" or "*" in a title shows as written instead
of turning into math or bold.
"""
import re
from datetime import datetime, timedelta, timezone
from enum import Enum
from typing import Literal

from pydantic import BaseModel, Field

from .models import LOCAL_TIMEZONE, TaskOut
from .summary import WEEK_DAYS

MONTH_DAYS = 30
MAX_LISTED = 10  # longer lists end with "…and N more"
Language = Literal["en", "he"]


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

QUESTION_TEXT_HE = {
    QuickQuestion.next: "מה המטלה הבאה שלי?",
    QuickQuestion.week: "מה צריך להגיש השבוע?",
    QuickQuestion.month: "מה צריך להגיש החודש?",
    QuickQuestion.overdue: "מה עבר את מועד ההגשה?",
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


_HE_WEEKDAYS = ["ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳", "א׳"]  # Monday first, like datetime.weekday()


def _when(due: datetime, lang: Language = "en") -> str:
    """'Thu 10 Dec, 23:59' (or 'יום ה׳ 10.12, 23:59') in Israel time."""
    local = due.astimezone(LOCAL_TIMEZONE)
    if lang == "he":
        return f"יום {_HE_WEEKDAYS[local.weekday()]} {local.day}.{local.month}, {local:%H:%M}"
    return f"{local:%a} {local.day} {local:%b}, {local:%H:%M}"


# Hebrew: one, two (its own word) and many of each unit.
_HE_UNITS = {
    "minute": ("דקה", "שתי דקות", "דקות"),
    "hour": ("שעה", "שעתיים", "שעות"),
    "day": ("יום", "יומיים", "ימים"),
}


def _ago(due: datetime, now: datetime, lang: Language = "en") -> str:
    seconds = (now - due).total_seconds()
    if seconds < 3600:
        n, unit = max(1, int(seconds // 60)), "minute"
    elif seconds < 86400:
        n, unit = int(seconds // 3600), "hour"
    else:
        n, unit = int(seconds // 86400), "day"
    if lang == "he":
        one, two, many = _HE_UNITS[unit]
        return f"לפני {one if n == 1 else two if n == 2 else f'{n} {many}'}"
    return f"{n} {unit}{'s' if n != 1 else ''} ago"


def _line(task: TaskOut, now: datetime, overdue: bool, lang: Language = "en") -> str:
    title = _escape(task.title)
    if task.moodle_url and task.moodle_url.startswith(("https://", "http://")):
        title = f"[{title}](<{task.moodle_url}>)"
    course = f"**{_escape(task.course_name)}**: " if task.course_name else ""
    due = _aware(task.due_date)
    late = f" ({_ago(due, now, lang)})" if overdue else ""
    if lang == "he":
        return f"- {course}{title}, להגשה עד {_when(due, lang)}{late}"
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

_EMPTY_HE = {
    QuickQuestion.next: "אין לך מועדי הגשה קרובים. 🎉",
    QuickQuestion.week: "אין שום הגשה ב-7 הימים הקרובים. 🎉",
    QuickQuestion.month: "אין שום הגשה ב-30 הימים הקרובים. 🎉",
    QuickQuestion.overdue: "אין מטלות שעבר מועד ההגשה שלהן. 🎉",
}


def _heading(question: QuickQuestion, count: int, lang: Language = "en") -> str:
    if lang == "he":
        tasks = "משימה אחת" if count == 1 else f"{count} משימות"
        return {
            QuickQuestion.next: "המטלה הבאה שלך:",
            QuickQuestion.week: f"{tasks} להגשה ב-7 הימים הקרובים:",
            QuickQuestion.month: f"{tasks} להגשה ב-30 הימים הקרובים:",
            QuickQuestion.overdue: f"{tasks} אחרי מועד ההגשה:",
        }[question]
    tasks = f"{count} task{'s' if count != 1 else ''}"
    return {
        QuickQuestion.next: "Your next assignment:",
        QuickQuestion.week: f"{tasks} due in the next 7 days:",
        QuickQuestion.month: f"{tasks} due in the next 30 days:",
        QuickQuestion.overdue: f"{tasks} past the deadline:",
    }[question]


def answer(
    tasks: list[TaskOut], question: QuickQuestion, now: datetime | None = None, lang: Language = "en"
) -> QuickAnswer:
    """Answer one quick question from `tasks`, in English or Hebrew (`lang`).

    `now` is injectable so tests don't depend on the clock."""
    now = (now or datetime.now(LOCAL_TIMEZONE)).astimezone(LOCAL_TIMEZONE)
    found = select(tasks, question, now)
    if not found:
        reply = (_EMPTY_HE if lang == "he" else _EMPTY)[question]
    else:
        overdue = question is QuickQuestion.overdue
        lines = [_heading(question, len(found), lang), ""]
        lines += [_line(t, now, overdue, lang) for t in found[:MAX_LISTED]]
        more = len(found) - MAX_LISTED
        if more > 0:
            lines.append(
                f"- …ועוד {more}. כל המשימות מופיעות ברשימה." if lang == "he"
                else f"- …and {more} more. See the task list for all of them."
            )
        reply = "\n".join(lines)
    question_text = (QUESTION_TEXT_HE if lang == "he" else QUESTION_TEXT)[question]
    return QuickAnswer(question=question_text, reply=reply, count=len(found))
