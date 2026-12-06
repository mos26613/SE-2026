"""The dashboard's single load request (User Story 4.1.2, AB#20).

GET /api/dashboard returns the task list and the widget counts from one database query, and the bigger
answers are gzipped. The load-time budget itself is measured in the browser:
docs/performance/dashboard_load.md.
"""
import time
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import ai_filter, main
from app.config import Settings, get_settings
from app.db import MemoryStore

NOW = datetime.now(timezone.utc)


def many_tasks(count: int) -> list[dict]:
    """`count` tasks spread from a few days ago to a few weeks ahead, with real-looking text."""
    return [
        {
            "moodle_id": str(1000 + i),
            "title": f"Assignment {i}",
            "course_name": f"Course {i % 8}",
            "description": "Read the chapter and solve the exercises. " * 5,
            "due_date": (NOW + timedelta(hours=7 * i - 100)).isoformat(),
        }
        for i in range(count)
    ]


class CountingStore(MemoryStore):
    """MemoryStore that counts how often the tasks are read."""

    def __init__(self):
        super().__init__()
        self.reads = 0

    def list_tasks(self, user_id, include_filtered, **date_range):
        self.reads += 1
        return super().list_tasks(user_id, include_filtered, **date_range)


@pytest.fixture
def store(monkeypatch):
    store = CountingStore()
    monkeypatch.setattr(main, "_memory_store", store)
    return store


@pytest.fixture
def client(monkeypatch, store):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda tasks, settings: {})  # no Gemini in these tests
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def sync(client, tasks):
    assert client.post("/api/tasks/sync", json={"tasks": tasks}).status_code == 200


def test_returns_the_same_tasks_and_counts_as_the_two_old_endpoints(client):
    sync(client, many_tasks(30))
    body = client.get("/api/dashboard").json()

    assert body["tasks"] == client.get("/api/tasks").json()
    summary = client.get("/api/tasks/summary").json()
    assert {k: body["summary"][k] for k in ("overdue", "due_today", "due_this_week")} == {
        k: summary[k] for k in ("overdue", "due_today", "due_this_week")
    }
    assert body["summary"]["overdue"] > 0 and body["summary"]["due_this_week"] > 0  # the data covers each widget


def test_reads_the_database_once(client, store):
    sync(client, many_tasks(5))
    store.reads = 0
    client.get("/api/dashboard")
    assert store.reads == 1

    store.reads = 0  # what the dashboard did before: two requests, two reads of the same tasks
    client.get("/api/tasks")
    client.get("/api/tasks/summary")
    assert store.reads == 2


def test_leaves_out_tasks_gemini_marked_not_relevant(client, monkeypatch):
    from app.models import AIResult

    def classify(tasks, settings):
        return {t.moodle_id: AIResult(moodle_id=t.moodle_id, is_relevant=t.moodle_id != "1000") for t in tasks}

    monkeypatch.setattr(ai_filter, "classify_tasks", classify)
    sync(client, many_tasks(3))
    ids = [t["moodle_id"] for t in client.get("/api/dashboard").json()["tasks"]]
    assert ids == ["1001", "1002"]


def test_an_empty_account_gets_an_empty_list_and_zero_counts(client):
    body = client.get("/api/dashboard").json()
    assert body["tasks"] == []
    assert (body["summary"]["overdue"], body["summary"]["due_today"], body["summary"]["due_this_week"]) == (0, 0, 0)


def test_a_database_failure_answers_502(client, store, monkeypatch):
    def boom(*args):
        raise RuntimeError("database down")

    monkeypatch.setattr(store, "list_tasks", boom)
    r = client.get("/api/dashboard")
    assert r.status_code == 502
    assert r.json() == {"detail": "Could not read tasks from the database"}


def test_the_dashboard_answer_is_gzipped(client):
    sync(client, many_tasks(200))
    r = client.get("/api/dashboard", headers={"Accept-Encoding": "gzip"})
    assert r.headers["content-encoding"] == "gzip"
    assert len(r.json()["tasks"]) == 200  # the client unzips it as usual
    assert int(r.headers["content-length"]) < len(r.content) / 5  # the 200 tasks shrink to a fraction


def test_small_answers_and_clients_without_gzip_are_not_compressed(client):
    assert "content-encoding" not in client.get("/health", headers={"Accept-Encoding": "gzip"}).headers
    sync(client, many_tasks(200))
    assert "content-encoding" not in client.get("/api/dashboard", headers={"Accept-Encoding": "identity"}).headers


def test_the_browser_may_call_it_from_the_dashboard(client):
    origin = get_settings().cors_origin_list[0]
    r = client.options(
        "/api/dashboard",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "authorization",
        },
    )
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == origin
    # The browser keeps this answer for 2 hours, so later loads skip the extra round trip.
    assert r.headers["access-control-max-age"] == "7200"


def test_200_tasks_are_served_quickly(client):
    """The server's share of the 3-second budget. Supabase's own query time comes on top in production."""
    sync(client, many_tasks(200))
    client.get("/api/dashboard")  # warm up
    started = time.perf_counter()
    for _ in range(5):
        assert client.get("/api/dashboard", headers={"Accept-Encoding": "gzip"}).status_code == 200
    average_ms = (time.perf_counter() - started) / 5 * 1000
    assert average_ms < 250, f"{average_ms:.0f} ms per request"
