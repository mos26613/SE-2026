"""The Google Calendar status panel (User Story 4.4.4, AB#459).

- The panel's data: GET /api/google/status (connected, reconnect needed, calendar, last sync) and
  GET /api/tasks/calendar/updates (+ POST .../seen), the events the sync updated because Moodle changed.
- Moshe's review of #98: a refused token or a deleted calendar stops every later sync from calling Google,
  until the student connects again or exports again.

Google is the in-memory FakeCalendar of the 3.4.1 tests. Run:  python -m pytest tests/test_calendar_status.py -v
"""
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import ai_filter, google_calendar, main
from app.auth import CurrentUser, get_current_user
from app.config import get_settings
from app.db import MemoryStore
from app.google_calendar import CalendarError, refresh_exported, unseen_updates
from app.google_store import MemoryGoogleStore
from app.routers import google as google_router
from tests.test_google_calendar import ACCESS, ALICE, NOW, FakeCalendar, connected, reconnect, settings, task

LATER = NOW + timedelta(minutes=5)


def stale(moodle_id="971083", **extra):
    return task(moodle_id, synced_at=LATER, **extra)


def with_calendar(google, store, *moodle_ids):
    calendar_id = google.create_calendar(ACCESS)
    connected(store, calendar_id=calendar_id)
    for moodle_id in moodle_ids:
        event = google_calendar.event_body(task(moodle_id))
        google.calendars[calendar_id][event["id"]] = event
        store.save_exported(ALICE, moodle_id, event["id"], NOW)
    google.calls.clear()
    return calendar_id


def refresh(tasks, store, google):
    return refresh_exported(ALICE, lambda: tasks, store, google, settings())


# --- a refused token: ask once, then stop calling Google ------------------------------------------


def test_a_refused_token_in_the_sync_asks_to_connect_again_and_stops_calling_google():
    google, store = FakeCalendar(), MemoryGoogleStore()
    with_calendar(google, store, "971083")
    google.refresh_error = CalendarError(google_calendar.EXPIRED_MESSAGE, 409)

    assert refresh([stale()], store, google).failed == 1
    assert store.get(ALICE).reconnect_needed is True
    assert [c[0] for c in google.calls] == ["token"]

    google.calls.clear()
    again = refresh([stale()], store, google)
    assert (again.updated, again.failed) == (0, 1)
    assert google.calls == []  # no call to Google until the student connects again


def test_google_busy_is_not_a_reason_to_connect_again():
    google, store = FakeCalendar(), MemoryGoogleStore()
    with_calendar(google, store, "971083")
    google.refresh_error = CalendarError(google_calendar.BUSY_MESSAGE, 503)
    refresh([stale()], store, google)
    assert store.get(ALICE).reconnect_needed is False


def test_a_refused_token_on_export_asks_to_connect_again_too():
    google, store = FakeCalendar(), MemoryGoogleStore()
    connected(store)
    google.refresh_error = CalendarError(google_calendar.EXPIRED_MESSAGE, 409)
    with pytest.raises(CalendarError):
        google_calendar.export_task(task(), ALICE, store, google, settings())
    assert store.get(ALICE).reconnect_needed is True


# --- a deleted calendar: forget it, then stop calling Google ------------------------------------------


def test_a_deleted_calendar_is_forgotten_so_no_later_sync_calls_google():
    google, store = FakeCalendar(), MemoryGoogleStore()
    calendar_id = with_calendar(google, store, "971083")
    del google.calendars[calendar_id]

    assert refresh([stale()], store, google).failed == 1
    assert store.get(ALICE).calendar_id is None
    assert store.exported(ALICE) == {}  # its events are gone with it

    google.calls.clear()
    assert refresh([stale()], store, google).failed == 0
    assert google.calls == []

    # The next export makes the calendar again (US 3.4.1).
    assert google_calendar.export_task(task(), ALICE, store, google, settings()) == "created"
    assert store.get(ALICE).calendar_id is not None


# --- the last sync time ---------------------------------------------------------------------------


def test_the_last_sync_time_is_saved_when_the_calendar_is_up_to_date():
    google, store = FakeCalendar(), MemoryGoogleStore()
    with_calendar(google, store, "971083")
    assert store.get(ALICE).calendar_checked_at is None

    refresh([task("971083", synced_at=NOW - timedelta(minutes=1))], store, google)  # nothing changed
    first = store.get(ALICE).calendar_checked_at
    assert first is not None and google.calls == []

    refresh([stale()], store, google)  # one change, updated
    assert store.get(ALICE).calendar_checked_at > first


def test_the_last_sync_time_stays_when_an_event_could_not_be_updated():
    google, store = FakeCalendar(), MemoryGoogleStore()
    with_calendar(google, store, "971083")
    google.refresh_error = CalendarError(google_calendar.BUSY_MESSAGE, 503)
    refresh([stale()], store, google)
    assert store.get(ALICE).calendar_checked_at is None


# --- which events the sync updated --------------------------------------------------------------------


def test_events_updated_by_the_sync_are_listed_until_exported_again():
    google, store = FakeCalendar(), MemoryGoogleStore()
    with_calendar(google, store, "971083", "971084")
    refresh([stale()], store, google)
    assert list(store.sync_updates(ALICE)) == ["971083"]

    google_calendar.export_task(task("971083"), ALICE, store, google, settings())  # the student exports it
    assert store.sync_updates(ALICE) == {}


