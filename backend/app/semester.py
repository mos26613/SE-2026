"""The student's semester dates (User Story 4.3.4, AB#30).

The semester calendar shows only the days from `start_date` to `end_date`, both included. The
dates are calendar days with no time or time zone, like the dashboard's Israel days.

The rules (the same ones the database checks in supabase/migrations/20261208200000_semester_settings.sql):
- the end is on or after the start;
- a semester lasts at most MAX_SEMESTER_DAYS days (a year), so a typo in the year is caught;
- both dates are between MIN_YEAR and MAX_YEAR.

Two stores with the same methods: SupabaseSemesterStore for the real database (acting as the
student, so Row Level Security applies) and MemorySemesterStore for dev mode and the tests.
"""
from __future__ import annotations

import threading
from datetime import date, datetime, timezone
from typing import Protocol

from pydantic import BaseModel, Field, model_validator

from .config import Settings

TABLE = "semester_settings"
MAX_SEMESTER_DAYS = 366
MIN_YEAR = 2000
MAX_YEAR = 2100

END_BEFORE_START = "The semester must end on or after the day it starts."
TOO_LONG = f"A semester can be at most {MAX_SEMESTER_DAYS} days long. Check the years."
OUT_OF_RANGE = f"Choose dates between {MIN_YEAR} and {MAX_YEAR}."


class SemesterDates(BaseModel):
    start_date: date = Field(..., description="The first day of the semester (YYYY-MM-DD), included.")
    end_date: date = Field(..., description="The last day of the semester (YYYY-MM-DD), included.")

    @model_validator(mode="after")
    def _check(self) -> "SemesterDates":
        problem = validation_error(self.start_date, self.end_date)
        if problem:
            raise ValueError(problem)
        return self


def validation_error(start: date, end: date) -> str | None:
    """The message to show when the dates break a rule, or None when they are fine."""
    if not (MIN_YEAR <= start.year <= MAX_YEAR and MIN_YEAR <= end.year <= MAX_YEAR):
        return OUT_OF_RANGE
    if end < start:
        return END_BEFORE_START
    if (end - start).days > MAX_SEMESTER_DAYS:
        return TOO_LONG
    return None


class SemesterStore(Protocol):
    def get(self, user_id: str) -> SemesterDates | None: ...

    def save(self, user_id: str, dates: SemesterDates) -> None: ...

    def delete(self, user_id: str) -> None: ...


class MemorySemesterStore:
    def __init__(self) -> None:
        self._rows: dict[str, SemesterDates] = {}
        self._lock = threading.Lock()

    def get(self, user_id: str) -> SemesterDates | None:
        with self._lock:
            return self._rows.get(user_id)

    def save(self, user_id: str, dates: SemesterDates) -> None:
        with self._lock:
            self._rows[user_id] = dates

    def delete(self, user_id: str) -> None:
        with self._lock:
            self._rows.pop(user_id, None)


class SupabaseSemesterStore:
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

    def get(self, user_id: str) -> SemesterDates | None:
        res = self._client.table(TABLE).select("start_date,end_date").eq("user_id", user_id).limit(1).execute()
        if not res.data:
            return None
        row = res.data[0]
        return SemesterDates(start_date=row["start_date"], end_date=row["end_date"])

    def save(self, user_id: str, dates: SemesterDates) -> None:
        self._client.table(TABLE).upsert(
            {
                "user_id": user_id,
                "start_date": dates.start_date.isoformat(),
                "end_date": dates.end_date.isoformat(),
                "updated_at": datetime.now(timezone.utc).isoformat(),
            },
            on_conflict="user_id",
        ).execute()

    def delete(self, user_id: str) -> None:
        self._client.table(TABLE).delete().eq("user_id", user_id).execute()
