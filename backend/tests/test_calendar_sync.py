"""Keeping exported Google Calendar events in sync with Moodle changes (User Story 3.3.2, AB#413).

After every sync, the events of exported tasks that changed on Moodle are updated with the same event
id (google_calendar.refresh_exported). Google is the in-memory FakeCalendar of the 3.4.1 tests, so no
network is needed. Run:  python -m pytest tests/test_calendar_sync.py -v
"""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import ai_filter, google_calendar, main
from app.auth import CurrentUser, get_current_user
from app.config import get_settings
from app.db import MemoryStore
from app.google_calendar import CalendarError, refresh_exported, stale_tasks
from app.google_store import MemoryGoogleStore
from app.routers import google as google_router
from tests.test_google_calendar import ACCESS, ALICE, DUE, NOW, FakeCalendar, connected, settings, task

EXPORTED_AT = NOW
LATER = NOW + timedelta(minutes=5)


def exported_task(moodle_id="971083", synced_at=LATER, **extra):
    return task(moodle_id, synced_at=synced_at, **extra)


def calendar_with(google: FakeCalendar, store: MemoryGoogleStore, *moodle_ids, exported_at=EXPORTED_AT) -> str:
    """A connected student whose calendar already holds these tasks' events."""
    calendar_id = google.create_calendar(ACCESS)
    connected(store, calendar_id=calendar_id)
    for moodle_id in moodle_ids:
        event = google_calendar.event_body(task(moodle_id))
        google.calendars[calendar_id][event["id"]] = event
        store.save_exported(ALICE, moodle_id, event["id"], exported_at)
    google.calls.clear()
    return calendar_id


def refresh(tasks, store, google, clock=None):
    kwargs = {"clock": clock} if clock else {}
    return refresh_exported(ALICE, lambda: tasks, store, google, settings(), **kwargs)


# --- which events are out of date -------------------------------------------------------------


def test_an_event_is_out_of_date_when_moodle_was_saved_after_the_export():
    exported = {"changed": EXPORTED_AT, "same": EXPORTED_AT, "no-date": EXPORTED_AT, "unknown": EXPORTED_AT}
    tasks = [
        exported_task("changed"),
        exported_task("same", synced_at=EXPORTED_AT - timedelta(minutes=1)),
        exported_task("no-date", due_date=None),  # nothing to put in an event: it keeps its last deadline
        exported_task("unknown", synced_at=None),  # saved before US 3.3.2: not known to have changed
        exported_task("not-exported"),
    ]
    assert [t.moodle_id for t in stale_tasks(tasks, exported)] == ["changed"]


def test_the_oldest_change_is_updated_first():
    exported = {"a": EXPORTED_AT, "b": EXPORTED_AT}
    tasks = [exported_task("a", synced_at=LATER + timedelta(minutes=2)), exported_task("b", synced_at=LATER)]
    assert [t.moodle_id for t in stale_tasks(tasks, exported)] == ["b", "a"]


# --- refresh_exported -------------------------------------------------------------------------


def test_nothing_exported_means_no_task_query_and_no_call_to_google():
    google, store = FakeCalendar(), MemoryGoogleStore()

    def load_tasks():
        raise AssertionError("the tasks are not read when nothing was exported")

    result = refresh_exported(ALICE, load_tasks, store, google, settings())
    assert (result.updated, result.failed) == (0, 0)
    assert google.calls == []


def test_nothing_changed_means_no_call_to_google():
    google, store = FakeCalendar(), MemoryGoogleStore()
    calendar_with(google, store, "971083")
    result = refresh([exported_task(synced_at=EXPORTED_AT - timedelta(minutes=1))], store, google)
    assert (result.updated, result.failed) == (0, 0)
    assert google.calls == []  # not even a token


