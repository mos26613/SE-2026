"""User Story 4.1.6 (AB#639): the trash. A task deleted from it is hidden, never removed from the table,
so the next sync does not add it again. The trash is emptied once a semester."""
from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import ai_filter, main
from app.config import Settings, get_settings
from app.data_crypto import EncryptingStore
from app.db import MemoryStore
from app.db_retry import RetryingStore, RetryPolicy
from app.routers import semester as semester_router
from app.models import AIResult
from app.semester import MemorySemesterStore, SemesterDates
from app.trash import MAX_DAYS, empty_before
from tests.test_query_shape import _store

USER = "dev-user"
NOW = datetime(2026, 12, 22, 9, 0, tzinfo=timezone.utc)


@pytest.fixture
def semesters():
    return MemorySemesterStore()


@pytest.fixture
def client(monkeypatch, semesters):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    main.app.dependency_overrides[semester_router.get_semester_store] = lambda: semesters
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def sync(client, title="Homework 3"):
    r = client.post("/api/tasks/sync", json={"tasks": [{"moodle_id": "hw3", "title": title}]})
    assert r.status_code == 200, r.text
    return r.json()


def patch(client, **body):
    return client.patch("/api/tasks/hw3", json=body)


def tasks(client):
    return client.get("/api/tasks").json()


def rows():
    """The stored rows, hidden ones too."""
    (mine,) = main._memory_store._data.values()
    return mine


def test_moving_to_the_trash_saves_when_and_restoring_clears_it(client):
    sync(client)
    moved = patch(client, status="dismissed").json()
    assert datetime.now(timezone.utc) - datetime.fromisoformat(moved["trashed_at"]) < timedelta(minutes=1)
    restored = patch(client, status="open").json()
    assert restored["status"] == "open" and restored["trashed_at"] is None


def test_a_deleted_task_is_nowhere_but_its_row_stays_and_no_sync_brings_it_back(client):
    sync(client)
    patch(client, status="dismissed")
    assert patch(client, hidden=True).status_code == 200

    again = sync(client, title="Homework 3 (updated)")
    assert again["created"] == 0
    assert tasks(client) == []
    assert client.get("/api/dashboard").json()["tasks"] == []
    assert client.get("/api/tasks/search", params={"q": "homework"}).json() == []
    assert rows()["hw3"]["hidden"] is True


def test_a_deleted_task_cannot_be_changed_but_deleting_it_twice_is_fine(client):
    sync(client)
    patch(client, status="dismissed")
    patch(client, hidden=True)
    assert patch(client, status="open").status_code == 404
    assert patch(client, notes="x").status_code == 404
    assert patch(client, hidden=True).status_code == 200  # a retry after a lost answer


def test_only_a_task_in_the_trash_can_be_deleted(client):
    # Bug AB#648: hidden on an open task deleted it for good without passing through the trash.
    sync(client)
    assert patch(client, hidden=True).status_code == 404
    assert patch(client, hidden=True, status="open").status_code == 422
    assert len(tasks(client)) == 1


def test_the_database_only_hides_a_task_in_the_trash():
    log = []
    _store(log).update_task("u1", "hw3", {"status": "dismissed", "hidden": True})
    assert ("eq", ("status", "dismissed"), {}) in log


def test_hidden_can_only_be_set(client):
    sync(client)
    assert patch(client, hidden=False).status_code == 422


@pytest.mark.parametrize(
    "semester, expected",
    [
        (None, NOW - timedelta(days=MAX_DAYS)),
        # Inside the semester: what was moved before its first day (midnight in Israel).
        ((date(2026, 10, 18), date(2027, 1, 29)), datetime(2026, 10, 17, 21, 0, tzinfo=timezone.utc)),
        # It ended: everything moved during it.
        ((date(2026, 7, 26), date(2026, 9, 11)), datetime(2026, 9, 11, 21, 0, tzinfo=timezone.utc)),
        # The next semester has not started: nothing yet.
        ((date(2027, 3, 1), date(2027, 6, 30)), NOW - timedelta(days=MAX_DAYS)),
        # Dates from years ago that were never updated.
        ((date(2024, 3, 1), date(2024, 6, 30)), NOW - timedelta(days=MAX_DAYS)),
    ],
)
def test_when_the_trash_is_emptied(semester, expected):
    dates = SemesterDates(start_date=semester[0], end_date=semester[1]) if semester else None
    assert empty_before(dates, NOW) == expected


