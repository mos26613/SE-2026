"""Bug AB#637: "Last update from Moodle" moves on every sync, also when nothing changed on Moodle."""
import json
from datetime import datetime, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from app import ai_filter, main
from app.config import Settings, get_settings
from app.db import MemoryStore, SupabaseStore

TASK = {"moodle_id": "971083", "title": "Homework 3", "due_date": "2026-12-20T23:59:00+02:00"}


@pytest.fixture
def store(monkeypatch):
    store = MemoryStore()
    monkeypatch.setattr(main, "_memory_store", store)
    return store


@pytest.fixture
def client(monkeypatch, store):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda tasks, settings: {})
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def sync(client, tasks):
    r = client.post("/api/tasks/sync", json={"tasks": tasks})
    assert r.status_code == 200
    return r.json()


def last_synced(client):
    value = client.get("/api/dashboard").json()["last_synced_at"]
    return value and datetime.fromisoformat(value)


def test_a_sync_with_no_changes_moves_the_time_but_not_the_tasks_own(client):
    assert last_synced(client) is None
    sync(client, [TASK])
    first = last_synced(client)
    task_time = client.get("/api/tasks").json()[0]["synced_at"]

    assert sync(client, [TASK])["unchanged"] == 1
    assert last_synced(client) > first
    assert client.get("/api/tasks").json()[0]["synced_at"] == task_time  # Google Calendar relies on it


def test_an_empty_sync_does_not_move_the_time(client):
    sync(client, [])
    assert last_synced(client) is None


def test_the_sync_and_the_dashboard_work_when_the_time_cannot_be_saved_or_read(client, store, monkeypatch):
    def boom(*args):
        raise RuntimeError("column users.last_synced_at does not exist")

    monkeypatch.setattr(store, "set_last_synced_at", boom)
    monkeypatch.setattr(store, "last_synced_at", boom)
    assert sync(client, [TASK])["created"] == 1
    body = client.get("/api/dashboard").json()
    assert len(body["tasks"]) == 1 and body["last_synced_at"] is None


def test_supabase_reads_and_writes_only_the_students_own_row():
    requests = []

    def answer(request):
        requests.append(request)
        return httpx.Response(200, json=[{"last_synced_at": "2026-12-22T07:14:34.3+00:00"}])

    settings = Settings(_env_file=None, supabase_url="https://x.supabase.co", supabase_key="anon")
    store = SupabaseStore(settings, "token", http_client=httpx.Client(transport=httpx.MockTransport(answer)))
    when = datetime(2026, 12, 22, 7, 14, 34, 300000, tzinfo=timezone.utc)

    store.set_last_synced_at("student-1", when)
    assert store.last_synced_at("student-1") == when
    assert [r.method for r in requests] == ["PATCH", "GET"]
    assert all(r.url.path.endswith("/users") and r.url.params["id"] == "eq.student-1" for r in requests)
    assert json.loads(requests[0].content) == {"last_synced_at": when.isoformat()}
