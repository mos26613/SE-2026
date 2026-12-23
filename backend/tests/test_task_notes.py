"""US 3.3.3 (AB#418): the student's notes on a task, and the deadline-change notice.

Moodle owns the title, the description and the deadline: the sync always saves them, so the
official deadline wins. The student's notes are never touched by a sync. When Moodle moves the
deadline of a task with notes, the dashboard shows "the deadline changed from X to Y" until the
student acknowledges it.

Most tests run two or three syncs in a row, because the bugs this story is about only appear on
the sync after an edit (review of PR #47).
"""
import pytest
from fastapi.testclient import TestClient

from app import main
from app.change_detection import deadline_change_fields
from app.config import Settings, get_settings
from app.db import MemoryStore, SupabaseStore
from app.db_retry import RetryingStore, RetryPolicy
from app.models import MAX_NOTES_CHARS

DEC_12 = "2026-12-12T23:59:00+02:00"
DEC_15 = "2026-12-15T23:59:00+02:00"
DEC_20 = "2026-12-20T23:59:00+02:00"


@pytest.fixture
def client(monkeypatch):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    monkeypatch.setattr(main, "_memory_store", MemoryStore())  # fresh data for every test
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def task(due=DEC_12, title="Homework 3", description="Solve 1-5"):
    return {"moodle_id": "hw3", "title": title, "description": description, "due_date": due}


def sync(client, *tasks):
    r = client.post("/api/tasks/sync", json={"tasks": list(tasks)})
    assert r.status_code == 200, r.text
    return r.json()


def saved(client, moodle_id="hw3"):
    return next(t for t in client.get("/api/tasks").json() if t["moodle_id"] == moodle_id)


def patch(client, body, moodle_id="hw3"):
    return client.patch(f"/api/tasks/{moodle_id}", json=body)


def same_moment(a, b):
    from datetime import datetime

    return datetime.fromisoformat(a) == datetime.fromisoformat(b)


# --- Notes -------------------------------------------------------------------------------------


def test_notes_are_saved_and_returned(client):
    sync(client, task())
    r = patch(client, {"notes": "Ask Dana about question 4"})
    assert r.status_code == 200
    assert r.json()["notes"] == "Ask Dana about question 4"
    assert saved(client)["notes"] == "Ask Dana about question 4"


def test_a_task_whose_id_has_a_slash_can_be_changed(client):
    # Bug AB#646: the dashboard sends the id as %2F, and the route did not match it.
    sync(client, {**task(), "moodle_id": "X3/slash#?&"})
    r = patch(client, {"status": "done"}, moodle_id="X3%2Fslash%23%3F%26")
    assert r.status_code == 200, r.text
    assert saved(client, "X3/slash#?&")["status"] == "done"
    assert patch(client, {"status": "done"}, moodle_id="a" * 101).status_code == 422


def test_notes_survive_a_sync_that_changes_the_moodle_fields(client):
    sync(client, task())
    patch(client, {"notes": "Started, see my notebook"})
    sync(client, task(title="Homework 3 (updated)", description="Solve 1-6"))
    t = saved(client)
    assert t["notes"] == "Started, see my notebook"
    assert t["title"] == "Homework 3 (updated)"  # Moodle's fields are always Moodle's
    assert t["description"] == "Solve 1-6"


def test_second_sync_after_a_notes_edit_with_nothing_changed_on_moodle(client):
    # Review of #47: editing used to create a false conflict on the next sync.
    sync(client, task())
    patch(client, {"notes": "Due right after the exam"})
    result = sync(client, task())
    assert result["unchanged"] == 1 and result["updated"] == 0
    t = saved(client)
    assert t["notes"] == "Due right after the exam"
    assert t["deadline_change_pending"] is False
    assert t["is_modified"] is False


def test_empty_or_null_notes_clear_them(client):
    sync(client, task())
    patch(client, {"notes": "something"})
    assert patch(client, {"notes": "   "}).json()["notes"] is None
    patch(client, {"notes": "again"})
    assert patch(client, {"notes": None}).json()["notes"] is None


