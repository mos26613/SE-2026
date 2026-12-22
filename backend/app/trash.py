"""When the trash is emptied (User Story 4.1.6, AB#639).

A task in the trash has the status 'dismissed' and `trashed_at`. Emptying the trash never deletes a
row: it sets `hidden`, like Delete on the Trash page, because the sync would add a missing row again.

The trash is emptied once a semester, by the sync (POST /api/tasks/sync), so no scheduled job is
needed. The student's own semester dates (US 4.3.4) decide: what was moved to the trash before the
current semester started, or before the last one ended, goes. Whatever the dates say, also when none
are saved, a task stays in the trash for MAX_DAYS at most, which is about one semester.
"""
from datetime import datetime, time, timedelta

from .models import LOCAL_TIMEZONE
from .semester import SemesterDates

MAX_DAYS = 180


def empty_before(semester: SemesterDates | None, now: datetime) -> datetime:
    """Tasks moved to the trash before this moment are emptied from it. `now` has a time zone."""
    oldest = now - timedelta(days=MAX_DAYS)
    if semester is None:
        return oldest
    # Semester dates are Israel calendar days, both included.
    starts = datetime.combine(semester.start_date, time.min, LOCAL_TIMEZONE)
    ended = datetime.combine(semester.end_date + timedelta(days=1), time.min, LOCAL_TIMEZONE)
    return max([oldest, *(moment for moment in (starts, ended) if moment <= now)])
