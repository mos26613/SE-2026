"""The shape of the data going in and out of the API.

FastAPI uses these classes to check every request automatically:
anything that doesn't match (missing title, bad date, ...) is rejected with a 422 error
before our code even runs.
"""
from datetime import datetime, timezone
from typing import Literal, Optional
from zoneinfo import ZoneInfo

from pydantic import (
    BaseModel, ConfigDict, Field, HttpUrl, PrivateAttr, ValidationError, field_validator, model_validator
)

# Moodle shows deadlines in local time. A date sent without a time zone is treated as Israel time.
LOCAL_TIMEZONE = ZoneInfo("Asia/Jerusalem")

# A due date outside these years is a misread date. The extension's page reader has the same range, and a
# date at the edge of the calendar (year 9999) can't even be moved to another time zone (Bug AB#648).
DUE_YEARS = range(2000, 2101)
# The largest number that fits the moodle_course_id column (int).
MAX_COURSE_ID = 2**31 - 1


class TaskIn(BaseModel):
    """One assignment as the Chrome extension scrapes it from Moodle."""

    moodle_id: str = Field(..., min_length=1, max_length=100, description="Moodle's own ID for the assignment")
    title: str = Field(..., min_length=1, max_length=500)
    course_name: Optional[str] = Field(None, max_length=300)
    moodle_course_id: Optional[int] = Field(
        None, ge=0, le=MAX_COURSE_ID, description="Moodle's own ID for the course (links the task to the courses table)"
    )
    description: Optional[str] = Field(None, max_length=10_000)
    due_date: Optional[datetime] = Field(None, description="ISO 8601, e.g. 2026-12-01T23:59:00+02:00")
    no_due_date: bool = Field(
        False,
        description="True when the extension is sure Moodle has no due date for this assignment: the calendar "
        "does not list it and its own page shows none (Bug AB#638). Only then is a saved deadline removed.",
    )
    moodle_url: Optional[HttpUrl] = None

    @field_validator("title", "course_name", "description")
    @classmethod
    def _drop_nul(cls, value: Optional[str]) -> Optional[str]:
        # Postgres can't store this invisible character: one of them failed the whole sync (Bug AB#648).
        return value.replace("\x00", "") if value else value

    @field_validator("moodle_id", "title")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip() or "\x00" in value:
            raise ValueError("Must not be blank or hold a NUL character")
        return value

    @field_validator("due_date")
    @classmethod
    def _assume_local_time(cls, value: Optional[datetime]) -> Optional[datetime]:
        # Without this, "2026-12-06T10:00:00" and "2026-12-06T10:00:00+02:00" can't be
        # compared or sorted, and the database would store the first one 2 hours off (as UTC).
        if value is not None and value.year not in DUE_YEARS:
            raise ValueError(f"The year must be between {DUE_YEARS[0]} and {DUE_YEARS[-1]}")
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=LOCAL_TIMEZONE)
        return value


class SyncRequest(BaseModel):
    """The tasks of one sync. An invalid task is left out and the others are saved (Bug AB#648). Only when
    every task is invalid, or the request itself is, the whole request is refused with 422."""

    tasks: list[TaskIn] = Field(..., description="All assignments the extension found in this scan")

    # What was wrong with the tasks that were left out: one list of (field, reason) per task. No values.
    _skipped: list[list[tuple[str, str]]] = PrivateAttr(default_factory=list)

    @property
    def skipped(self) -> list[list[tuple[str, str]]]:
        return self._skipped

    @model_validator(mode="wrap")
    @classmethod
    def _leave_out_invalid_tasks(cls, data, handler):
        try:
            return handler(data)
        except ValidationError as error:
            problems: dict[int, list[tuple[str, str]]] = {}
            for e in error.errors(include_input=False, include_url=False):
                loc = e["loc"]
                if len(loc) < 2 or loc[0] != "tasks" or not isinstance(loc[1], int):
                    raise  # the request itself is wrong, not one of its tasks
                problems.setdefault(loc[1], []).append((str(loc[2]) if len(loc) > 2 else "task", e["type"]))
            if len(problems) == len(data["tasks"]):
                raise
            body = handler({**data, "tasks": [t for i, t in enumerate(data["tasks"]) if i not in problems]})
            body._skipped = list(problems.values())
            return body


class AIResult(BaseModel):
    """What Gemini adds to each task."""

    moodle_id: str
    is_relevant: bool = Field(
        ..., description="False if this is not a real task for the student (e.g. an announcement)"
    )
    category: Literal["homework", "exam", "project", "quiz", "reading", "other"] = "other"
    priority: int = Field(3, ge=1, le=5, description="1 = low, 5 = urgent/important")
    summary: str = Field("", max_length=300)


class TaskOut(BaseModel):
    """A task as stored and returned to the dashboard."""

    moodle_id: str
    title: str
    course_name: Optional[str] = None
    moodle_course_id: Optional[int] = None
    description: Optional[str] = None
    due_date: Optional[datetime] = None
    moodle_url: Optional[str] = None
    is_relevant: bool = True
    ai_category: Optional[str] = None
    ai_priority: Optional[int] = None
    ai_summary: Optional[str] = None
    status: str = "open"
    trashed_at: Optional[datetime] = Field(
        None, description="When the student moved the task to the trash (status 'dismissed', US 4.1.6)"
    )
    is_modified: bool = Field(False, description="The details changed on Moodle after we first saved the task")
    unseen: Optional[Literal["new", "changed"]] = Field(
        None, description="New or changed on Moodle since the student last looked (AB#661); null when not"
    )
    notes: Optional[str] = Field(None, description="The student's own notes. The sync never changes them (US 3.3.3)")
    # The stored ciphertext of the notes (US 3.4.3, data_crypto.py). Never sent to the dashboard.
    notes_encrypted: Optional[str] = Field(None, exclude=True)
    previous_due_date: Optional[datetime] = Field(
        None, description="While deadline_change_pending: the deadline before Moodle moved it"
    )
    deadline_change_pending: bool = Field(
        False, description="Moodle moved the deadline of a task with notes, and the student has not acknowledged it yet"
    )
    synced_at: Optional[datetime] = Field(
        None, description="When the sync last saved Moodle's details of this task (US 3.3.2). Not changed by notes"
    )


