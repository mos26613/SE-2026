"""Tests for US 3.3.3: Conflict resolution between local edits and Moodle sync."""
from fastapi.testclient import TestClient

from app.main import _memory_store, app

client = TestClient(app)


def _sync(tasks):
    return client.post("/api/tasks/sync", json={"tasks": tasks})


def _list():
    return client.get("/api/tasks").json()


def setup_function():
    _memory_store._data.clear()


def test_local_edit_is_preserved_and_flagged_as_conflict_on_moodle_change():
    res = _sync([{
        "moodle_id": "m-1",
        "title": "Homework 1",
        "due_date": "2026-12-10T23:59:00+02:00",
    }])
    assert res.status_code == 200

    # Student edits the title locally.
    patch_res = client.patch("/api/tasks/m-1", json={"title": "My Custom HW1"})
    assert patch_res.status_code == 200
    assert patch_res.json()["edited_fields"] == ["title"]

    # Moodle later syncs a different title AND a new due_date.
    sync_res = _sync([{
        "moodle_id": "m-1",
        "title": "Homework 1 (Updated)",
        "due_date": "2026-12-12T23:59:00+02:00",
    }])
    assert sync_res.status_code == 200
    body = sync_res.json()
    assert body["conflicts"] == 1
    assert body["updated"] == 1

    task = _list()[0]
    assert task["title"] == "My Custom HW1"  # local edit preserved
    assert task["due_date"].startswith("2026-12-12")  # non-edited field updated
    assert task["is_modified"] is True
    assert task["has_conflict"] is True
    assert task["conflict_data"] == {"title": "Homework 1 (Updated)"}


def test_resolve_conflict_keep_local():
    _sync([{"moodle_id": "m-2", "title": "Lab 1"}])
    client.patch("/api/tasks/m-2", json={"title": "My Lab 1"})
    _sync([{"moodle_id": "m-2", "title": "Lab 1 Revised"}])

    res = client.post("/api/tasks/m-2/resolve-conflict", json={"resolution": "keep_local"})
    assert res.status_code == 200
    task = res.json()
    assert task["title"] == "My Lab 1"
    assert task["has_conflict"] is False
    assert task["conflict_data"] is None
    assert task["edited_fields"] == ["title"]


def test_resolve_conflict_use_moodle():
    _sync([{"moodle_id": "m-3", "title": "Lab 2"}])
    client.patch("/api/tasks/m-3", json={"title": "My Lab 2"})
    _sync([{"moodle_id": "m-3", "title": "Lab 2 Revised"}])

    res = client.post("/api/tasks/m-3/resolve-conflict", json={"resolution": "use_moodle"})
    assert res.status_code == 200
    task = res.json()
    assert task["title"] == "Lab 2 Revised"
    assert task["has_conflict"] is False
    assert task["conflict_data"] is None
    assert task["edited_fields"] == []


def test_status_only_edit_never_conflicts_with_moodle():
    _sync([{"moodle_id": "m-4", "title": "Quiz 1"}])
    patch_res = client.patch("/api/tasks/m-4", json={"status": "done"})
    assert patch_res.status_code == 200
    assert patch_res.json()["edited_fields"] == []

    sync_res = _sync([{"moodle_id": "m-4", "title": "Quiz 1"}])
    assert sync_res.json()["conflicts"] == 0
    assert _list()[0]["status"] == "done"


def test_update_and_resolve_missing_task_return_404():
    assert client.patch("/api/tasks/nope", json={"title": "X"}).status_code == 404
    assert client.post("/api/tasks/nope/resolve-conflict", json={"resolution": "keep_local"}).status_code == 404
