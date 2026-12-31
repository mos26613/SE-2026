"""User Story 4.4.5 (AB#668): reminders the student sets go to their calendar.

- "Add to calendar" puts a reminder in the app's Google calendar, with an alert at its time.
- Deleting the reminder deletes its event; the task is not touched.
- A task moved to the trash leaves the calendar; restoring it does not add it back.
- The ICS file holds the upcoming reminders too, for a student whose calendar is not Google.

Google is a fake (tests/test_google_calendar.py). Run:  python -m pytest tests/test_reminder_calendar.py -v
"""
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from app import export, google_calendar, main
from app.auth import CurrentUser, get_current_user
from app.config import get_settings
from app.db import MemoryStore
from app.google_calendar import CalendarError, HttpCalendarClient, NotFound
from app.google_store import MemoryGoogleStore, SupabaseGoogleStore
from app.reminders import MemoryReminderStore, ReminderIn, ReminderOut
from app.routers import google as google_router
from app.routers import reminders as reminders_router
from tests.test_google_calendar import ACCESS, ALICE, NOW, FakeCalendar, connected, settings, task

SOON = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(days=2)


class FakeCalendarWithDelete(FakeCalendar):
    def __init__(self) -> None:
        super().__init__()
        self.delete_error: Exception | None = None

    def delete_event(self, access_token, calendar_id, event_id):
        self.calls.append(("delete", calendar_id, event_id))
        if self.delete_error:
            raise self.delete_error
        events = self.calendars.get(calendar_id)
        if events is None or event_id not in events:
            raise NotFound()
        del events[event_id]


def reminder(kind="reminder", title="Start homework 3", starts_at=SOON, ends_at=None, **extra) -> ReminderOut:
    return ReminderOut(
        id=extra.pop("id", str(uuid.uuid4())), created_at=NOW, kind=kind, title=title,
        starts_at=starts_at, ends_at=ends_at, **extra,
    )


# --- the event ---------------------------------------------------------------------------------


def test_a_reminder_alerts_at_its_time_and_an_event_half_an_hour_before():
    r = reminder(starts_at=datetime(2026, 12, 31, 16, 0, tzinfo=timezone.utc))
    body = google_calendar.reminder_event_body(r)
    assert body["id"] == google_calendar.reminder_event_id(r.id)
    assert body["summary"] == "Start homework 3"
    assert body["start"] == {"dateTime": "2026-12-31T16:00:00+00:00"}
    assert body["end"] == {"dateTime": "2026-12-31T16:15:00+00:00"}
    assert body["reminders"] == {"useDefault": False, "overrides": [{"method": "popup", "minutes": 0}]}
    assert body["extendedProperties"] == {"private": {"reminder_id": r.id}}

    e = reminder("event", "Study group", datetime(2026, 12, 31, 16, 0, tzinfo=timezone.utc),
                 datetime(2026, 12, 31, 18, 0, tzinfo=timezone.utc))
    body = google_calendar.reminder_event_body(e)
    assert body["end"] == {"dateTime": "2026-12-31T18:00:00+00:00"}
    assert body["reminders"]["overrides"] == [{"method": "popup", "minutes": 30}]


def test_a_reminder_event_id_is_stable_differs_from_a_task_event_and_google_accepts_it():
    first, again = google_calendar.reminder_event_id("abc"), google_calendar.reminder_event_id("abc")
    assert first == again != google_calendar.event_id("abc")
    assert set(first) <= set("0123456789abcdefghijklmnopqrstuv")


def test_adding_a_reminder_needs_a_google_account():
    google = FakeCalendarWithDelete()
    with pytest.raises(CalendarError) as caught:
        google_calendar.add_reminder(reminder(), ALICE, MemoryGoogleStore(), google, settings())
    assert caught.value.status_code == 409
    assert caught.value.message == google_calendar.REMINDER_NOT_CONNECTED_MESSAGE
    assert google.calls == []


def test_adding_a_reminder_twice_updates_the_same_event_in_the_apps_calendar():
    store, google = MemoryGoogleStore(), FakeCalendarWithDelete()
    connected(store)
    r = reminder()
    assert google_calendar.add_reminder(r, ALICE, store, google, settings()) == "created"
    assert google_calendar.add_reminder(r, ALICE, store, google, settings()) == "updated"
    calendar_id = store.get(ALICE).calendar_id
    assert list(google.calendars[calendar_id]) == [google_calendar.reminder_event_id(r.id)]
    assert store.exported(ALICE) == {}  # a reminder is not a deadline: the sync does not touch it


# --- removing events ---------------------------------------------------------------------------


