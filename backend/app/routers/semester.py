"""The student's semester dates (User Story 4.3.4, AB#30).

GET    /api/semester  the saved dates, or null when none are saved
PUT    /api/semester  {start_date, end_date}: save them (422 with a clear message when invalid)
DELETE /api/semester  forget them: the calendar shows every month again

All three need the student's login. The rules are in app/semester.py.
"""
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response, status

from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings
from ..semester import MemorySemesterStore, SemesterDates, SemesterStore, SupabaseSemesterStore

log = logging.getLogger("task-api")

router = APIRouter(prefix="/api/semester", tags=["semester"])

DATABASE_FAILED_MESSAGE = "Could not reach the database. Please try again."

_memory_store = MemorySemesterStore()  # dev mode only


def get_semester_store(
    user: CurrentUser = Depends(get_current_user), settings: Settings = Depends(get_settings)
) -> SemesterStore:
    if settings.dev_mode:
        return _memory_store
    return SupabaseSemesterStore(settings, user.access_token)


def _database_failed(action: str) -> HTTPException:
    log.exception("%s the semester dates failed", action)
    return HTTPException(status.HTTP_502_BAD_GATEWAY, DATABASE_FAILED_MESSAGE)


@router.get("", response_model=Optional[SemesterDates])
def get_semester(user: CurrentUser = Depends(get_current_user), store: SemesterStore = Depends(get_semester_store)):
    try:
        return store.get(user.id)
    except Exception:
        raise _database_failed("Reading")


@router.put("", response_model=SemesterDates)
def save_semester(
    dates: SemesterDates,
    user: CurrentUser = Depends(get_current_user),
    store: SemesterStore = Depends(get_semester_store),
):
    try:
        store.save(user.id, dates)
    except Exception:
        raise _database_failed("Saving")
    return dates


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
def clear_semester(user: CurrentUser = Depends(get_current_user), store: SemesterStore = Depends(get_semester_store)):
    try:
        store.delete(user.id)
    except Exception:
        raise _database_failed("Deleting")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