def test_notes_keep_their_text_but_not_the_spaces_around_it(client):
    sync(client, task())
    assert patch(client, {"notes": "  line 1\nline 2  "}).json()["notes"] == "line 1\nline 2"


# --- The deadline-change notice ----------------------------------------------------------------


def test_moodle_moves_the_deadline_of_a_task_with_notes(client):
    sync(client, task(due=DEC_20))
    patch(client, {"notes": "Plan: start on the 18th"})
    sync(client, task(due=DEC_12))
    t = saved(client)
    assert same_moment(t["due_date"], DEC_12)  # the official deadline wins
    assert t["deadline_change_pending"] is True
    assert same_moment(t["previous_due_date"], DEC_20)  # "changed from Dec 20 to Dec 12"
    assert t["notes"] == "Plan: start on the 18th"


def test_moodle_moves_the_deadline_of_a_task_without_notes(client):
    # No notes: only the usual "Recently Modified" badge, no notice.
    sync(client, task(due=DEC_20))
    sync(client, task(due=DEC_12))
    t = saved(client)
    assert same_moment(t["due_date"], DEC_12)
    assert t["is_modified"] is True
    assert t["deadline_change_pending"] is False
    assert t["previous_due_date"] is None


def test_other_moodle_changes_do_not_show_the_deadline_notice(client):
    sync(client, task())
    patch(client, {"notes": "note"})
    sync(client, task(title="Homework 3 - fixed typo"))
    assert saved(client)["deadline_change_pending"] is False


def test_acknowledged_notice_stays_hidden_on_the_next_sync(client):
    # Review of #47: "Keep mine" came back on every sync. Here: acknowledge, then sync again.
    sync(client, task(due=DEC_20))
    patch(client, {"notes": "note"})
    sync(client, task(due=DEC_12))
    r = patch(client, {"acknowledge_deadline_change": True})
    assert r.status_code == 200
    assert r.json()["deadline_change_pending"] is False
    assert r.json()["previous_due_date"] is None

    result = sync(client, task(due=DEC_12))
    assert result["unchanged"] == 1
    t = saved(client)
    assert t["deadline_change_pending"] is False
    assert same_moment(t["due_date"], DEC_12)
    assert t["notes"] == "note"


def test_a_new_move_after_acknowledging_shows_a_new_notice(client):
    sync(client, task(due=DEC_20))
    patch(client, {"notes": "note"})
    sync(client, task(due=DEC_12))
    patch(client, {"acknowledge_deadline_change": True})
    sync(client, task(due=DEC_15))
    t = saved(client)
    assert t["deadline_change_pending"] is True
    assert same_moment(t["previous_due_date"], DEC_12)  # from the deadline they acknowledged


def test_two_moves_before_acknowledging_compare_with_the_deadline_they_last_saw(client):
    sync(client, task(due=DEC_20))
    patch(client, {"notes": "note"})
    sync(client, task(due=DEC_15))
    sync(client, task(due=DEC_12))
    t = saved(client)
    assert t["deadline_change_pending"] is True
    assert same_moment(t["previous_due_date"], DEC_20)
    assert same_moment(t["due_date"], DEC_12)


def test_moving_back_before_acknowledging_withdraws_the_notice(client):
    sync(client, task(due=DEC_20))
    patch(client, {"notes": "note"})
    sync(client, task(due=DEC_12))
    sync(client, task(due=DEC_20))
    t = saved(client)
    assert t["deadline_change_pending"] is False
    assert t["previous_due_date"] is None


def test_notes_and_acknowledgement_in_one_request(client):
    sync(client, task(due=DEC_20))
    patch(client, {"notes": "note"})
    sync(client, task(due=DEC_12))
    body = patch(client, {"notes": "Moved to the 12th!", "acknowledge_deadline_change": True}).json()
    assert body["notes"] == "Moved to the 12th!"
    assert body["deadline_change_pending"] is False