def test_removing_a_reminder_event_deletes_it_and_an_already_deleted_one_is_fine():
    store, google = MemoryGoogleStore(), FakeCalendarWithDelete()
    connected(store)
    r = reminder()
    google_calendar.add_reminder(r, ALICE, store, google, settings())
    assert google_calendar.remove_reminder_event(r, ALICE, store, google, settings()) is True
    assert google.calendars[store.get(ALICE).calendar_id] == {}
    assert google_calendar.remove_reminder_event(r, ALICE, store, google, settings()) is True  # gone already


def test_removing_says_when_the_event_may_still_be_there():
    # Review of PR #176: the reminder is deleted anyway, and the dashboard tells the student.
    store, google = MemoryGoogleStore(), FakeCalendarWithDelete()
    connected(store)
    r = reminder()
    google_calendar.add_reminder(r, ALICE, store, google, settings())
    store.mark_reconnect_needed(ALICE)
    assert google_calendar.remove_reminder_event(r, ALICE, store, google, settings()) is False
    assert list(google.calendars[store.get(ALICE).calendar_id]) == [google_calendar.reminder_event_id(r.id)]


def test_removing_never_raises_when_google_fails(caplog):
    store, google = MemoryGoogleStore(), FakeCalendarWithDelete()
    connected(store, calendar_id="cal1")
    google.delete_error = CalendarError(google_calendar.BUSY_MESSAGE, 503)
    assert google_calendar.remove_reminder_event(reminder(), ALICE, store, google, settings()) is False
    assert "failed" in caplog.text


def test_nothing_is_asked_of_google_without_a_connection_or_a_calendar():
    google = FakeCalendarWithDelete()
    store = MemoryGoogleStore()
    google_calendar.remove_reminder_event(reminder(), ALICE, store, google, settings())
    connected(store)  # connected, but nothing was ever added: no calendar
    google_calendar.remove_task_event("971083", ALICE, store, google, settings())
    google_calendar.remove_reminder_event(reminder(), ALICE, store, google, settings())
    assert google.calls == []


def test_a_task_in_the_trash_leaves_the_calendar_and_its_record():
    store, google = MemoryGoogleStore(), FakeCalendarWithDelete()
    connected(store)
    google_calendar.export_task(task(), ALICE, store, google, settings(), now=NOW)
    calendar_id = store.get(ALICE).calendar_id
    google_calendar.remove_task_event("971083", ALICE, store, google, settings())
    assert google.calendars[calendar_id] == {}
    assert store.exported(ALICE) == {}


def test_a_task_that_was_never_exported_asks_nothing_of_google():
    store, google = MemoryGoogleStore(), FakeCalendarWithDelete()
    connected(store, calendar_id="cal1")
    google_calendar.remove_task_event("971083", ALICE, store, google, settings())
    assert google.calls == []


def test_when_google_fails_the_record_stays_so_the_event_is_not_forgotten():
    store, google = MemoryGoogleStore(), FakeCalendarWithDelete()
    connected(store)
    google_calendar.export_task(task(), ALICE, store, google, settings(), now=NOW)
    google.delete_error = CalendarError(google_calendar.BUSY_MESSAGE, 503)
    google_calendar.remove_task_event("971083", ALICE, store, google, settings())
    assert "971083" in store.exported(ALICE)


def test_http_client_deletes_the_event():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, request.headers["authorization"]))
        return httpx.Response(204)

    client = HttpCalendarClient(settings(), httpx.Client(transport=httpx.MockTransport(handler)))
    client.delete_event(ACCESS, "cal1@group.calendar.google.com", "abc")
    assert seen == [("DELETE", "/calendar/v3/calendars/cal1@group.calendar.google.com/events/abc",
                     f"Bearer {ACCESS}")]


def test_http_client_reports_a_deleted_event_as_not_found():
    client = HttpCalendarClient(settings(), httpx.Client(transport=httpx.MockTransport(
        lambda request: httpx.Response(410, json={"error": {"errors": [{"reason": "deleted"}]}}))))
    with pytest.raises(NotFound):
        client.delete_event(ACCESS, "cal1", "abc")


def test_supabase_store_removes_one_exported_task():
    calls = []

    class Query:
        def __getattr__(self, name):
            def step(*args):
                calls.append((name, *args))
                return self
            return step

    class Client:
        def table(self, name):
            calls.append(("table", name))
            return Query()

    store = SupabaseGoogleStore.__new__(SupabaseGoogleStore)
    store._client = Client()
    store.remove_exported(ALICE, "971083")
    assert calls == [("table", "google_calendar_events"), ("delete",), ("eq", "user_id", ALICE),
                     ("eq", "moodle_id", "971083"), ("execute",)]


# --- the API -----------------------------------------------------------------------------------


