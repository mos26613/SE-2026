"""End-to-end tests for the API."""
import pytest
from fastapi.testclient import TestClient

from app import ai_filter, main
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.models import AIResult


def dev_settings(**overrides) -> Settings:
    values = {"supabase_url": "", "gemini_api_key": "", **overrides}
    return Settings(_env_file=None, **values)


@pytest.fixture
def client(monkeypatch):
    main.app.dependency_overrides[get_settings] = lambda: dev_settings()
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def fake_ai(verdicts: dict[str, bool]):
    def _classify(tasks, settings):
        return {
            t.moodle_id: AIResult(
                moodle_id=t.moodle_id,
                is_relevant=verdicts.get(t.moodle_id, True),
                category="homework",
                priority=4,
                summary=f"Do {t.title}",
            )
            for t in tasks
        }

    return _classify


TASKS = [
    {"moodle_id": "101", "title": "Homework 3", "course_name": "Algorithms", "due_date": "2026-12-05T23:59:00+02:00"},
    {"moodle_id": "102", "title": "Midterm exam", "course_name": "Calculus", "due_date": "2026-12-01T09:00:00+02:00"},
    {"moodle_id": "103", "title": "Welcome to the course forum", "course_name": "Calculus"},
]


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_sync_then_list_full_flow(client, monkeypatch):
    monkeypatch.setattr(ai_filter, "classify_tasks", fake_ai({"103": False}))
    r = client.post("/api/tasks/sync", json={"tasks": TASKS})
    assert r.status_code == 200
    tasks = client.get("/api/tasks").json()
    assert [t["moodle_id"] for t in tasks] == ["102", "101"]


def test_classify_tasks_uses_centralized_gateway(monkeypatch):
    from app.models import TaskIn

    captured = {}

    def fake_generate_text(*, prompt, system_instruction, settings, response_mime_type="application/json", temperature=0.1):
        captured["prompt"] = prompt
        captured["response_mime_type"] = response_mime_type
        return '[{"moodle_id": "55", "is_relevant": true, "category": "homework", "priority": 3, "summary": "Solve assignment"}]'

    monkeypatch.setattr(ai_filter.ai_gateway, "generate_text", fake_generate_text)
    out = ai_filter.classify_tasks([TaskIn(moodle_id="55", title="HW 5")], dev_settings(gemini_api_key="test-key"))
    assert set(out) == {"55"}
    assert out["55"].summary == "Solve assignment"
    assert captured["response_mime_type"] == "application/json"