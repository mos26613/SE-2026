"""Adding a deadline to Google Calendar (User Story 3.4.1, AB#429).

Google is replaced by a fake client (or httpx.MockTransport for HttpCalendarClient), so the tests need
no Google project and no network. Run:  python -m pytest tests/test_google_calendar.py -v
"""
import json
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

from app import google_calendar, google_oauth, main
from app.auth import CurrentUser, get_current_user
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.google_calendar import CalendarError, Conflict, HttpCalendarClient, NotFound
from app.google_oauth import CALENDAR_SCOPE, Connection
from app.google_store import MemoryGoogleStore, SupabaseGoogleStore
from app.models import TaskOut
from app.rate_limit import RULES
from app.routers import google as google_router

KEY = Fernet.generate_key().decode()
ALICE = "11111111-1111-1111-1111-111111111111"
REFRESH = "1//0g-refresh-token-from-google"
ACCESS = "ya29.short-lived-access-token"
DUE = datetime(2026, 12, 20, 21, 59, tzinfo=timezone.utc)
NOW = datetime(2026, 12, 8, 12, 0, tzinfo=timezone.utc)


def settings(**overrides) -> Settings:
    values = dict(
        _env_file=None,
        supabase_url="",
        gemini_api_key="",
        google_client_id="client-id.apps.googleusercontent.com",
        google_client_secret="client-secret",
        google_token_encryption_key=KEY,
        google_redirect_uri="http://localhost:5173/google/callback",
    )
    values.update(overrides)
    return Settings(**values)


def task(moodle_id="971083", **extra) -> TaskOut:
    values = dict(
        moodle_id=moodle_id, title="Homework 3", course_name="Algorithms", due_date=DUE,
        ai_summary="Solve questions 1-4", moodle_url="https://moodle.jct.ac.il/mod/assign/view.php?id=971083",
    )
    values.update(extra)
    return TaskOut(**values)


def connected(store: MemoryGoogleStore, calendar_id=None, email="student@gmail.com") -> None:
    store.save(ALICE, Connection(
        email, google_oauth.encrypt_token(REFRESH, settings()), f"openid email {CALENDAR_SCOPE}", NOW, calendar_id,
    ))


class FakeCalendar:
    """Google Calendar in memory: calendars -> events."""

    def __init__(self) -> None:
        self.calendars: dict[str, dict[str, dict]] = {}
        self.calls: list[tuple] = []
        self.refresh_error: CalendarError | None = None
        self.conflict_once = False

    def access_token(self, refresh_token):
        self.calls.append(("token", refresh_token))
        if self.refresh_error:
            raise self.refresh_error
        return ACCESS

    def create_calendar(self, access_token):
        calendar_id = f"cal{len(self.calendars) + 1}@group.calendar.google.com"
        self.calendars[calendar_id] = {}
        self.calls.append(("create_calendar",))
        return calendar_id

    def put_event(self, access_token, calendar_id, event_id, body):
        self.calls.append(("put", calendar_id, event_id))
        events = self.calendars.get(calendar_id)
        if events is None or event_id not in events:
            raise NotFound()
        events[event_id] = body

    def insert_event(self, access_token, calendar_id, body):
        self.calls.append(("insert", calendar_id, body["id"]))
        events = self.calendars.get(calendar_id)
        if events is None:
            raise NotFound()
        if self.conflict_once:
            self.conflict_once = False
            events[body["id"]] = body  # Google kept it after all
            raise Conflict()
        events[body["id"]] = body


# --- the event -------------------------------------------------------------------------------


def test_the_event_id_is_stable_per_task_and_uses_only_letters_google_accepts():
    first, again, other = (google_calendar.event_id(m) for m in ("971083", "971083", "971084"))
    assert first == again and first != other
    assert 5 <= len(first) <= 1024 and set(first) <= set("0123456789abcdefghijklmnopqrstuv")


def test_the_event_has_the_same_details_as_the_ics_export():
    body = google_calendar.event_body(task())
    assert body["summary"] == "Homework 3 (Algorithms)"
    assert body["start"] == {"dateTime": "2026-12-20T21:59:00+00:00"}
    assert body["end"] == {"dateTime": "2026-12-20T22:29:00+00:00"}  # half an hour, like the ICS
    assert body["description"] == "Solve questions 1-4\nhttps://moodle.jct.ac.il/mod/assign/view.php?id=971083"
    assert body["source"] == {"title": "Moodle", "url": "https://moodle.jct.ac.il/mod/assign/view.php?id=971083"}
    assert body["reminders"] == {"useDefault": False, "overrides": [{"method": "popup", "minutes": 1440}]}
    assert body["extendedProperties"] == {"private": {"moodle_id": "971083"}}
    assert body["status"] == "confirmed" and body["id"] == google_calendar.event_id("971083")


