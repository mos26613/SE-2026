"""Adding a deadline to the student's Google Calendar (User Story 3.4.1, AB#429).

The student connected a Google account in US 4.4.1 (google_oauth.py). Exporting a deadline:

1. A short-lived access token is fetched with the saved (encrypted) refresh token. If Google refuses
   it (`invalid_grant`: the student removed the app's access, or the token expired), the student is
   asked to connect again.
2. The app's own calendar, "Moodle deadlines", is created the first time and its id is saved with the
   connection. The scope `calendar.app.created` lets the app manage only calendars it created, so it
   can never read or change the student's other calendars.
3. The deadline becomes an event with an id derived from the task (`event_id()`), so exporting it again
   updates the same event instead of adding a second one: PUT on that id, and only if Google does not
   know it yet, POST to create it. If the student deleted the calendar itself, it is made again once.
4. The task is recorded in `google_calendar_events`, so the dashboard can show "In calendar" (US 4.4.2).

After every sync (US 3.3.2), refresh_exported() updates the events of exported tasks that Moodle
changed since they were exported, with the same id: see its docstring.

US 4.4.5 (AB#668): a reminder the student set can be added too (add_reminder), as an event whose alert
goes off at the reminder's time. Deleting the reminder deletes that event, and moving a task to the
trash deletes the task's event (remove_task_event). The student decides: nothing is added by itself.

The event holds the same details as the ICS export of US 3.4.2 (export.py): the title with the
course, the deadline as the start, half an hour long, the AI summary and the Moodle link, and a
reminder a day before.

Only one event is written per export, so a failure never leaves part of an event behind. Tokens,
task contents and Google's answers are never logged; only Google's short error reason is.
"""
from __future__ import annotations

import hashlib
import logging
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Callable, Protocol
from urllib.parse import quote

import httpx
from pydantic import BaseModel, Field

from . import export, google_oauth
from fastapi import Depends

from .config import Settings, get_settings
from .google_store import GoogleConnectionStore
from .models import TaskOut

log = logging.getLogger("task-api")

CALENDAR_API = "https://www.googleapis.com/calendar/v3"
CALENDAR_NAME = "Moodle deadlines"
CALENDAR_DESCRIPTION = "Deadlines from Moodle, added by Smart Student Task Hub."
CALENDAR_TIME_ZONE = "Asia/Jerusalem"
REMINDER_MINUTES = 24 * 60  # the same reminder as the ICS export: a day before
# US 4.4.5: a reminder goes off at its own time; an event (a meeting, a study session) half an hour before.
REMINDER_EVENT_LENGTH = timedelta(minutes=15)  # calendars need an end
EVENT_ALERT_MINUTES = 30

# Messages the dashboard shows as they are.
NOT_CONNECTED_MESSAGE = "Connect your Google account first, or download the deadline as a calendar file."
REMINDER_NOT_CONNECTED_MESSAGE = "To get a notification, connect a Google calendar, or download a calendar file."
EXPIRED_MESSAGE = "Your Google connection has expired. Please connect your Google account again."
BUSY_MESSAGE = "Google Calendar is busy right now. Please try again in a minute."
FAILED_MESSAGE = "Google Calendar could not add the deadline. Please try again."
NO_DEADLINE_MESSAGE = "This task has no deadline to add to a calendar."