def test_a_sync_in_the_new_semester_empties_the_trash_of_the_last_one(client, semesters):
    sync(client)
    patch(client, status="dismissed")
    sync(client)
    assert len(tasks(client)) == 1  # moved just now: still in the trash

    today = datetime.now(timezone.utc).date()
    rows()["hw3"]["trashed_at"] = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    (user_id,) = main._memory_store._data
    semesters.save(user_id, SemesterDates(start_date=today - timedelta(days=7), end_date=today + timedelta(days=90)))
    sync(client)
    assert tasks(client) == [] and rows()["hw3"]["hidden"] is True


def test_a_failure_to_empty_the_trash_does_not_fail_the_sync(client, semesters, monkeypatch):
    def broken(user_id):
        raise RuntimeError("database down")

    monkeypatch.setattr(semesters, "get", broken)
    assert sync(client)["created"] == 1


def test_the_queries_leave_out_hidden_tasks():
    not_hidden = ("eq", ("hidden", False), {})
    log = []
    _store(log).list_tasks(USER, include_filtered=True)
    assert not_hidden in log

    log.clear()
    _store(log).update_task(USER, "a", {"status": "open"})
    assert not_hidden in log
    log.clear()
    _store(log).update_task(USER, "a", {"hidden": True, "status": "dismissed"})
    assert not_hidden not in log


def test_emptying_reaches_the_database_for_this_student_only_and_changes_only_old_trash():
    log = []
    store = EncryptingStore(RetryingStore(_store(log), RetryPolicy(max_attempts=1)), None)
    store.empty_trash(USER, NOW)
    assert ("update", ({"hidden": True},), {}) in log
    assert ("eq", ("user_id", USER), {}) in log
    assert ("eq", ("status", "dismissed"), {}) in log
    assert ("lt", ("trashed_at", NOW.isoformat()), {}) in log


# --- Bug AB#655: a task the AI marked as not relevant can be seen and restored ---

@pytest.fixture
def ai_says(monkeypatch):
    """Set what the AI answers about every task it gets."""
    verdict = {"is_relevant": False}
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda batch, settings: {
        t.moodle_id: AIResult(moodle_id=t.moodle_id, **verdict) for t in batch
    })
    return verdict


def test_a_task_the_ai_hid_is_counted_and_can_be_restored_for_good(client, ai_says):
    sync(client)
    assert tasks(client) == []
    board = client.get("/api/dashboard").json()
    assert (board["tasks"], board["hidden_by_ai"]) == ([], 1)
    (hidden,) = client.get("/api/tasks", params={"include_filtered": True}).json()
    assert (hidden["is_relevant"], hidden["status"]) == (False, "open")

    assert patch(client, is_relevant=True).json()["is_relevant"] is True
    sync(client, title="Homework 3, corrected")  # the AI looks again and still says "not relevant"
    assert [t["title"] for t in tasks(client)] == ["Homework 3, corrected"]
    assert client.get("/api/dashboard").json()["hidden_by_ai"] == 0


def test_a_task_on_the_dashboard_is_not_hidden_when_it_changes_on_moodle(client, ai_says):
    ai_says["is_relevant"] = True
    sync(client)
    ai_says["is_relevant"] = False
    assert sync(client, title="Homework 3, corrected")["filtered_out"] == 0
    assert len(tasks(client)) == 1


def test_a_task_saved_without_the_ai_is_not_hidden_by_a_later_answer(client, monkeypatch):
    """Gemini was unavailable in the first sync, and says "not relevant" in the second. Nothing changed on Moodle."""
    sync(client)
    assert len(tasks(client)) == 1
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda batch, settings: {
        t.moodle_id: AIResult(moodle_id=t.moodle_id, is_relevant=False, category="exam") for t in batch
    })
    sync(client)
    assert [t["ai_category"] for t in tasks(client)] == ["exam"]  # it got the other AI fields


def test_restoring_what_the_ai_hid_keeps_a_finished_task_finished(client, ai_says):
    sync(client)
    patch(client, status="done")
    restored = patch(client, is_relevant=True).json()
    assert (restored["status"], restored["is_relevant"]) == ("done", True)


def test_restoring_from_the_trash_brings_back_a_task_the_ai_hid_too(client, ai_says):
    sync(client)
    patch(client, status="dismissed")
    patch(client, status="open")
    assert len(tasks(client)) == 1


def test_a_hidden_task_comes_back_when_the_ai_changes_its_mind(client, ai_says):
    sync(client)
    ai_says["is_relevant"] = True
    sync(client, title="Homework 3, corrected")
    assert len(tasks(client)) == 1


def test_moving_to_the_trash_does_not_touch_the_verdict(client):
    sync(client)
    patch(client, status="dismissed")
    assert "is_relevant" not in rows()["hw3"]