def test_a_deadline_without_a_time_zone_is_read_as_utc():
    body = google_calendar.event_body(task(due_date=DUE.replace(tzinfo=None)))
    assert body["start"] == {"dateTime": "2026-12-20T21:59:00+00:00"}


def test_a_task_without_a_deadline_cannot_be_exported():
    with pytest.raises(CalendarError) as caught:
        google_calendar.event_body(task(due_date=None))
    assert caught.value.status_code == 422


# --- exporting ---------------------------------------------------------------------------------


def test_without_a_google_account_the_student_is_told_to_connect_or_download():
    with pytest.raises(CalendarError) as caught:
        google_calendar.export_task(task(), ALICE, MemoryGoogleStore(), FakeCalendar(), settings())
    assert caught.value.status_code == 409 and caught.value.message == google_calendar.NOT_CONNECTED_MESSAGE


def test_the_first_export_makes_the_apps_calendar_and_adds_the_event():
    store, google = MemoryGoogleStore(), FakeCalendar()
    connected(store)
    result = google_calendar.export_task(task(), ALICE, store, google, settings(), now=NOW)
    assert result == "created"
    calendar_id = store.get(ALICE).calendar_id
    assert calendar_id in google.calendars
    assert google.calendars[calendar_id][google_calendar.event_id("971083")]["summary"] == "Homework 3 (Algorithms)"
    assert ("token", REFRESH) in google.calls  # the saved refresh token, decrypted only in memory
    assert store.exported(ALICE) == {"971083": NOW}


def test_exporting_again_updates_the_same_event_and_makes_no_second_calendar():
    store, google = MemoryGoogleStore(), FakeCalendar()
    connected(store)
    google_calendar.export_task(task(), ALICE, store, google, settings())
    moved = DUE + timedelta(days=2)
    result = google_calendar.export_task(task(due_date=moved), ALICE, store, google, settings())
    assert result == "updated"
    assert len(google.calendars) == 1
    (events,) = google.calendars.values()
    assert len(events) == 1 and list(events.values())[0]["start"]["dateTime"] == moved.isoformat()
    assert [c[0] for c in google.calls].count("create_calendar") == 1


def test_if_the_student_deleted_the_calendar_it_is_made_again():
    store, google = MemoryGoogleStore(), FakeCalendar()
    connected(store, calendar_id="deleted@group.calendar.google.com")
    store.save_exported(ALICE, "old-task", "x" * 64, NOW)
    result = google_calendar.export_task(task(), ALICE, store, google, settings(), now=NOW)
    assert result == "created"
    assert store.get(ALICE).calendar_id != "deleted@group.calendar.google.com"
    assert store.exported(ALICE) == {"971083": NOW}  # the old calendar's list is gone with it


def test_an_event_google_still_keeps_is_updated_instead_of_failing():
    store, google = MemoryGoogleStore(), FakeCalendar()
    connected(store)
    google.conflict_once = True
    assert google_calendar.export_task(task(), ALICE, store, google, settings()) == "updated"


def test_an_expired_connection_asks_the_student_to_connect_again():
    store, google = MemoryGoogleStore(), FakeCalendar()
    connected(store)
    google.refresh_error = CalendarError(google_calendar.EXPIRED_MESSAGE, 409)
    with pytest.raises(CalendarError) as caught:
        google_calendar.export_task(task(), ALICE, store, google, settings())
    assert caught.value.message == google_calendar.EXPIRED_MESSAGE
    assert store.exported(ALICE) == {}


def test_a_token_that_can_no_longer_be_decrypted_counts_as_expired():
    store, google = MemoryGoogleStore(), FakeCalendar()
    connected(store)
    other = settings(google_token_encryption_key=Fernet.generate_key().decode())
    with pytest.raises(CalendarError) as caught:
        google_calendar.export_task(task(), ALICE, store, google, other)
    assert caught.value.status_code == 409 and google.calls == []


# --- the API ---------------------------------------------------------------------------------


