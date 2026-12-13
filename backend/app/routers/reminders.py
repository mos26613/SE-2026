"""The student's reminders and events (User Story 5.3.3, AB#45).

GET    /api/reminders       all of them, soonest first (the semester calendar shows them)
POST   /api/reminders       save one the student confirmed in the chat: {kind, title, starts_at, ends_at}
DELETE /api/reminders/{id}  remove one

The study assistant only *proposes* a reminder or an event (chat_tools.py); this is where it is
created, after the student pressed Confirm. Everything is checked again here (app/reminders.py).
All three need the student's login; Row Level Security limits each student to their own rows.
"""
import logging
import uuid

from fastapi import APIRouter, Depends, HTTPException, Response, status

from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings
from ..rate_limit import limit_per_student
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


@router.delete("/{item_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_reminder(
    item_id: uuid.UUID,  # an id that is not a UUID is a 422 here, not a database error (502)
    user: CurrentUser = Depends(get_current_user),
    store: ReminderStore = Depends(get_reminder_store),
):
    try:
        found = store.delete(user.id, str(item_id))
    except Exception:
        raise _database_failed("Deleting")
    if not found:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Reminder not found")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