def test_unseen_updates_are_newest_first_with_the_tasks_details():
    tasks = [task("a", title="Homework 3"), task("b", title="Lab 2"), task("c", title="Quiz")]
    updates = {"a": NOW, "b": LATER, "c": NOW - timedelta(hours=1), "gone": LATER}
    found = unseen_updates(updates, NOW - timedelta(minutes=30), tasks)
    assert [(u.moodle_id, u.title) for u in found] == [("b", "Lab 2"), ("a", "Homework 3")]
    assert found[0].course_name == "Algorithms" and found[0].updated_at == LATER
    assert [u.moodle_id for u in unseen_updates(updates, None, tasks)] == ["b", "a", "c"]


# --- the endpoints ------------------------------------------------------------------------------------

MOODLE_TASK = {
    "moodle_id": "971083",
    "title": "Homework 3",
    "course_name": "Algorithms",
    "due_date": "2026-12-20T23:59:00+02:00",
    "moodle_url": "https://moodle.jct.ac.il/mod/assign/view.php?id=971083",
}


@pytest.fixture
def api(monkeypatch):
    state = {"tasks": MemoryStore(), "google_store": MemoryGoogleStore(), "google": FakeCalendar()}
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda tasks, s: {})
    main.app.dependency_overrides[get_settings] = lambda: settings(rate_limit_enabled=False)
    main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id=ALICE, access_token="t")
    main.app.dependency_overrides[main.get_store] = lambda: state["tasks"]
    main.app.dependency_overrides[google_router.get_google_store] = lambda: state["google_store"]
    main.app.dependency_overrides[main.get_calendar_client] = lambda: state["google"]
    state["client"] = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


def sync(api, **changes):
    r = api["client"].post("/api/tasks/sync", json={"tasks": [{**MOODLE_TASK, **changes}]})
    assert r.status_code == 200
    return r.json()


def test_the_status_says_connected_calendar_and_last_sync(api):
    client = api["client"]
    connected(api["google_store"])
    status = client.get("/api/google/status").json()
    assert (status["connected"], status["has_calendar"], status["reconnect_needed"]) == (True, False, False)
    assert status["calendar_checked_at"] is None

    sync(api)
    client.post("/api/tasks/calendar", json={"moodle_id": "971083"})
    sync(api, due_date="2026-12-22T23:59:00+02:00")
    status = client.get("/api/google/status").json()
    assert status["has_calendar"] is True
    assert datetime.fromisoformat(status["calendar_checked_at"]) <= datetime.now(timezone.utc)


def test_the_panel_lists_the_updated_events_until_the_student_dismisses_them(api):
    client = api["client"]
    connected(api["google_store"])
    sync(api)
    client.post("/api/tasks/calendar", json={"moodle_id": "971083"})
    assert client.get("/api/tasks/calendar/updates").json() == []

    sync(api, due_date="2026-12-22T23:59:00+02:00")
    r = client.get("/api/tasks/calendar/updates")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    (update,) = r.json()
    assert (update["moodle_id"], update["title"], update["course_name"]) == ("971083", "Homework 3", "Algorithms")
    assert datetime.fromisoformat(update["due_date"]) == datetime(2026, 12, 22, 21, 59, tzinfo=timezone.utc)

    assert client.post("/api/tasks/calendar/updates/seen").status_code == 204
    assert client.get("/api/tasks/calendar/updates").json() == []

    sync(api, due_date="2026-12-24T23:59:00+02:00")  # another change after "Got it": shown again
    assert len(client.get("/api/tasks/calendar/updates").json()) == 1


def test_no_updates_without_a_connection(api):
    assert api["client"].get("/api/tasks/calendar/updates").json() == []


def test_connecting_the_same_account_again_clears_reconnect_and_keeps_the_rest(api):
    store = api["google_store"]
    connected(store, calendar_id="mine@group.calendar.google.com")
    store.mark_reconnect_needed(ALICE)
    store.set_calendar_checked(ALICE, NOW)
    store.set_notices_seen(ALICE, LATER)
    assert api["client"].get("/api/google/status").json()["reconnect_needed"] is True

    assert reconnect(api, "student@gmail.com").status_code == 200
    after = store.get(ALICE)
    assert after.reconnect_needed is False
    assert (after.calendar_id, after.calendar_checked_at, after.notices_seen_at) == (
        "mine@group.calendar.google.com", NOW, LATER,
    )


def test_a_database_failure_is_a_502(api):
    class Broken(MemoryGoogleStore):
        def get(self, user_id):
            raise RuntimeError("database down")

        def set_notices_seen(self, user_id, seen_at):
            raise RuntimeError("database down")

    api["google_store"] = Broken()
    assert api["client"].get("/api/tasks/calendar/updates").status_code == 502
    assert api["client"].post("/api/tasks/calendar/updates/seen").status_code == 502


def test_the_migration_adds_the_status_columns():
    sql = (
        Path(__file__).resolve().parents[2] / "supabase/migrations/20261208230000_google_calendar_status.sql"
    ).read_text()
    assert "add column if not exists reconnect_needed boolean not null default false" in sql
    assert "add column if not exists calendar_checked_at timestamptz" in sql
    assert "add column if not exists notices_seen_at timestamptz" in sql
    assert "add column if not exists sync_updated_at timestamptz" in sql
