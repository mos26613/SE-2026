"""Summary statistics for student tasks."""
from datetime import datetime, timedelta, timezone
from pydantic import BaseModel


class TaskSummary(BaseModel):
    total: int = 0
    overdue: int = 0
    due_today: int = 0
    due_this_week: int = 0


def summarize(tasks: list) -> TaskSummary:
    now = datetime.now(timezone.utc)
    end_of_day = now.replace(hour=23, minute=59, second=59, microsecond=999999)
    end_of_week = now + timedelta(days=7)

    overdue = 0
    due_today = 0
    due_this_week = 0

    for task in tasks:
        due = getattr(task, "due_date", None) if not isinstance(task, dict) else task.get("due_date")
        if not due:
            continue
        if isinstance(due, str):
            try:
                due = datetime.fromisoformat(due.replace("Z", "+00:00"))
            except ValueError:
                continue
        if due.tzinfo is None:
            due = due.replace(tzinfo=timezone.utc)

        if due < now:
            overdue += 1
        elif due <= end_of_day:
            due_today += 1
        elif due <= end_of_week:
            due_this_week += 1

    return TaskSummary(
        total=len(tasks),
        overdue=overdue,
        due_today=due_today,
        due_this_week=due_this_week,
    )