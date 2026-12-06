"""GET /api/tasks?due_from=...&due_to=... (User Story 4.2.2, AB#24, Task 65).

Only the tasks whose deadline is inside the range, both ends included. Either end may be left out.
With a range, tasks without a deadline are left out. A range that ends before it starts, or an end
without a time zone, is refused with 422. Run:  python -m pytest -v tests/test_due_range.py
"""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import main
from app.config import Settings, get_settings
from app.db import MemoryStore, SupabaseStore

ISRAEL = timezone(timedelta(hours=2))  # December: Israel standard time
USER = "00000000-0000-0000-0000-000000000001"  # the dev-mode user (no SUPABASE_URL)


def task(moodle_id, due=None, relevant=True, title=None):
    return {
        "moodle_id": moodle_id,
        "title": title or f"Task {moodle_id}",
        "due_date": due,
        "is_relevant": relevant,
    }


@pytest.fixture
def store(monkeypatch):
    store = MemoryStore()
    store.upsert(USER, [
        task("before", datetime(2026, 12, 5, 23, 59, tzinfo=ISRAEL)),
        task("start", datetime(2026, 12, 6, 0, 0, tzinfo=ISRAEL)),  # exactly on due_from
        task("middle", datetime(2026, 12, 9, 12, 0, tzinfo=ISRAEL)),
        task("end", datetime(2026, 12, 12, 23, 59, 59, tzinfo=ISRAEL)),  # exactly on due_to
        task("after", datetime(2026, 12, 13, 0, 0, tzinfo=ISRAEL)),
        task("no-deadline"),
        task("filtered", datetime(2026, 12, 9, 12, 0, tzinfo=ISRAEL), relevant=False),
    ])
    monkeypatch.setattr(main, "_memory_store", store)
    return store


@pytest.fixture
def client(store):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


WEEK = {"due_from": "2026-12-06T00:00:00+02:00", "due_to": "2026-12-12T23:59:59+02:00"}


def ids(response):
    assert response.status_code == 200, response.text
    return [t["moodle_id"] for t in response.json()]


def test_without_a_range_everything_is_returned_as_before(client):
    assert ids(client.get("/api/tasks")) == ["before", "start", "middle", "end", "after", "no-deadline"]


def test_a_range_keeps_both_ends_and_drops_tasks_without_a_deadline(client):
    assert ids(client.get("/api/tasks", params=WEEK)) == ["start", "middle", "end"]


def test_only_from_or_only_to(client):
    assert ids(client.get("/api/tasks", params={"due_from": WEEK["due_from"]})) == ["start", "middle", "end", "after"]
    assert ids(client.get("/api/tasks", params={"due_to": WEEK["due_from"]})) == ["before", "start"]


def test_the_range_combines_with_include_filtered(client):
    found = ids(client.get("/api/tasks", params={**WEEK, "include_filtered": "true"}))
    assert sorted(found) == ["end", "filtered", "middle", "start"]


def test_ends_in_other_time_zones_mean_the_same_instants(client):
    utc = {"due_from": "2026-12-05T22:00:00Z", "due_to": "2026-12-12T21:59:59Z"}
    assert ids(client.get("/api/tasks", params=utc)) == ids(client.get("/api/tasks", params=WEEK))


def test_a_range_that_ends_before_it_starts_is_422(client):
    r = client.get("/api/tasks", params={"due_from": WEEK["due_to"], "due_to": WEEK["due_from"]})
    assert r.status_code == 422
    assert r.json()["detail"] == "due_from must not be after due_to"


def test_an_end_without_a_time_zone_is_422(client):
    r = client.get("/api/tasks", params={"due_from": "2026-12-06T00:00:00"})
    assert r.status_code == 422
    assert "time zone" in r.json()["detail"]


def test_a_value_that_is_not_a_date_is_422(client):
    assert client.get("/api/tasks", params={"due_to": "next week"}).status_code == 422


def test_the_same_moment_for_both_ends_is_allowed(client):
    at = "2026-12-09T12:00:00+02:00"
    assert ids(client.get("/api/tasks", params={"due_from": at, "due_to": at})) == ["middle"]


def test_a_database_failure_is_still_a_502(client, store, monkeypatch):
    def boom(*args, **kwargs):
        raise ConnectionError("database unreachable")

    monkeypatch.setattr(store, "list_tasks", boom)
    r = client.get("/api/tasks", params=WEEK)
    assert r.status_code == 502


# --- SupabaseStore: the range is filtered in the database, not in Python ---


class RecordingQuery:
    def __init__(self, log):
        self.log = log

    def __getattr__(self, name):
        def call(*args, **kwargs):
            self.log.append((name, args, kwargs))
            return self

        return call

    def execute(self):
        return type("Res", (), {"data": []})()


def recording_store(log):
    store = SupabaseStore.__new__(SupabaseStore)
    store._table = "tasks"
    store._courses = "courses"
    store._client = type("C", (), {"table": lambda self, name: RecordingQuery(log)})()
    return store


def test_supabase_sends_the_range_as_gte_and_lte_with_offsets():
    log = []
    start = datetime(2026, 12, 6, tzinfo=ISRAEL)
    end = datetime(2026, 12, 12, 23, 59, 59, tzinfo=ISRAEL)
    recording_store(log).list_tasks("u1", include_filtered=False, due_from=start, due_to=end)
    assert ("gte", ("due_date", "2026-12-06T00:00:00+02:00"), {}) in log
    assert ("lte", ("due_date", "2026-12-12T23:59:59+02:00"), {}) in log
    # Still the shape idx_tasks_user_due is built for (test_query_shape.py).
    assert ("eq", ("user_id", "u1"), {}) in log
    assert ("order", ("due_date",), {"desc": False, "nullsfirst": False}) in log


def test_supabase_without_a_range_sends_no_date_filter():
    log = []
    recording_store(log).list_tasks("u1", include_filtered=False)
    assert not [entry for entry in log if entry[0] in ("gte", "lte", "gt", "lt")]