def test_a_changed_task_updates_the_same_event_and_its_export_time():
    google, store = FakeCalendar(), MemoryGoogleStore()
    calendar_id = calendar_with(google, store, "971083")
    moved = DUE + timedelta(days=2)

    result = refresh([exported_task(due_date=moved, title="Homework 3 (updated)")], store, google)

    assert (result.updated, result.failed) == (1, 0)
    event_id = google_calendar.event_id("971083")
    assert google.calls == [("token", "1//0g-refresh-token-from-google"), ("put", calendar_id, event_id)]
    events = google.calendars[calendar_id]
    assert list(events) == [event_id]  # updated, not duplicated
    assert events[event_id]["start"] == {"dateTime": moved.isoformat()}
    assert events[event_id]["summary"] == "Homework 3 (updated) (Algorithms)"
    assert store.exported(ALICE)["971083"] > LATER  # not out of date any more

    google.calls.clear()
    again = refresh([exported_task(due_date=moved)], store, google)
    assert (again.updated, again.failed) == (0, 0) and google.calls == []


def test_without_a_connection_nothing_is_updated_and_the_events_stay_out_of_date():
    google, store = FakeCalendar(), MemoryGoogleStore()
    calendar_with(google, store, "971083")
    store.delete(ALICE)  # the student disconnected Google
    result = refresh([exported_task()], store, google)
    assert (result.updated, result.failed) == (0, 1)
    assert google.calls == []


def test_when_google_refuses_the_token_nothing_is_updated():
    google, store = FakeCalendar(), MemoryGoogleStore()
    calendar_with(google, store, "971083", "971084")
    google.refresh_error = CalendarError(google_calendar.EXPIRED_MESSAGE, 409)
    result = refresh([exported_task(), exported_task("971084")], store, google)
    assert (result.updated, result.failed) == (0, 2)
    assert [c[0] for c in google.calls] == ["token"]


def test_when_google_is_busy_the_rest_is_left_for_the_next_sync():
    google, store = FakeCalendar(), MemoryGoogleStore()
    calendar_with(google, store, "a", "b", "c")
    tasks = [exported_task(m, synced_at=LATER + timedelta(seconds=i)) for i, m in enumerate("abc")]
    real_put, puts = google.put_event, []

    def busy_on_the_second(access, calendar_id, event_id, body):
        puts.append(event_id)
        if len(puts) == 2:
            raise CalendarError(google_calendar.BUSY_MESSAGE, 503)
        real_put(access, calendar_id, event_id, body)

    google.put_event = busy_on_the_second
    result = refresh(tasks, store, google)
    assert (result.updated, result.failed) == (1, 2)
    assert len(puts) == 2  # stopped at the busy answer, "c" was not tried

    google.put_event = real_put
    next_sync = refresh(tasks, store, google)
    assert (next_sync.updated, next_sync.failed) == (2, 0)  # "b" and "c" were still out of date


def test_one_failed_event_does_not_stop_the_others():
    google, store = FakeCalendar(), MemoryGoogleStore()
    calendar_with(google, store, "a", "b")
    real_put = google.put_event

    def fails_for_a(access, calendar_id, event_id, body):
        if event_id == google_calendar.event_id("a"):
            raise CalendarError(google_calendar.FAILED_MESSAGE, 502)
        real_put(access, calendar_id, event_id, body)

    google.put_event = fails_for_a
    result = refresh([exported_task("a"), exported_task("b", synced_at=LATER + timedelta(seconds=1))], store, google)
    assert (result.updated, result.failed) == (1, 1)
    assert store.exported(ALICE)["a"] == EXPORTED_AT  # still out of date: the next sync tries again


def test_a_deleted_calendar_is_not_made_again_by_the_sync():
    google, store = FakeCalendar(), MemoryGoogleStore()
    calendar_id = calendar_with(google, store, "971083")
    del google.calendars[calendar_id]  # the student deleted "Moodle deadlines" in Google Calendar
    result = refresh([exported_task()], store, google)
    assert (result.updated, result.failed) == (0, 1)
    assert ("create_calendar",) not in google.calls


def test_at_most_50_events_per_sync():
    google, store = FakeCalendar(), MemoryGoogleStore()
    ids = [f"t{i}" for i in range(60)]
    calendar_with(google, store, *ids)
    tasks = [exported_task(m, synced_at=LATER + timedelta(seconds=i)) for i, m in enumerate(ids)]
    result = refresh(tasks, store, google)
    assert (result.updated, result.failed) == (50, 10)