@pytest.fixture
def api(monkeypatch):
    state = {"settings": settings(), "tasks": MemoryStore(), "google_store": MemoryGoogleStore(),
             "google": FakeCalendarWithDelete(), "reminders": MemoryReminderStore()}
    state["tasks"].upsert(ALICE, [task(due_date=SOON + timedelta(days=5)).model_dump()])
    monkeypatch.setattr(main, "_memory_store", state["tasks"])
    main.app.dependency_overrides[get_settings] = lambda: state["settings"]
    main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id=ALICE, access_token="t")
    main.app.dependency_overrides[google_router.get_google_store] = lambda: state["google_store"]
    main.app.dependency_overrides[main.get_calendar_client] = lambda: state["google"]
    main.app.dependency_overrides[reminders_router.get_reminder_store] = lambda: state["reminders"]
    state["client"] = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


def create(client, **extra) -> dict:
    body = {"kind": "reminder", "title": "Start homework 3", "starts_at": SOON.isoformat(), **extra}
    r = client.post("/api/reminders", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_the_main_and_reminders_routers_use_the_same_calendar_client():
    assert main.get_calendar_client is google_calendar.get_calendar_client


def test_api_a_reminder_can_belong_to_a_task(api):
    saved = create(api["client"], moodle_id="971083")
    assert saved["moodle_id"] == "971083" and saved["calendar_added_at"] is None
    assert api["client"].get("/api/reminders").json()[0]["moodle_id"] == "971083"
    r = api["client"].post("/api/reminders", json={"kind": "reminder", "title": "x",
                                                   "starts_at": SOON.isoformat(), "moodle_id": ""})
    assert r.status_code == 422


def test_api_adds_a_reminder_to_the_calendar(api):
    connected(api["google_store"])
    saved = create(api["client"])
    r = api["client"].post(f"/api/reminders/{saved['id']}/calendar")
    assert r.status_code == 200 and r.json()["calendar_added_at"] is not None
    assert api["client"].get("/api/reminders").json()[0]["calendar_added_at"] is not None
    events = api["google"].calendars[api["google_store"].get(ALICE).calendar_id]
    assert list(events) == [google_calendar.reminder_event_id(saved["id"])]


def test_api_without_google_says_to_connect_and_marks_nothing(api):
    saved = create(api["client"])
    r = api["client"].post(f"/api/reminders/{saved['id']}/calendar")
    assert r.status_code == 409 and r.json()["detail"] == google_calendar.REMINDER_NOT_CONNECTED_MESSAGE
    assert api["client"].get("/api/reminders").json()[0]["calendar_added_at"] is None


def test_api_answers_404_and_422_for_unknown_and_bad_ids(api):
    connected(api["google_store"])
    assert api["client"].post(f"/api/reminders/{uuid.uuid4()}/calendar").status_code == 404
    assert api["client"].post("/api/reminders/not-a-uuid/calendar").status_code == 422


def test_api_google_busy_is_503(api):
    connected(api["google_store"])
    api["google"].refresh_error = CalendarError(google_calendar.BUSY_MESSAGE, 503)
    saved = create(api["client"])
    assert api["client"].post(f"/api/reminders/{saved['id']}/calendar").status_code == 503


def test_api_says_so_when_the_calendar_state_cannot_be_saved(api, monkeypatch):
    connected(api["google_store"])
    saved = create(api["client"])

    def broken(*args):
        raise RuntimeError("database down")

    monkeypatch.setattr(api["reminders"], "set_calendar_added", broken)
    assert api["client"].post(f"/api/reminders/{saved['id']}/calendar").status_code == 502


def test_api_deleting_a_reminder_deletes_its_event_but_not_the_task(api):
    connected(api["google_store"])
    api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    saved = create(api["client"], moodle_id="971083")
    api["client"].post(f"/api/reminders/{saved['id']}/calendar")
    assert api["client"].delete(f"/api/reminders/{saved['id']}").status_code == 204
    events = api["google"].calendars[api["google_store"].get(ALICE).calendar_id]
    assert list(events) == [google_calendar.event_id("971083")]  # the deadline stays
    assert api["client"].get("/api/reminders").json() == []


def test_api_deleting_a_reminder_still_works_when_google_fails(api):
    connected(api["google_store"])
    saved = create(api["client"])
    api["client"].post(f"/api/reminders/{saved['id']}/calendar")
    api["google"].delete_error = CalendarError(google_calendar.BUSY_MESSAGE, 503)
    r = api["client"].delete(f"/api/reminders/{saved['id']}")
    assert r.status_code == 200 and r.json() == {"calendar_event_left": True}  # the dashboard says so
    assert api["client"].get("/api/reminders").json() == []


def test_api_deleting_a_reminder_when_google_needs_signing_in_again_says_the_event_is_left(api):
    connected(api["google_store"])
    saved = create(api["client"])
    api["client"].post(f"/api/reminders/{saved['id']}/calendar")
    api["google_store"].mark_reconnect_needed(ALICE)
    r = api["client"].delete(f"/api/reminders/{saved['id']}")
    assert r.status_code == 200 and r.json() == {"calendar_event_left": True}
    assert api["client"].get("/api/reminders").json() == []


def test_api_a_reminder_never_added_asks_nothing_of_google(api):
    connected(api["google_store"], calendar_id="cal1")
    saved = create(api["client"])
    assert api["client"].delete(f"/api/reminders/{saved['id']}").status_code == 204
    assert api["google"].calls == []
    assert api["client"].delete(f"/api/reminders/{saved['id']}").status_code == 404


def test_api_trash_removes_the_deadline_event_and_restoring_does_not_add_it(api):
    connected(api["google_store"])
    api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    calendar_id = api["google_store"].get(ALICE).calendar_id
    assert api["client"].patch("/api/tasks/971083", json={"status": "dismissed"}).status_code == 200
    assert api["google"].calendars[calendar_id] == {}
    assert api["client"].patch("/api/tasks/971083", json={"status": "open"}).status_code == 200
    assert api["google"].calendars[calendar_id] == {}


def test_api_deleting_from_the_trash_tries_again_if_google_failed_before(api):
    connected(api["google_store"])
    api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    api["google"].delete_error = CalendarError(google_calendar.BUSY_MESSAGE, 503)
    assert api["client"].patch("/api/tasks/971083", json={"status": "dismissed"}).status_code == 200
    api["google"].delete_error = None
    assert api["client"].patch("/api/tasks/971083", json={"hidden": True}).status_code == 200
    assert api["google"].calendars[api["google_store"].get(ALICE).calendar_id] == {}


def test_api_marking_done_keeps_the_deadline_event(api):
    connected(api["google_store"])
    api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    assert api["client"].patch("/api/tasks/971083", json={"status": "done"}).status_code == 200
    assert api["google"].calendars[api["google_store"].get(ALICE).calendar_id] != {}


def test_api_trash_works_when_google_fails(api):
    connected(api["google_store"])
    api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    api["google"].delete_error = RuntimeError("network down")
    r = api["client"].patch("/api/tasks/971083", json={"status": "dismissed"})
    assert r.status_code == 200 and r.json()["status"] == "dismissed"


# --- the calendar file -------------------------------------------------------------------------


def test_ics_has_upcoming_reminders_with_alerts_and_not_past_ones():
    r = reminder(starts_at=datetime(2026, 12, 31, 16, 0, tzinfo=timezone.utc), id="r1")
    e = reminder("event", "Study group", datetime(2026, 12, 30, 16, 0, tzinfo=timezone.utc),
                 datetime(2026, 12, 30, 18, 0, tzinfo=timezone.utc), id="e1")
    past = reminder(starts_at=datetime(2026, 12, 1, tzinfo=timezone.utc), id="old")
    upcoming = list(export.upcoming_reminders([r, past, e], now=NOW))
    assert [x.id for x in upcoming] == ["e1", "r1"]
    text = "".join(export.ics_lines([task()], now=NOW, reminders=upcoming))
    assert "UID:reminder-r1@task-hub.se-2026" in text and "UID:reminder-e1@task-hub.se-2026" in text
    assert "UID:reminder-old" not in text
    assert "DTSTART:20261231T160000Z\r\nDTEND:20261231T161500Z" in text
    assert "TRIGGER:PT0M" in text and "TRIGGER:-PT30M" in text and "TRIGGER:-PT24H" in text
    assert text.count("BEGIN:VEVENT") == 3 and text.endswith("END:VCALENDAR\r\n")


def test_api_export_includes_reminders_only_in_the_whole_ics_file(api):
    create(api["client"], title="Start homework 3")
    whole = api["client"].get("/api/tasks/export?format=ics").text
    assert "SUMMARY:Start homework 3" in whole
    one = api["client"].get("/api/tasks/export?format=ics&moodle_id=971083").text
    assert "Start homework 3" not in one
    csv = api["client"].get("/api/tasks/export?format=csv").text
    assert "Start homework 3" not in csv


def test_api_export_still_works_when_reminders_cannot_be_read(api, monkeypatch):
    def broken(*args):
        raise RuntimeError("database down")

    monkeypatch.setattr(api["reminders"], "list", broken)
    r = api["client"].get("/api/tasks/export?format=ics")
    assert r.status_code == 200 and "Homework 3" in r.text


def test_reminder_in_accepts_a_task_link():
    assert ReminderIn(kind="reminder", title="x", starts_at=SOON, moodle_id="971083").moodle_id == "971083"
