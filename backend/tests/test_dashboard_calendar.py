"""User Story 4.4.2 (AB#449): the dashboard says whether Google is connected and which tasks are
already in Google Calendar, in the same GET /api/dashboard request (US 4.1.2)."""
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app import main
from app.auth import CurrentUser, get_current_user
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.google_oauth import Connection
from app.google_store import MemoryGoogleStore
from app.routers import google as google_router

ALICE = "11111111-1111-1111-1111-111111111111"
ADDED = datetime(2026, 12, 8, 21, 0, tzinfo=timezone.utc)


@pytest.fixture
def api(monkeypatch):
    state = {"google": MemoryGoogleStore()}
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id=ALICE, access_token="t")
    main.app.dependency_overrides[google_router.get_google_store] = lambda: state["google"]
    state["client"] = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


def connect(store):
    store.save(ALICE, Connection(
        google_email="alice@gmail.com", refresh_token_encrypted="x", scopes="", connected_at=ADDED, calendar_id="cal",
    ))


def test_without_google_the_dashboard_says_not_connected(api):
    body = api["client"].get("/api/dashboard").json()
    assert body["calendar"] == {"connected": False, "in_calendar": {}}
    assert "tasks" in body and "summary" in body


def test_with_google_it_lists_the_tasks_already_in_the_calendar(api):
    connect(api["google"])
    api["google"].save_exported(ALICE, "42", "event-1", ADDED)
    calendar = api["client"].get("/api/dashboard").json()["calendar"]
    assert calendar["connected"] is True
    assert list(calendar["in_calendar"]) == ["42"]
    assert datetime.fromisoformat(calendar["in_calendar"]["42"].replace("Z", "+00:00")) == ADDED


def test_if_the_calendar_state_cannot_be_read_the_tasks_still_load(api):
    class Broken(MemoryGoogleStore):
        def get(self, user_id):
            raise RuntimeError("database down")

    api["google"] = Broken()
    r = api["client"].get("/api/dashboard")
    assert r.status_code == 200
    assert r.json()["calendar"] is None