class CourseOut(BaseModel):
    """One of the student's courses, for the course filter (US 4.3.2)."""

    key: str = Field(
        ..., description='How the dashboard identifies the course: "id:<moodle_course_id>", "name:<name>" or "none"'
    )
    name: str
    moodle_course_id: Optional[int] = None
    task_count: int = Field(..., ge=0, description="How many of the student's tasks belong to this course")


class SeenTasks(BaseModel):
    """POST /api/tasks/seen (AB#661): the new and changed tasks the dashboard showed the student."""

    model_config = ConfigDict(extra="forbid")

    moodle_ids: list[str] = Field(..., max_length=1000)

    @field_validator("moodle_ids")
    @classmethod
    def _ids(cls, ids: list[str]) -> list[str]:
        if any(not i or len(i) > 100 for i in ids):
            raise ValueError("Each moodle_id has 1 to 100 characters")
        return ids


# The longest note a student can save (the database checks the same limit).
MAX_NOTES_CHARS = 2000


class TaskUpdate(BaseModel):
    """PATCH /api/tasks/{moodle_id} (US 3.3.3): what the student may change on a task.

    Their own notes, "I saw that the deadline changed", and the task's status (Bug AB#597): "done"
    (Mark as done), "dismissed" (Move to trash: not relevant to me) or "open" (Reopen / Restore). The title,
    the description and the deadline come from Moodle: any other field is rejected. The sync never
    writes the status, so a task marked done or in the trash stays that way when Moodle changes it.
    `is_relevant` brings back a task the AI marked as not relevant and keeps its status (Bug AB#655);
    "open" brings it back too, so a task restored from the trash is always on the dashboard.
    `hidden` (US 4.1.6) deletes the task from the trash: the row stays, and is never shown again.
    """

    model_config = ConfigDict(extra="forbid")

    notes: Optional[str] = Field(None, max_length=MAX_NOTES_CHARS, description="null or empty clears the notes")
    acknowledge_deadline_change: Optional[Literal[True]] = Field(
        None, description="true hides the 'deadline changed' notice"
    )
    status: Optional[Literal["open", "done", "dismissed"]] = Field(
        None,
        description="'done' marks the task as done, 'dismissed' moves it to the trash, 'open' reopens or restores it",
    )
    hidden: Optional[Literal[True]] = Field(
        None, description="true deletes the task from the trash for good; it cannot be undone"
    )

    is_relevant: Optional[Literal[True]] = Field(
        None, description="true brings back a task the AI marked as not relevant"
    )

    @model_validator(mode="after")
    def _something_to_change(self) -> "TaskUpdate":
        others = (self.acknowledge_deadline_change, self.status, self.hidden, self.is_relevant)
        if "notes" not in self.model_fields_set and all(value is None for value in others):
            raise ValueError("Send notes, acknowledge_deadline_change, status, hidden or is_relevant")
        if self.hidden and self.status not in (None, "dismissed"):
            raise ValueError("A deleted task stays in the trash: hidden can't be sent with another status")
        return self

    def changes(self) -> dict:
        """The columns to write."""
        changes: dict = {}
        if "notes" in self.model_fields_set:
            changes["notes"] = (self.notes or "").strip() or None
        if self.acknowledge_deadline_change:
            changes.update(deadline_change_pending=False, previous_due_date=None)
        if self.status is not None:
            changes["status"] = self.status
            trashed = self.status == "dismissed"
            changes["trashed_at"] = datetime.now(timezone.utc).isoformat() if trashed else None
        if self.is_relevant or self.status == "open":
            changes["is_relevant"] = True  # restored: the student decides, not the AI (Bug AB#655)
        if self.hidden:
            # Only a task in the trash can be hidden (the database checks it too).
            changes.update(status="dismissed", hidden=True)
        return changes


class SyncResponse(BaseModel):
    message: str = Field("Sync completed", description="Human-readable result, e.g. 'Synced 3 tasks' (US 3.1.1)")
    received: int
    created: int
    updated: int = Field(
        ..., description="Saved tasks whose title, description or due date changed on Moodle (flagged as modified)"
    )
    skipped: int = Field(0, description="Invalid tasks (for example without a title) that were left out, not saved")
    unchanged: int = Field(0, description="Saved tasks that came back identical; not rewritten")
    filtered_out: int = Field(..., description="Tasks Gemini marked as not relevant (still saved, hidden by default)")
    ai_applied: bool = Field(
        ...,
        description="False if Gemini was skipped or failed; tasks were saved anyway. "
        "True when every task already had an AI result (nothing to send)",
    )
    calendar_updated: int = Field(
        0, description="Google Calendar events updated because their task changed on Moodle (US 3.3.2)"
    )
    calendar_failed: int = Field(
        0, description="Events still out of date after this sync (Google busy or not connected); the next sync retries"
    )