@pytest.fixture
def api(monkeypatch):
    state = {"settings": settings(), "tasks": MemoryStore(), "google_store": MemoryGoogleStore(),
             "google": FakeCalendar()}
    state["tasks"].upsert(ALICE, [
        task().model_dump(),
        task("no-date", title="Read chapter 2", due_date=None).model_dump(),
        task("filtered", title="Course announcement", is_relevant=False).model_dump(),
    ])
    monkeypatch.setattr(main, "_memory_store", state["tasks"])
    main.app.dependency_overrides[get_settings] = lambda: state["settings"]
    main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id=ALICE, access_token="t")
    main.app.dependency_overrides[google_router.get_google_store] = lambda: state["google_store"]
    main.app.dependency_overrides[main.get_calendar_client] = lambda: state["google"]
    state["client"] = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


def test_api_adds_the_deadline_and_lists_it(api):
    connected(api["google_store"])
    r = api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    assert r.status_code == 200 and r.json() == {"moodle_id": "971083", "status": "created"}
    r = api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    assert r.json()["status"] == "updated"
    listed = api["client"].get("/api/tasks/calendar").json()
    assert [row["moodle_id"] for row in listed] == ["971083"]


def test_api_answers_for_each_kind_of_problem(api):
    client = api["client"]
    assert client.post("/api/tasks/calendar", json={"moodle_id": "971083"}).status_code == 409  # not connected
    connected(api["google_store"])
    assert client.post("/api/tasks/calendar", json={"moodle_id": "nope"}).status_code == 404
    r = client.post("/api/tasks/calendar", json={"moodle_id": "no-date"})
    assert r.status_code == 422 and r.json()["detail"] == google_calendar.NO_DEADLINE_MESSAGE
    assert client.post("/api/tasks/calendar", json={"moodle_id": ""}).status_code == 422


def test_api_can_add_a_task_the_ai_filtered_out(api):
    connected(api["google_store"])
    assert api["client"].post("/api/tasks/calendar", json={"moodle_id": "filtered"}).status_code == 200


def test_api_reports_a_database_failure_as_502(api, monkeypatch):
    connected(api["google_store"])

    def broken(*args):
        raise RuntimeError("database down")

    monkeypatch.setattr(api["google_store"], "save_exported", broken)
    r = api["client"].post("/api/tasks/calendar", json={"moodle_id": "971083"})
    assert r.status_code == 502


def test_adding_to_the_calendar_is_rate_limited_per_student():
    assert RULES[("POST", "/api/tasks/calendar")] == "calendar_export_rate_limit_per_minute"
    assert Settings(_env_file=None).calendar_export_rate_limit_per_minute == 60


def test_one_deadline_can_be_downloaded_as_an_ics_file_without_google(api):
    r = api["client"].get("/api/tasks/export?format=ics&moodle_id=971083")
    assert r.status_code == 200
    assert r.headers["content-disposition"] == 'attachment; filename="deadline.ics"'
    assert r.text.count("BEGIN:VEVENT") == 1 and "UID:971083@task-hub.se-2026" in r.text
    assert api["client"].get("/api/tasks/export?format=ics&moodle_id=filtered").status_code == 200
    assert api["client"].get("/api/tasks/export?format=ics&moodle_id=no-date").status_code == 404
    assert api["client"].get("/api/tasks/export?format=ics&moodle_id=nope").status_code == 404


def test_the_bulk_export_is_unchanged_without_a_task(api):
    r = api["client"].get("/api/tasks/export?format=ics")
    assert r.headers["content-disposition"] == 'attachment; filename="deadlines.ics"'
    assert "filtered" not in r.text  # still only upcoming, relevant tasks


# --- the connection keeps or forgets the calendar ---------------------------------------------


class FakeOAuth:
    def __init__(self, email):
        self.email = email
        self.revoked = []

    def exchange_code(self, code, verifier):
        import jwt

        id_token = jwt.encode({"email": self.email, "email_verified": True}, "x" * 32, algorithm="HS256")
        return {"access_token": "a", "scope": f"openid email {CALENDAR_SCOPE}", "id_token": id_token,
                "refresh_token": "1//new"}

    def revoke(self, token):
        self.revoked.append(token)


def reconnect(api, email):
    main.app.dependency_overrides[google_router.get_google_client] = lambda: FakeOAuth(email)
    client = api["client"]
    url = client.get("/api/google/connect").json()["authorization_url"]
    state = dict(p.split("=", 1) for p in url.split("?", 1)[1].split("&"))["state"]
    from urllib.parse import unquote

    return client.post("/api/google/callback", json={"code": "c", "state": unquote(state)})