def test_the_updates_stop_after_the_time_budget():
    google, store = FakeCalendar(), MemoryGoogleStore()
    calendar_with(google, store, "a", "b", "c")
    ticks = iter([0.0, 0.0, 10.0, 16.0])  # start, before a, before b, before c (over 15 s)
    tasks = [exported_task(m, synced_at=LATER + timedelta(seconds=i)) for i, m in enumerate("abc")]
    result = refresh(tasks, store, google, clock=lambda: next(ticks))
    assert (result.updated, result.failed) == (2, 1)


def test_a_database_failure_never_reaches_the_sync():
    class BrokenStore(MemoryGoogleStore):
        def exported(self, user_id):
            raise RuntimeError("database down")

    result = refresh([exported_task()], BrokenStore(), FakeCalendar())
    assert (result.updated, result.failed) == (0, 0)


# --- the sync endpoint, end to end ---------------------------------------------------------------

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


def the_event(api):
    (events,) = api["google"].calendars.values()
    (event,) = events.values()
    return event


def test_a_deadline_moved_on_moodle_moves_the_exported_event(api):
    connected(api["google_store"])
    sync(api)
    assert api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"}).json()["status"] == "created"
    exported_at = api["client"].get("/api/tasks/calendar").json()[0]["exported_at"]

    result = sync(api, due_date="2026-12-22T23:59:00+02:00")

    assert (result["updated"], result["calendar_updated"], result["calendar_failed"]) == (1, 1, 0)
    assert the_event(api)["start"] == {"dateTime": "2026-12-22T21:59:00+00:00"}
    assert api["client"].get("/api/tasks/calendar").json()[0]["exported_at"] > exported_at


def test_a_sync_with_no_change_does_not_call_google(api):
    connected(api["google_store"])
    sync(api)
    api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    api["google"].calls.clear()

    result = sync(api)

    assert (result["unchanged"], result["calendar_updated"]) == (1, 0)
    assert api["google"].calls == []


def test_the_students_notes_do_not_touch_the_event(api):
    connected(api["google_store"])
    sync(api)
    api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    assert api["client"].patch("/api/tasks/971083", json={"notes": "Ask about question 2"}).status_code == 200
    api["google"].calls.clear()

    assert sync(api)["calendar_updated"] == 0
    assert api["google"].calls == []


def test_a_task_that_was_never_exported_is_not_sent_to_google(api):
    connected(api["google_store"])
    sync(api)
    assert sync(api, title="Homework 3 - fixed")["calendar_updated"] == 0
    assert api["google"].calls == []


def test_google_down_never_fails_the_sync_and_the_next_sync_catches_up(api):
    connected(api["google_store"])
    sync(api)
    api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    api["google"].refresh_error = CalendarError(google_calendar.BUSY_MESSAGE, 503)

    result = sync(api, title="Homework 3 - fixed")
    assert (result["updated"], result["calendar_updated"], result["calendar_failed"]) == (1, 0, 1)
    tasks = api["client"].get("/api/tasks").json()
    assert tasks[0]["title"] == "Homework 3 - fixed"  # the tasks were saved anyway

    api["google"].refresh_error = None
    again = sync(api, title="Homework 3 - fixed")  # nothing new on Moodle, but the event is still behind
    assert (again["unchanged"], again["calendar_updated"]) == (1, 1)
    assert the_event(api)["summary"] == "Homework 3 - fixed (Algorithms)"


def test_the_dashboard_gets_when_moodle_last_updated_each_task(api):
    before = datetime.now(timezone.utc)
    sync(api)
    first = api["client"].get("/api/tasks").json()[0]["synced_at"]
    assert datetime.fromisoformat(first) >= before

    sync(api)  # the same on Moodle: not written again, the time stays
    assert api["client"].get("/api/tasks").json()[0]["synced_at"] == first

    api["client"].patch("/api/tasks/971083", json={"notes": "mine"})  # the student's change: not Moodle's
    assert api["client"].get("/api/tasks").json()[0]["synced_at"] == first

    sync(api, due_date="2026-12-22T23:59:00+02:00")
    assert api["client"].get("/api/tasks").json()[0]["synced_at"] > first