# --- What PATCH refuses ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        {"status": "finished"},  # only "open" or "done" (Bug 597)
        {"status": None},
        {"title": "My own title"},  # Moodle's fields
        {"due_date": DEC_20},
        {"description": "mine"},
        {},  # nothing to change
        {"acknowledge_deadline_change": False},
        {"notes": "x" * (MAX_NOTES_CHARS + 1)},
    ],
)
def test_patch_accepts_only_notes_the_acknowledgement_and_the_status(client, body):
    sync(client, task())
    assert patch(client, body).status_code == 422
    t = saved(client)
    assert t["status"] == "open" and t["title"] == "Homework 3" and t["notes"] is None


def test_a_task_is_marked_done_and_reopened(client):
    """Bug AB#597: the student marks a task done from the dashboard, and can reopen it."""
    sync(client, task())
    r = patch(client, {"status": "done"})
    assert r.status_code == 200 and r.json()["status"] == "done"
    assert saved(client)["status"] == "done"
    assert patch(client, {"status": "open"}).json()["status"] == "open"


def test_done_stays_done_after_a_sync_even_when_moodle_changes_the_task(client):
    """The sync never writes the status: a task the student marked done is not reopened by Moodle."""
    sync(client, task())
    patch(client, {"status": "done", "notes": "Submitted on Sunday"})
    sync(client, task())  # nothing changed
    sync(client, task(due=DEC_15, description="Solve 1-6"))  # Moodle changed it
    t = saved(client)
    assert t["status"] == "done" and t["notes"] == "Submitted on Sunday"


def test_a_done_task_leaves_the_dashboard_widgets(client):
    """A done task is in no widget (summary.py), so marking it done clears it from "Overdue"."""
    sync(client, task(due="2026-01-01T10:00:00+02:00"))
    assert client.get("/api/dashboard").json()["summary"]["overdue"] == 1
    patch(client, {"status": "done"})
    assert client.get("/api/dashboard").json()["summary"]["overdue"] == 0


def test_a_task_is_removed_and_restored(client):
    """Review of PR #121: "Remove" for a task that is not relevant, as a third status, and "Restore"."""
    sync(client, task())
    assert patch(client, {"status": "dismissed"}).json()["status"] == "dismissed"
    assert saved(client)["status"] == "dismissed"
    assert patch(client, {"status": "open"}).json()["status"] == "open"


def test_removed_stays_removed_after_a_sync_even_when_the_ai_marks_it_relevant(client):
    """The sync never writes the status (unlike is_relevant, which the AI writes again)."""
    sync(client, task())
    patch(client, {"status": "dismissed"})
    sync(client, task(due=DEC_15, description="Solve 1-6"))
    assert saved(client)["status"] == "dismissed"


def test_a_removed_task_is_in_no_widget_export_or_assistant_answer(client):
    """A removed task is out of the widgets, the .ics/.csv export, the quick questions and the assistant."""
    from datetime import datetime, timezone

    from app import chat_tools, export, quick_questions
    from app.models import TaskOut

    sync(client, task(due="2026-01-01T10:00:00+02:00"), {**task(due=DEC_20), "moodle_id": "hw4", "title": "Homework 4"})
    patch(client, {"status": "dismissed"})
    patch(client, {"status": "dismissed"}, moodle_id="hw4")

    summary = client.get("/api/dashboard").json()["summary"]
    assert summary["overdue"] == 0 and summary["due_this_week"] == 0
    tasks = [TaskOut(**t) for t in client.get("/api/tasks").json()]
    assert {t.status for t in tasks} == {"dismissed"}
    now = datetime(2026, 12, 14, 10, 0, tzinfo=timezone.utc)
    assert list(export.upcoming(tasks, now)) == []
    for question in quick_questions.QuickQuestion:
        assert quick_questions.select(tasks, question, now) == []
    assert chat_tools.TaskTools(lambda: tasks).get_tasks(status="all")["tasks"] == []


def test_notes_up_to_the_limit_are_accepted(client):
    sync(client, task())
    assert patch(client, {"notes": "x" * MAX_NOTES_CHARS}).status_code == 200