def test_connecting_the_same_account_again_keeps_the_calendar_and_its_list(api):
    store = api["google_store"]
    connected(store, calendar_id="mine@group.calendar.google.com", email="Student@gmail.com")
    store.save_exported(ALICE, "971083", "e" * 64, NOW)
    assert reconnect(api, "student@gmail.com").status_code == 200
    assert store.get(ALICE).calendar_id == "mine@group.calendar.google.com"
    assert store.exported(ALICE) == {"971083": NOW}


def test_connecting_another_account_starts_a_new_calendar(api):
    store = api["google_store"]
    connected(store, calendar_id="old@group.calendar.google.com")
    store.save_exported(ALICE, "971083", "e" * 64, NOW)
    assert reconnect(api, "other@gmail.com").status_code == 200
    assert store.get(ALICE).calendar_id is None
    assert store.exported(ALICE) == {}


def test_disconnecting_forgets_the_list_of_added_deadlines(api):
    store = api["google_store"]
    connected(store, calendar_id="old@group.calendar.google.com")
    store.save_exported(ALICE, "971083", "e" * 64, NOW)
    main.app.dependency_overrides[google_router.get_google_client] = lambda: FakeOAuth("x@gmail.com")
    assert api["client"].post("/api/google/disconnect").status_code == 200
    assert store.get(ALICE) is None and store.exported(ALICE) == {}


# --- the real client, with Google replaced by a mock transport -----------------------------------


def http_client(handler) -> HttpCalendarClient:
    return HttpCalendarClient(settings(), http=httpx.Client(transport=httpx.MockTransport(handler)))


def test_the_access_token_is_fetched_with_the_refresh_token_and_the_apps_credentials():
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        seen["body"] = dict(x.split("=", 1) for x in request.content.decode().split("&"))
        return httpx.Response(200, json={"access_token": ACCESS, "expires_in": 3599})

    assert http_client(handler).access_token(REFRESH) == ACCESS
    assert seen["url"] == google_oauth.TOKEN_URL
    assert seen["body"]["grant_type"] == "refresh_token"
    assert seen["body"]["client_id"] == "client-id.apps.googleusercontent.com"


@pytest.mark.parametrize("reason, status", [("invalid_grant", 409), ("invalid_client", 502)])
def test_a_refused_refresh_token(reason, status):
    client = http_client(lambda request: httpx.Response(400, json={"error": reason}))
    with pytest.raises(CalendarError) as caught:
        client.access_token(REFRESH)
    assert caught.value.status_code == status


def test_the_calendar_is_made_in_israel_time_with_the_apps_name():
    seen = {}

    def handler(request):
        seen["auth"] = request.headers["authorization"]
        seen["json"] = json.loads(request.content)
        return httpx.Response(200, json={"id": "abc@group.calendar.google.com"})

    assert http_client(handler).create_calendar(ACCESS) == "abc@group.calendar.google.com"
    assert seen["auth"] == f"Bearer {ACCESS}"
    assert seen["json"]["summary"] == "Moodle deadlines" and seen["json"]["timeZone"] == "Asia/Jerusalem"


def test_events_go_to_the_apps_calendar_by_id():
    seen = []

    def handler(request):
        seen.append((request.method, request.url.path))
        return httpx.Response(200, json={})

    client = http_client(handler)
    body = google_calendar.event_body(task())
    client.put_event(ACCESS, "abc@group.calendar.google.com", body["id"], body)
    client.insert_event(ACCESS, "abc@group.calendar.google.com", body)
    assert seen == [
        ("PUT", f"/calendar/v3/calendars/abc@group.calendar.google.com/events/{body['id']}"),
        ("POST", "/calendar/v3/calendars/abc@group.calendar.google.com/events"),
    ]


@pytest.mark.parametrize("status, payload, expected", [
    (404, {"error": {"errors": [{"reason": "notFound"}]}}, NotFound),
    (410, {"error": {"errors": [{"reason": "deleted"}]}}, NotFound),
    (409, {"error": {"errors": [{"reason": "duplicate"}]}}, Conflict),
])
def test_missing_and_duplicate_events(status, payload, expected):
    client = http_client(lambda request: httpx.Response(status, json=payload))
    with pytest.raises(expected):
        client.put_event(ACCESS, "c", "e" * 64, {})