# Google's error reasons that mean "too many requests right now": worth trying again later.
BUSY_REASONS = {"rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "backendError"}


class ExportRequest(BaseModel):
    moodle_id: str = Field(..., min_length=1, max_length=100)


class ExportResult(BaseModel):
    moodle_id: str
    status: str = Field(..., description="created: a new event; updated: the event was already there")


class CalendarUpdate(BaseModel):
    """An event the sync updated because its task changed on Moodle (US 4.4.4, the panel's notice)."""

    moodle_id: str
    title: str
    course_name: str | None = None
    due_date: datetime | None = None
    updated_at: datetime


def unseen_updates(
    updates: dict[str, datetime], seen_at: datetime | None, tasks: list[TaskOut]
) -> list[CalendarUpdate]:
    """The events updated by the sync since the student last dismissed the notice, newest first.

    An event whose task is gone from the list (it should not happen) is left out.
    """
    by_id = {t.moodle_id: t for t in tasks}
    found = [
        CalendarUpdate(
            moodle_id=moodle_id, title=by_id[moodle_id].title, course_name=by_id[moodle_id].course_name,
            due_date=by_id[moodle_id].due_date, updated_at=at,
        )
        for moodle_id, at in updates.items()
        if moodle_id in by_id and (seen_at is None or _utc(at) > _utc(seen_at))
    ]
    return sorted(found, key=lambda u: _utc(u.updated_at), reverse=True)


class ExportedTask(BaseModel):
    moodle_id: str
    exported_at: datetime


class CalendarError(Exception):
    """A failure the student should see: `message` is safe to show as it is."""

    def __init__(self, message: str, status_code: int) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


class NotFound(Exception):
    """Google does not know this calendar or event."""


class Conflict(Exception):
    """An event with this id already exists (for example one the student deleted, kept by Google)."""


class CalendarClient(Protocol):
    def access_token(self, refresh_token: str) -> str: ...

    def create_calendar(self, access_token: str) -> str: ...

    def put_event(self, access_token: str, calendar_id: str, event_id: str, body: dict) -> None: ...

    def insert_event(self, access_token: str, calendar_id: str, body: dict) -> None: ...

    def delete_event(self, access_token: str, calendar_id: str, event_id: str) -> None: ...


def get_calendar_client(settings: Settings = Depends(get_settings)) -> "CalendarClient":
    """The client the endpoints use. Here and not in main.py so the reminders router can use it too;
    main.get_calendar_client is the same function, and tests override that name."""
    return HttpCalendarClient(settings)


def event_id(moodle_id: str) -> str:
    """A stable event id for a task. Google accepts 5-1024 characters from a-v and 0-9; hex fits."""
    return hashlib.sha256(f"task-hub:{moodle_id}".encode()).hexdigest()


def event_body(task: TaskOut) -> dict:
    """The event for one deadline, with the same details as the ICS export (export.py)."""
    if task.due_date is None:
        raise CalendarError(NO_DEADLINE_MESSAGE, 422)
    start = task.due_date if task.due_date.tzinfo else task.due_date.replace(tzinfo=timezone.utc)
    title = task.title if not task.course_name else f"{task.title} ({task.course_name})"
    description = "\n".join(part for part in (task.ai_summary, task.moodle_url) if part)
    body = {
        "id": event_id(task.moodle_id),
        "summary": title,
        "description": description,
        "start": {"dateTime": start.astimezone(timezone.utc).isoformat()},
        "end": {"dateTime": (start + export.EVENT_LENGTH).astimezone(timezone.utc).isoformat()},
        "reminders": {"useDefault": False, "overrides": [{"method": "popup", "minutes": REMINDER_MINUTES}]},
        "extendedProperties": {"private": {"moodle_id": task.moodle_id}},
        "status": "confirmed",  # brings back an event the student deleted in Google Calendar
    }
    if task.moodle_url:
        body["source"] = {"title": "Moodle", "url": task.moodle_url}
    return body


def export_task(
    task: TaskOut,
    user_id: str,
    store: GoogleConnectionStore,
    client: CalendarClient,
    settings: Settings,
    now: datetime | None = None,
) -> str:
    """Add the task's deadline to the student's calendar, or update it. Returns "created" or "updated".

    Raises CalendarError with a message for the student. A database failure is raised as it is (502).
    """
    body = event_body(task)
    result = _write(body, user_id, store, client, settings)
    store.save_exported(user_id, task.moodle_id, body["id"], now or datetime.now(timezone.utc))
    log.info("Deadline %s in Google Calendar", result)
    return result


def _access(
    user_id: str, store: GoogleConnectionStore, client: CalendarClient, settings: Settings
) -> tuple[str, str | None]:
    """A short-lived access token and the app's calendar id (None: not made yet). Raises CalendarError."""
    connection = store.get(user_id)
    if connection is None:
        raise CalendarError(NOT_CONNECTED_MESSAGE, 409)
    try:
        refresh_token = google_oauth.decrypt_token(connection.refresh_token_encrypted, settings)
    except google_oauth.GoogleOAuthError:
        _needs_reconnect(store, user_id)
        raise CalendarError(EXPIRED_MESSAGE, 409) from None
    try:
        access = client.access_token(refresh_token)
    except CalendarError as e:
        if e.status_code == 409:  # Google refused the token: the status panel asks to connect again (US 4.4.4)
            _needs_reconnect(store, user_id)
        raise
    return access, connection.calendar_id


def _write(body: dict, user_id: str, store: GoogleConnectionStore, client: CalendarClient, settings: Settings) -> str:
    """Write one event to the app's calendar (made the first time). Returns "created" or "updated"."""
    access, calendar_id = _access(user_id, store, client, settings)
    if calendar_id is None:
        calendar_id = _new_calendar(client, access, store, user_id)
    try:
        return _put_or_insert(client, access, calendar_id, body)
    except NotFound:
        # The student deleted the "Moodle deadlines" calendar in Google Calendar: make it again, once.
        log.info("The app's Google calendar is gone; creating it again")
        calendar_id = _new_calendar(client, access, store, user_id)
        return _put_or_insert(client, access, calendar_id, body)


# --- reminders the student set (US 4.4.5, AB#668) ---------------------------------------------


def reminder_event_id(reminder_id: str) -> str:
    """A stable event id for a reminder, so it is never stored: the reminder's id is enough."""
    return hashlib.sha256(f"task-hub:reminder:{reminder_id}".encode()).hexdigest()


def reminder_event_body(reminder) -> dict:
    """The event for one reminder (a ReminderOut): its alert goes off at the reminder's time, or half an
    hour before an event."""
    start = reminder.starts_at if reminder.starts_at.tzinfo else reminder.starts_at.replace(tzinfo=timezone.utc)
    end = reminder.ends_at or start + REMINDER_EVENT_LENGTH
    if end.tzinfo is None:
        end = end.replace(tzinfo=timezone.utc)
    minutes = 0 if reminder.kind == "reminder" else EVENT_ALERT_MINUTES
    return {
        "id": reminder_event_id(reminder.id),
        "summary": reminder.title,
        "start": {"dateTime": start.astimezone(timezone.utc).isoformat()},
        "end": {"dateTime": end.astimezone(timezone.utc).isoformat()},
        "reminders": {"useDefault": False, "overrides": [{"method": "popup", "minutes": minutes}]},
        "extendedProperties": {"private": {"reminder_id": reminder.id}},
        "status": "confirmed",
    }


def add_reminder(
    reminder, user_id: str, store: GoogleConnectionStore, client: CalendarClient, settings: Settings
) -> str:
    """Add the reminder to the student's calendar, or update it. Returns "created" or "updated".

    Raises CalendarError with a message for the student (409 when no Google account is connected).
    """
    if store.get(user_id) is None:
        raise CalendarError(REMINDER_NOT_CONNECTED_MESSAGE, 409)
    result = _write(reminder_event_body(reminder), user_id, store, client, settings)
    log.info("Reminder %s in Google Calendar", result)
    return result


def remove_event(
    event: str, user_id: str, store: GoogleConnectionStore, client: CalendarClient, settings: Settings
) -> bool:
    """Delete one event from the app's calendar. True when it is gone (also when it was already gone);
    False when nothing could be done (no connection, no calendar). Raises CalendarError when Google
    refused or failed."""
    connection = store.get(user_id)
    if connection is None or connection.calendar_id is None or connection.reconnect_needed:
        return False
    access, calendar_id = _access(user_id, store, client, settings)
    if calendar_id is None:
        return False
    try:
        client.delete_event(access, calendar_id, event)
    except NotFound:
        pass  # already deleted in Google Calendar, or the calendar is gone
    return True


def remove_reminder_event(
    reminder, user_id: str, store: GoogleConnectionStore, client: CalendarClient, settings: Settings
) -> bool:
    """The student deleted a reminder that was in the calendar: delete its event. Never raises.

    True when the event is gone. False when it may still be there: Google failed, or the connection needs
    signing in again, or was removed (the reminder is deleted anyway, so the dashboard tells the student
    that the event may still alert, review of PR #176)."""
    try:
        return remove_event(reminder_event_id(reminder.id), user_id, store, client, settings)
    except Exception as e:
        log.warning("Deleting a reminder's calendar event failed (%s)", type(e).__name__)
        return False


def remove_task_event(
    moodle_id: str, user_id: str, store: GoogleConnectionStore, client: CalendarClient, settings: Settings
) -> None:
    """The task went to the trash: delete its deadline event, so the calendar does not alert about a task
    the student removed. Restoring the task does not add it back. Never raises: the task is in the trash
    either way, and a failure is only logged (the event stays until the student deletes it)."""
    try:
        if moodle_id not in store.exported(user_id):
            return
        if remove_event(event_id(moodle_id), user_id, store, client, settings):
            store.remove_exported(user_id, moodle_id)
            log.info("Deadline removed from Google Calendar (task in the trash)")
    except Exception as e:
        log.warning("Removing a deadline from Google Calendar failed (%s)", type(e).__name__)


def _new_calendar(client: CalendarClient, access: str, store: GoogleConnectionStore, user_id: str) -> str:
    calendar_id = client.create_calendar(access)
    store.set_calendar_id(user_id, calendar_id)
    store.clear_exported(user_id)  # nothing is in a calendar that was just made
    return calendar_id


def _put_or_insert(client: CalendarClient, access: str, calendar_id: str, body: dict) -> str:
    """Update the event with this id; create it if Google does not have it yet. NotFound: no such calendar."""
    try:
        client.put_event(access, calendar_id, body["id"], body)
        return "updated"
    except NotFound:
        pass
    try:
        client.insert_event(access, calendar_id, body)  # NotFound here means the calendar itself is gone
        return "created"
    except Conflict:
        # Google still keeps an event with this id that it would not update a moment ago: one more try.
        try:
            client.put_event(access, calendar_id, body["id"], body)
        except (NotFound, Conflict):
            raise CalendarError(FAILED_MESSAGE, 502) from None
        return "updated"


# --- keeping exported events up to date (US 3.3.2, AB#413) --------------------------------------

# At most this many events are updated after one sync, and only for this long, so the extension's sync
# never waits long for Google. The rest stay out of date and are picked up by the next sync.
MAX_UPDATES_PER_SYNC = 50
UPDATE_TIME_BUDGET_SECONDS = 15.0


@dataclass
class RefreshResult:
    updated: int = 0  # events brought up to date
    failed: int = 0  # events that are still out of date (the next sync tries again)


def stale_tasks(tasks: list[TaskOut], exported: dict[str, datetime]) -> list[TaskOut]:
    """The exported tasks that the sync saved from Moodle after their event was last written.

    `synced_at` is set by the sync whenever it saves Moodle's data for a task (main.sync_tasks), and
    `exported_at` whenever the event is written, so an event is out of date when synced_at is later.
    A task without a deadline is left out: its event keeps the last deadline it had.
    """
    stale = [
        t for t in tasks
        if t.moodle_id in exported and t.synced_at is not None and t.due_date is not None
        and _utc(t.synced_at) > _utc(exported[t.moodle_id])
    ]
    return sorted(stale, key=lambda t: _utc(t.synced_at))  # the oldest change first


def refresh_exported(
    user_id: str,
    load_tasks: Callable[[], list[TaskOut]],
    store: GoogleConnectionStore,
    client: CalendarClient,
    settings: Settings,
    clock: Callable[[], float] = time.monotonic,
) -> RefreshResult:
    """Update the Google events of the exported tasks that changed on Moodle (US 3.3.2). Never raises.

    Called after a sync has saved the tasks. The same event id is written again (PUT), so an event is
    updated, never duplicated. The sync itself has already succeeded: a failure here is only logged, and
    the event stays out of date until the next sync, which tries again (it is still stale then).
    - Nothing exported, or nothing changed: no call to Google at all.
    - No connection, or Google refused the token (the student removed the access): nothing is updated.
      A refused token is saved as `reconnect_needed` (US 4.4.4): from then on no sync calls Google, and
      the status panel asks the student to connect again; connecting again clears it.
    - The app's calendar was deleted: it is not made again here (the student may have meant it). Its
      calendar id and the exported list are forgotten (the events are gone with it), so no later sync
      calls Google for them; the next export from the dashboard makes the calendar again.
    - Google busy: stop, and leave the rest for the next sync.
    When every event is up to date, `calendar_checked_at` is saved: the panel's "last sync" (US 4.4.4).
    """
    result = RefreshResult()
    try:
        exported = store.exported(user_id)
        if not exported:
            return result
        stale = stale_tasks(load_tasks(), exported)
    except Exception as e:
        log.warning("Calendar refresh after sync: could not read the exported tasks (%s)", type(e).__name__)
        return result
    if not stale:
        _checked(store, user_id)
        return result

    try:
        connection = store.get(user_id)
        if connection is None or connection.calendar_id is None or connection.reconnect_needed:
            # Moshe's review of #98: don't ask Google again and again until the student acts.
            log.info("Calendar refresh after sync: %d stale events, but no usable connection", len(stale))
            result.failed = len(stale)
            return result
        refresh_token = google_oauth.decrypt_token(connection.refresh_token_encrypted, settings)
        access = client.access_token(refresh_token)
    except (CalendarError, google_oauth.GoogleOAuthError) as e:
        code = getattr(e, "status_code", 409)
        log.warning("Calendar refresh after sync: no access to Google (%s)", code)
        if code == 409:  # the token was refused or can't be read: only connecting again helps
            _needs_reconnect(store, user_id)
        result.failed = len(stale)
        return result
    except Exception as e:
        log.warning("Calendar refresh after sync: reading the connection failed (%s)", type(e).__name__)
        result.failed = len(stale)
        return result

    started = clock()
    for index, task in enumerate(stale):
        if index >= MAX_UPDATES_PER_SYNC or clock() - started > UPDATE_TIME_BUDGET_SECONDS:
            result.failed += len(stale) - index
            log.info("Calendar refresh after sync: %d events left for the next sync", len(stale) - index)
            break
        try:
            body = event_body(task)
            _put_or_insert(client, access, connection.calendar_id, body)
            store.save_exported(user_id, task.moodle_id, body["id"], datetime.now(timezone.utc), by_sync=True)
            result.updated += 1
        except NotFound:
            log.warning("Calendar refresh after sync: the app's calendar is gone; the next export makes it again")
            result.failed += len(stale) - index
            _forget_calendar(store, user_id)
            break
        except CalendarError as e:
            result.failed += 1
            if e.status_code == 503:  # Google is busy: the next sync tries again
                result.failed += len(stale) - index - 1
                log.warning("Calendar refresh after sync: Google busy, %d events left", len(stale) - index)
                break
            log.warning("Calendar refresh after sync: one event failed (%d)", e.status_code)
        except Exception as e:
            result.failed += 1
            log.warning("Calendar refresh after sync: one event failed (%s)", type(e).__name__)
    if result.updated or result.failed:
        log.info("Calendar refresh after sync: updated=%d failed=%d", result.updated, result.failed)
    if not result.failed:
        _checked(store, user_id)
    return result


def _checked(store: GoogleConnectionStore, user_id: str) -> None:
    """The calendar is up to date with Moodle now (US 4.4.4). A failure is only logged."""
    try:
        store.set_calendar_checked(user_id, datetime.now(timezone.utc))
    except Exception as e:
        log.warning("Saving the calendar's last sync time failed (%s)", type(e).__name__)


def _needs_reconnect(store: GoogleConnectionStore, user_id: str) -> None:
    try:
        store.mark_reconnect_needed(user_id)
    except Exception as e:
        log.warning("Saving that Google needs a new connection failed (%s)", type(e).__name__)


def _forget_calendar(store: GoogleConnectionStore, user_id: str) -> None:
    """The student deleted the app's calendar: forget it and its events, so no sync asks Google for them."""
    try:
        store.set_calendar_id(user_id, None)
        store.clear_exported(user_id)
    except Exception as e:
        log.warning("Forgetting the deleted calendar failed (%s)", type(e).__name__)


def _utc(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


# --- the real client --------------------------------------------------------------------------


class HttpCalendarClient:
    """Google's token endpoint and Calendar API over HTTPS. One short-lived httpx.Client per call."""

    def __init__(self, settings: Settings, http: httpx.Client | None = None) -> None:
        self._settings = settings
        self._http = http  # tests pass a client with a mock transport

    def _send(self, method: str, url: str, **kwargs) -> httpx.Response:
        try:
            if self._http is not None:
                return self._http.request(method, url, **kwargs)
            with httpx.Client(timeout=httpx.Timeout(10.0, connect=5.0)) as http:
                return http.request(method, url, **kwargs)
        except httpx.HTTPError as e:
            log.warning("Google Calendar request failed: %s", type(e).__name__)
            raise CalendarError(BUSY_MESSAGE, 503) from None

    def access_token(self, refresh_token: str) -> str:
        response = self._send(
            "POST",
            google_oauth.TOKEN_URL,
            data={
                "grant_type": "refresh_token",
                "refresh_token": refresh_token,
                "client_id": self._settings.google_client_id,
                "client_secret": self._settings.google_client_secret,
            },
        )
        if response.status_code == 200:
            token = response.json().get("access_token")
            if token:
                return token
        reason = _reason(response)
        log.warning("Google refused to refresh the access token: %s %s", response.status_code, reason)
        if reason in ("invalid_grant", "unauthorized_client"):
            raise CalendarError(EXPIRED_MESSAGE, 409)
        raise CalendarError(FAILED_MESSAGE, 502)

    def create_calendar(self, access_token: str) -> str:
        response = self._send(
            "POST",
            f"{CALENDAR_API}/calendars",
            headers=_auth(access_token),
            json={"summary": CALENDAR_NAME, "description": CALENDAR_DESCRIPTION, "timeZone": CALENDAR_TIME_ZONE},
        )
        _check(response)
        return response.json()["id"]

    def put_event(self, access_token: str, calendar_id: str, event_id: str, body: dict) -> None:
        response = self._send(
            "PUT", f"{CALENDAR_API}/calendars/{quote(calendar_id, safe='')}/events/{event_id}",
            headers=_auth(access_token), json=body,
        )
        _check(response)

    def insert_event(self, access_token: str, calendar_id: str, body: dict) -> None:
        response = self._send(
            "POST", f"{CALENDAR_API}/calendars/{quote(calendar_id, safe='')}/events",
            headers=_auth(access_token), json=body,
        )
        _check(response)

    def delete_event(self, access_token: str, calendar_id: str, event_id: str) -> None:
        response = self._send(
            "DELETE", f"{CALENDAR_API}/calendars/{quote(calendar_id, safe='')}/events/{event_id}",
            headers=_auth(access_token),
        )
        _check(response)


def _auth(access_token: str) -> dict:
    return {"Authorization": f"Bearer {access_token}"}


def _reason(response: httpx.Response) -> str:
    """Google's short error reason ("invalid_grant", "rateLimitExceeded"...), never the whole answer."""
    try:
        data = response.json()
    except ValueError:
        return "unknown"
    error = data.get("error")
    if isinstance(error, str):
        return error[:40]
    if isinstance(error, dict):
        errors = error.get("errors") or [{}]
        return str(errors[0].get("reason") or error.get("status") or "unknown")[:40]
    return "unknown"


def _check(response: httpx.Response) -> None:
    if response.status_code < 300:
        return
    reason = _reason(response)
    if response.status_code in (404, 410):
        raise NotFound()
    if response.status_code == 409:
        raise Conflict()
    log.warning("Google Calendar answered %s: %s", response.status_code, reason)
    if response.status_code == 401:
        raise CalendarError(EXPIRED_MESSAGE, 409)
    if response.status_code == 429 or response.status_code >= 500 or reason in BUSY_REASONS:
        raise CalendarError(BUSY_MESSAGE, 503)
    # 403 accessNotConfigured (the Calendar API is not enabled in Google Cloud), forbidden, a bad request...
    raise CalendarError(FAILED_MESSAGE, 502)