def test_patch_on_an_unknown_task_is_404(client):
    sync(client, task())
    assert patch(client, {"notes": "x"}, moodle_id="nope").status_code == 404


def test_patch_answers_502_when_the_database_fails(client, monkeypatch):
    sync(client, task())

    def broken(*args):
        raise RuntimeError("database down")

    monkeypatch.setattr(main._memory_store, "update_task", broken)
    r = patch(client, {"notes": "x"})
    assert r.status_code == 502
    assert r.json()["detail"] == "Could not save the task to the database"


def test_patch_is_allowed_by_cors_for_the_dashboard(client):
    r = client.options(
        "/api/tasks/hw3",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "PATCH"},
    )
    assert r.status_code == 200
    assert "PATCH" in r.headers["access-control-allow-methods"]


# --- The rule itself, without the API ----------------------------------------------------------


def test_deadline_change_fields_rules():
    with_notes = {"due_date": DEC_20, "notes": "n", "deadline_change_pending": False}
    assert deadline_change_fields(with_notes, {"due_date": DEC_12}) == {
        "deadline_change_pending": True,
        "previous_due_date": DEC_20,
    }
    # The same moment in another time zone is not a change.
    assert deadline_change_fields(with_notes, {"due_date": "2026-12-20T21:59:00+00:00"}) == {}
    # Notes that are only spaces are no notes.
    assert deadline_change_fields({**with_notes, "notes": "  "}, {"due_date": DEC_12}) == {}
    # A deadline removed on Moodle is a change too ("from Dec 20 to no deadline").
    assert deadline_change_fields(with_notes, {"due_date": None})["deadline_change_pending"] is True
    pending = {"due_date": DEC_12, "notes": "n", "deadline_change_pending": True, "previous_due_date": DEC_20}
    assert deadline_change_fields(pending, {"due_date": DEC_15}) == {}
    assert deadline_change_fields(pending, {"due_date": DEC_20}) == {
        "deadline_change_pending": False,
        "previous_due_date": None,
    }


# --- The Supabase store ------------------------------------------------------------------------


class RecordingQuery:
    def __init__(self, log, data):
        self.log, self.data = log, data

    def __getattr__(self, name):
        def call(*args, **kwargs):
            self.log.append((name, args, kwargs))
            return self

        return call

    def execute(self):
        return type("Res", (), {"data": self.data})()


def _supabase_store(log, data):
    store = SupabaseStore.__new__(SupabaseStore)
    store._table = "tasks"
    store._courses = "courses"
    store._client = type(
        "C", (), {"table": lambda self, name: (log.append(("table", (name,), {})), RecordingQuery(log, data))[1]}
    )()
    return store


def test_supabase_update_touches_only_one_task_of_one_student():
    log = []
    row = {"moodle_id": "hw3", "title": "Homework 3", "notes": "n", "courses": {"name": "Algorithms"}}
    out = _supabase_store(log, [row]).update_task("u1", "hw3", {"notes": "n"})
    assert ("update", ({"notes": "n"},), {}) in log
    assert log.count(("eq", ("user_id", "u1"), {})) == 2  # the update and the read back
    assert log.count(("eq", ("moodle_id", "hw3"), {})) == 2
    assert out.notes == "n" and out.course_name == "Algorithms"


def test_supabase_update_of_a_missing_task_returns_none():
    assert _supabase_store([], []).update_task("u1", "nope", {"notes": "n"}) is None


def test_update_is_retried_on_a_passing_database_error():
    import httpx

    calls = []

    class Flaky:
        def update_task(self, user_id, moodle_id, changes):
            calls.append(1)
            if len(calls) == 1:
                raise httpx.ConnectTimeout("slow")
            return "ok"

    store = RetryingStore(Flaky(), RetryPolicy(max_attempts=3, sleep=lambda s: None))
    assert store.update_task("u1", "hw3", {"notes": "n"}) == "ok"
    assert len(calls) == 2