@pytest.mark.parametrize("status, reason, code", [
    (401, "authError", 409),             # the access is gone: connect again
    (429, "rateLimitExceeded", 503),     # busy: try again in a minute
    (403, "rateLimitExceeded", 503),
    (500, "backendError", 503),
    (403, "accessNotConfigured", 502),   # the Calendar API is not enabled in Google Cloud
    (400, "invalid", 502),
])
def test_google_errors_become_clear_messages(status, reason, code):
    payload = {"error": {"code": status, "errors": [{"reason": reason}], "message": "details"}}
    client = http_client(lambda request: httpx.Response(status, json=payload))
    with pytest.raises(CalendarError) as caught:
        client.put_event(ACCESS, "c", "e" * 64, {})
    assert caught.value.status_code == code


def test_a_network_failure_is_a_busy_message():
    def handler(request):
        raise httpx.ConnectTimeout("timed out")

    with pytest.raises(CalendarError) as caught:
        http_client(handler).create_calendar(ACCESS)
    assert caught.value.status_code == 503


def test_without_a_given_client_each_call_opens_and_closes_its_own(monkeypatch):
    opened = []

    class RecordingClient(httpx.Client):
        def __init__(self, **kwargs):
            super().__init__(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"id": "c"})), **kwargs)
            opened.append(self)

    monkeypatch.setattr(google_calendar.httpx, "Client", RecordingClient)
    HttpCalendarClient(settings()).create_calendar(ACCESS)
    assert len(opened) == 1 and opened[0].is_closed


def test_tokens_and_the_task_are_never_logged(caplog):
    caplog.set_level(logging.DEBUG)

    def handler(request):
        return httpx.Response(403, json={"error": {"errors": [{"reason": "accessNotConfigured"}], "message": "x"}})

    client = http_client(handler)
    with pytest.raises(CalendarError):
        client.put_event(ACCESS, "c", "e" * 64, google_calendar.event_body(task()))
    store, google = MemoryGoogleStore(), FakeCalendar()
    connected(store)
    google_calendar.export_task(task(), ALICE, store, google, settings())
    for secret in (ACCESS, REFRESH, "Homework 3", "Solve questions", "client-secret"):
        assert secret not in caplog.text
    assert "accessNotConfigured" in caplog.text  # only Google's short reason


# --- the Supabase store and the migration --------------------------------------------------------


def fake_supabase_store(calls, rows=None) -> SupabaseGoogleStore:
    class Query:
        def __init__(self, table):
            self.table = table

        def __getattr__(self, name):
            def record(*args, **kwargs):
                calls.append((self.table, name, args, kwargs))
                return self

            return record

        def execute(self):
            return type("Res", (), {"data": rows or []})()

    store = SupabaseGoogleStore.__new__(SupabaseGoogleStore)
    store._client = type("C", (), {"table": lambda self, name: Query(name)})()
    return store


def test_the_supabase_store_keeps_one_row_per_added_deadline():
    calls = []
    store = fake_supabase_store(calls)
    store.save_exported(ALICE, "971083", "e" * 64, NOW)
    table, name, args, kwargs = calls[0]
    assert table == "google_calendar_events" and name == "upsert"
    assert args[0] == {
        "user_id": ALICE, "moodle_id": "971083", "event_id": "e" * 64, "exported_at": NOW.isoformat(),
        "sync_updated_at": None,  # US 4.4.4: an export by the student is not a sync update
    }
    assert kwargs == {"on_conflict": "user_id,moodle_id"}
    calls.clear()
    store.clear_exported(ALICE)
    assert [c[1] for c in calls] == ["delete", "eq"] and calls[1][2] == ("user_id", ALICE)
    calls.clear()
    store.set_calendar_id(ALICE, "cal")
    assert calls[0][:3] == ("google_connections", "update", ({"calendar_id": "cal"},))


def test_the_supabase_store_reads_the_added_deadlines():
    store = fake_supabase_store([], [{"moodle_id": "971083", "exported_at": "2026-12-08T12:00:00+00:00"}])
    assert store.exported(ALICE) == {"971083": NOW}


def test_the_migration_turns_on_row_level_security_for_the_new_table():
    sql = (Path(__file__).resolve().parents[2] / "supabase/migrations/20261208140000_google_calendar.sql").read_text()
    assert "add column if not exists calendar_id text" in sql
    assert "alter table public.google_calendar_events enable row level security" in sql
    assert "using ((select auth.uid()) = user_id)" in sql and "with check ((select auth.uid()) = user_id)" in sql
    assert "revoke all on table public.google_calendar_events from anon" in sql
