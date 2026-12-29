"""User Story 4.4.5 (AB#668), part 2: a reminder set from a task, and a deadline that moves.

When Moodle moves the deadline of a task that has an upcoming reminder the student set from it, the sync
adds the "deadline changed" notice (previous_due_date), so the dashboard can offer to move the reminder by
as much as the deadline moved. Without such a reminder (and without notes) nothing changes.
"""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import main
from app.change_detection import deadline_change_fields
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.auth import DEV_USER_ID
from app.reminders import MemoryReminderStore, ReminderOut
from app.routers import reminders as reminders_router

DEC_20 = "2026-12-20T23:59:00+02:00"
DEC_22 = "2026-12-22T23:59:00+02:00"
SOON = datetime.now(timezone.utc).replace(microsecond=0) + timedelta(days=2)


@pytest.fixture
def client(monkeypatch):
    state = {"reminders": MemoryReminderStore()}
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    main.app.dependency_overrides[reminders_router.get_reminder_store] = lambda: state["reminders"]
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    state["client"] = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


def sync(client, due, moodle_id="hw3"):
    body = {"tasks": [{"moodle_id": moodle_id, "title": "Homework 3", "due_date": due}]}
    r = client.post("/api/tasks/sync", json=body)
    assert r.status_code == 200, r.text


def saved(client, moodle_id="hw3"):
    return next(t for t in client.get("/api/tasks").json() if t["moodle_id"] == moodle_id)


def remind(client, moodle_id="hw3", starts_at=SOON):
    r = client.post("/api/reminders", json={
        "kind": "reminder", "title": "Start homework 3", "starts_at": starts_at.isoformat(), "moodle_id": moodle_id,
    })
    assert r.status_code == 201, r.text


def test_a_moved_deadline_of_a_task_with_a_reminder_gets_the_notice(client):
    c = client["client"]
    sync(c, DEC_20)
    remind(c)
    sync(c, DEC_22)
    t = saved(c)
    assert t["deadline_change_pending"] is True
    assert datetime.fromisoformat(t["previous_due_date"]) == datetime.fromisoformat(DEC_20)
    # "Got it" clears it, as for notes.
    r = c.patch("/api/tasks/hw3", json={"acknowledge_deadline_change": True})
    assert r.json()["deadline_change_pending"] is False


def test_a_reminder_of_another_task_or_a_free_one_changes_nothing(client):
    c = client["client"]
    sync(c, DEC_20)
    sync(c, DEC_20, moodle_id="other")
    remind(c, moodle_id="other")
    r = c.post("/api/reminders", json={"kind": "reminder", "title": "Free", "starts_at": SOON.isoformat()})
    assert r.status_code == 201
    sync(c, DEC_22)
    assert saved(c)["deadline_change_pending"] is False


def test_a_reminder_that_already_went_off_changes_nothing(client):
    c = client["client"]
    sync(c, DEC_20)
    past = datetime.now(timezone.utc) - timedelta(hours=1)
    old = ReminderOut(id="r-old", created_at=past, kind="reminder", title="Old", starts_at=past, moodle_id="hw3")
    client["reminders"]._rows[DEV_USER_ID] = [old]  # a past time can't be saved through the API
    sync(c, DEC_22)
    assert saved(c)["deadline_change_pending"] is False


def test_reminders_are_read_only_when_a_deadline_moved(client, monkeypatch):
    c = client["client"]
    calls = []
    real = client["reminders"].list
    monkeypatch.setattr(client["reminders"], "list", lambda user_id: calls.append(user_id) or real(user_id))
    sync(c, DEC_20)
    sync(c, DEC_20)
    assert calls == []
    sync(c, DEC_22)
    assert len(calls) == 1


def test_the_sync_still_works_when_reminders_cannot_be_read(client, monkeypatch):
    c = client["client"]
    sync(c, DEC_20)
    remind(c)

    def broken(*args):
        raise RuntimeError("database down")

    monkeypatch.setattr(client["reminders"], "list", broken)
    sync(c, DEC_22)
    t = saved(c)
    assert t["is_modified"] is True and t["deadline_change_pending"] is False


def test_the_rule_with_a_reminder():
    stored = {"due_date": DEC_20, "notes": None, "deadline_change_pending": False}
    assert deadline_change_fields(stored, {"due_date": DEC_22}) == {}
    assert deadline_change_fields(stored, {"due_date": DEC_22}, has_reminder=True) == {
        "deadline_change_pending": True, "previous_due_date": DEC_20,
    }


def test_the_dashboard_brings_the_upcoming_reminders_set_from_tasks(client):
    c = client["client"]
    sync(c, DEC_20)
    remind(c)
    r = c.post("/api/reminders", json={"kind": "reminder", "title": "Free", "starts_at": SOON.isoformat()})
    assert r.status_code == 201
    past = datetime.now(timezone.utc) - timedelta(hours=1)
    client["reminders"]._rows[DEV_USER_ID].append(
        ReminderOut(id="r-old", created_at=past, kind="reminder", title="Old", starts_at=past, moodle_id="hw3")
    )
    data = c.get("/api/dashboard").json()
    assert [(x["moodle_id"], x["title"]) for x in data["task_reminders"]] == [("hw3", "Start homework 3")]


def test_the_dashboard_still_loads_when_reminders_cannot_be_read(client, monkeypatch):
    c = client["client"]
    sync(c, DEC_20)

    def broken(*args):
        raise RuntimeError("database down")

    monkeypatch.setattr(client["reminders"], "list", broken)
    r = c.get("/api/dashboard")
    assert r.status_code == 200 and r.json()["task_reminders"] == []
