"""The student's reminders and events (User Story 5.3.3, AB#45).

GET    /api/reminders                all of them, soonest first (the semester calendar shows them)
POST   /api/reminders                save one the student confirmed: {kind, title, starts_at, ends_at, moodle_id?}
POST   /api/reminders/{id}/calendar  add it to the student's Google Calendar (US 4.4.5, AB#668)
DELETE /api/reminders/{id}           remove one, and its calendar event if it was added

The study assistant only *proposes* a reminder or an event (chat_tools.py); this is where it is
created, after the student pressed Confirm. Everything is checked again here (app/reminders.py).
All three need the student's login; Row Level Security limits each student to their own rows.
"""
import logging
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import JSONResponse

from .. import google_calendar
from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings
from ..google_store import GoogleConnectionStore
from ..rate_limit import limit_per_student
from .google import DATABASE_FAILED_MESSAGE as GOOGLE_DATABASE_FAILED_MESSAGE
from .google import get_google_store
from ..reminders import MAX_ITEMS, MemoryReminderStore, ReminderIn, ReminderOut, ReminderStore, SupabaseReminderStore

log = logging.getLogger("task-api")

router = APIRouter(prefix="/api/reminders", tags=["reminders"])

DATABASE_FAILED_MESSAGE = "Could not reach the database. Please try again."
TOO_MANY_MESSAGE = f"You can keep up to {MAX_ITEMS} reminders and events. Delete some old ones first."

_memory_store = MemoryReminderStore()  # dev mode only


def get_reminder_store(
    user: CurrentUser = Depends(get_current_user), settings: Settings = Depends(get_settings)
) -> ReminderStore:
    if settings.dev_mode:
        return _memory_store
    return SupabaseReminderStore(settings, user.access_token)


def _database_failed(action: str) -> HTTPException:
    log.exception("%s a reminder failed", action)
    return HTTPException(status.HTTP_502_BAD_GATEWAY, DATABASE_FAILED_MESSAGE)


@router.get("", response_model=list[ReminderOut])
def list_reminders(user: CurrentUser = Depends(get_current_user), store: ReminderStore = Depends(get_reminder_store)):
    try:
        return store.list(user.id)
    except Exception:
        raise _database_failed("Reading")


@router.post(
    "", response_model=ReminderOut, status_code=status.HTTP_201_CREATED, dependencies=[Depends(limit_per_student)]
)
def create_reminder(
    item: ReminderIn,
    user: CurrentUser = Depends(get_current_user),
    store: ReminderStore = Depends(get_reminder_store),
):
    try:
        if len(store.list(user.id)) >= MAX_ITEMS:
            raise HTTPException(status.HTTP_409_CONFLICT, TOO_MANY_MESSAGE)
        return store.add(user.id, item)
    except HTTPException:
        raise
    except Exception:
        raise _database_failed("Saving")


@router.post("/{item_id}/calendar", response_model=ReminderOut, dependencies=[Depends(limit_per_student)])
def add_reminder_to_calendar(
    item_id: uuid.UUID,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    store: ReminderStore = Depends(get_reminder_store),
    google_store: GoogleConnectionStore = Depends(get_google_store),
    client: google_calendar.CalendarClient = Depends(google_calendar.get_calendar_client),
):
    """Add the reminder to the student's Google Calendar, with an alert at its time (US 4.4.5).

    The student pressed "Add to calendar"; nothing is added by itself. Adding it again updates the same
    event. 409 when no Google account is connected or its access expired (the dashboard offers to connect,
    or the calendar file), 503 when Google is busy, 502 for other failures.
    """
    try:
        reminder = store.get(user.id, str(item_id))
    except Exception:
        raise _database_failed("Reading")
    if reminder is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Reminder not found")
    try:
        google_calendar.add_reminder(reminder, user.id, google_store, client, settings)
    except google_calendar.CalendarError as e:
        raise HTTPException(e.status_code, e.message)
    except Exception:
        log.exception("Adding a reminder to the calendar failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, GOOGLE_DATABASE_FAILED_MESSAGE)
    added_at = datetime.now(timezone.utc)
    try:
        store.set_calendar_added(user.id, reminder.id, added_at)
    except Exception:
        # The event is in the calendar; only the record is missing, so deleting the reminder would leave
        # the event behind. Say so rather than pretend it worked.
        raise _database_failed("Saving the calendar state of")
    return reminder.model_copy(update={"calendar_added_at": added_at})


@router.delete(
    "/{item_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={200: {"description": 'Deleted, but not its Google Calendar event: {"calendar_event_left": true}'}},
)
def delete_reminder(
    item_id: uuid.UUID,  # an id that is not a UUID is a 422 here, not a database error (502)
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    store: ReminderStore = Depends(get_reminder_store),
    google_store: GoogleConnectionStore = Depends(get_google_store),
    client: google_calendar.CalendarClient = Depends(google_calendar.get_calendar_client),
):
    """Delete the reminder, and its event if it is in the calendar (US 4.4.5): otherwise the phone would
    still alert about a reminder the student deleted. The task it is about is not touched."""
    try:
        reminder = store.get(user.id, str(item_id))
        found = reminder is not None and store.delete(user.id, str(item_id))
    except Exception:
        raise _database_failed("Deleting")
    if not found:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Reminder not found")
    if reminder.calendar_added_at is not None and not google_calendar.remove_reminder_event(
        reminder, user.id, google_store, client, settings
    ):
        # Deleted here, but its event may still alert: the dashboard says so (review of PR #176).
        return JSONResponse({"calendar_event_left": True})
    return Response(status_code=status.HTTP_204_NO_CONTENT)
