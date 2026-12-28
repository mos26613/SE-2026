"""User Story AB#661: the dashboard shows what is new from Moodle until the student looks at it.

The sync marks a new task 'new' and a changed one 'changed' (a new one stays 'new'). The dashboard clears
only the tasks it showed, with POST /api/tasks/seen. An automatic sync marks them the same way, so a task
added while the dashboard was closed is still shown when it opens.
"""
import pytest
from fastapi.testclient import TestClient

from app import ai_filter, main
from app.config import Settings, get_settings
from app.data_crypto import EncryptingStore
from app.db import MemoryStore
from app.db_retry import RetryingStore, RetryPolicy
from app.models import AIResult
from tests.test_query_shape import _store

USER = "dev-user"


@pytest.fixture
def fresh(monkeypatch):
    """A student who never synced."""
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda tasks, settings: {})
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def sync(client, *tasks):
    r = client.post("/api/tasks/sync", json={"tasks": list(tasks)})
    assert r.status_code == 200, r.text
    return r.json()


def task(moodle_id, title=None, **more):
    return {"moodle_id": moodle_id, "title": title or f"Homework {moodle_id}", **more}


def seen(client, *ids):
    return client.post("/api/tasks/seen", json={"moodle_ids": list(ids)})


@pytest.fixture
def client(fresh):
    """A student after the first sync, which fills an empty dashboard: nothing is "new from Moodle" then."""
    sync(fresh, task("first"))
    return fresh


def unseen(client):
    return {
        t["moodle_id"]: t["unseen"] for t in client.get("/api/dashboard").json()["tasks"] if t["moodle_id"] != "first"
    }


def test_the_first_sync_marks_nothing_new_and_the_next_one_does(fresh):
    sync(fresh, task("a"), task("b"))
    assert unseen(fresh) == {"a": None, "b": None}
    sync(fresh, task("a", "Homework a, corrected"), task("b"), task("c"))
    assert unseen(fresh) == {"a": "changed", "b": None, "c": "new"}


def test_a_sync_of_only_new_tasks_after_an_earlier_sync_marks_them_new(client):
    sync(client, task("b"))  # a new semester: none of these are saved yet, but the student synced before
    assert unseen(client) == {"b": "new"}


def test_new_tasks_are_new_until_seen_and_then_a_change_shows_again(client):
    sync(client, task("a"), task("b"))
    assert unseen(client) == {"a": "new", "b": "new"}

    assert seen(client, "a", "b").status_code == 204
    assert unseen(client) == {"a": None, "b": None}

    sync(client, task("a", "Homework a, corrected"), task("b"))
    assert unseen(client) == {"a": "changed", "b": None}


def test_a_new_task_that_changes_before_it_was_seen_stays_new(client):
    sync(client, task("a"))
    sync(client, task("a", "Homework a, corrected"))
    assert unseen(client) == {"a": "new"}


def test_a_sync_with_nothing_new_keeps_what_was_not_seen_yet(client):
    sync(client, task("a"), task("b"))
    seen(client, "b")
    sync(client, task("a"), task("b"))  # nothing changed: nothing is written
    sync(client, task("a", moodle_url="https://moodle.jct.ac.il/mod/assign/view.php?id=1"), task("b"))  # link only
    assert unseen(client) == {"a": "new", "b": None}


def test_only_the_tasks_shown_are_cleared(client):
    sync(client, task("a"))
    sync(client, task("b"))  # added after the dashboard showed "a"
    seen(client, "a")
    assert unseen(client) == {"a": None, "b": "new"}


def test_seen_ignores_ids_that_are_not_the_students_and_can_run_twice(client):
    sync(client, task("a"))
    assert seen(client, "a", "nope").status_code == 204
    assert seen(client, "a").status_code == 204
    assert seen(client).status_code == 204
    assert unseen(client) == {"a": None}


@pytest.mark.parametrize("body", [
    {}, {"moodle_ids": "a"}, {"moodle_ids": [""]}, {"moodle_ids": ["x" * 101]},
    {"moodle_ids": ["a"] * 1001}, {"moodle_ids": ["a"], "unseen": "new"},
])
def test_seen_checks_its_input(client, body):
    assert client.post("/api/tasks/seen", json=body).status_code == 422


def test_seen_needs_the_database(client, monkeypatch):
    def broken(user_id, moodle_ids):
        raise RuntimeError("down")
    monkeypatch.setattr(main._memory_store, "mark_seen", broken)
    r = seen(client, "a")
    assert r.status_code == 502
    assert "try again" in r.json()["detail"]


def test_the_student_cannot_set_unseen_through_the_task_update(client):
    sync(client, task("a"))
    assert client.patch("/api/tasks/a", json={"unseen": None}).status_code == 422


def test_the_dashboard_lists_the_new_tasks_the_ai_hid(client, monkeypatch):
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda batch, settings: {
        t.moodle_id: AIResult(moodle_id=t.moodle_id, is_relevant=t.moodle_id != "hidden") for t in batch
    })
    sync(client, task("shown"), task("hidden"), task("trashed"))
    board = client.get("/api/dashboard").json()
    assert board["unseen_hidden"] == ["hidden"]
    assert board["hidden_by_ai"] == 1

    client.patch("/api/tasks/trashed", json={"status": "dismissed"})
    seen(client, "hidden")
    assert client.get("/api/dashboard").json()["unseen_hidden"] == []


def test_a_hidden_task_in_the_trash_is_not_listed(client, monkeypatch):
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda batch, settings: {
        t.moodle_id: AIResult(moodle_id=t.moodle_id, is_relevant=False) for t in batch
    })
    sync(client, task("a"))
    client.patch("/api/tasks/a", json={"status": "dismissed"})
    assert client.get("/api/dashboard").json()["unseen_hidden"] == []


def test_the_stores_clear_only_this_students_given_tasks():
    log = []
    store = EncryptingStore(RetryingStore(_store(log), RetryPolicy(max_attempts=1)), None)
    store.mark_seen(USER, ["a", "b"])
    assert ("update", ({"unseen": None},), {}) in log
    assert ("eq", ("user_id", USER), {}) in log
    assert ("in_", ("moodle_id", ["a", "b"]), {}) in log


def test_the_sync_compares_with_what_is_stored_so_a_new_task_stays_new():
    from app.db import COMPARE_COLUMNS, COLUMNS
    assert "unseen" in COMPARE_COLUMNS.split(",")
    assert "unseen" in COLUMNS
