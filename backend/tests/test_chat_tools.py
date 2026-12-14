"""Tests for the functions the study assistant can call (User Story 5.3.2, AB#44, tasks 151, 152, 154).

Run:  python -m pytest -v tests/test_chat_tools.py
"""
from datetime import datetime

import pytest

from app.chat_tools import FUNCTION_DECLARATIONS, MAX_TASKS, TaskTools
from app.models import LOCAL_TIMEZONE, TaskOut

# Tuesday 1 Dec 2026, 09:00 Israel time
NOW = datetime(2026, 12, 1, 9, 0, tzinfo=LOCAL_TIMEZONE)


def task(moodle_id, title, course, due=None, **extra):
    due_date = datetime.fromisoformat(due).replace(tzinfo=LOCAL_TIMEZONE) if due else None
    return TaskOut(moodle_id=moodle_id, title=title, course_name=course, due_date=due_date, **extra)


TASKS = [
    task("1", "Homework 2", "Algorithms", "2026-11-28 23:59"),  # overdue
    task("2", "Midterm exam", "Calculus 1", "2026-12-01 18:00", ai_category="exam", ai_priority=5),
    task("3", "Homework 3", "Algorithms", "2026-12-03 23:59", description="Solve   questions 1-4\n on graphs"),
    task("4", "Lab report", "Physics", "2026-12-06 23:59"),  # Sunday, last day of the week
    task("5", "Project", "Algorithms", "2026-12-07 00:00"),  # Monday 00:00, next week
    task("6", "Old quiz", "Calculus 1", "2026-11-20 10:00", status="done"),
    task("7", "Read chapter 4", "Physics"),  # no due date
]


def tools(tasks=TASKS):
    loads = []

    def load():
        loads.append(1)
        return list(tasks)

    t = TaskTools(load, now=lambda: NOW)
    t.loads = loads
    return t


def titles(result):
    return [t["title"] for t in result["tasks"]]


# --- Task 151: the schemas ---

def test_the_functions_with_documented_parameters():
    by_name = {f["name"]: f for f in FUNCTION_DECLARATIONS}
    # Two that read tasks (US 5.3.2) and two that prepare a reminder or an event (US 5.3.3).
    assert set(by_name) == {"get_tasks", "get_deadlines", "create_reminder", "create_event"}
    assert set(by_name["get_tasks"]["parameters"]["properties"]) == {
        "from_date", "to_date", "course", "status", "limit"
    }
    assert set(by_name["get_deadlines"]["parameters"]["properties"]) == {"count"}
    for f in FUNCTION_DECLARATIONS:
        assert f["description"]
        for name, prop in f["parameters"]["properties"].items():
            assert prop.get("description"), name
    # No parameter lets the model pick whose tasks to read.
    assert not any("user" in p for f in FUNCTION_DECLARATIONS for p in f["parameters"]["properties"])


# --- Task 152: the handlers ---

def test_what_is_due_this_week():
    # This week = Tuesday 1 Dec to Sunday 6 Dec, both days included, whole days in Israel time.
    result = tools().run("get_tasks", {"from_date": "2026-12-01", "to_date": "2026-12-06"})
    assert titles(result) == ["Midterm exam", "Homework 3", "Lab report"]
    assert result["count"] == 3 and result["truncated"] is False


def test_task_details_are_what_the_answer_needs():
    exam = tools().run("get_tasks", {"from_date": "2026-12-01", "to_date": "2026-12-01"})["tasks"][0]
    assert exam == {
        "title": "Midterm exam", "course": "Calculus 1", "due": "2026-12-01 18:00", "due_weekday": "Tuesday",
        "overdue": False, "status": "open", "category": "exam", "priority": 5,
    }
    hw = tools().run("get_tasks", {"course": "algo", "from_date": "2026-12-03", "to_date": "2026-12-03"})["tasks"][0]
    assert hw["description"] == "Solve questions 1-4 on graphs"  # whitespace tidied


def test_course_filter_is_case_insensitive_and_partial():
    assert titles(tools().run("get_tasks", {"course": "ALGO"})) == ["Homework 2", "Homework 3", "Project"]


def test_open_by_default_done_and_all_on_request():
    assert "Old quiz" not in titles(tools().run("get_tasks", {}))
    assert titles(tools().run("get_tasks", {"status": "done"})) == ["Old quiz"]
    assert len(tools().run("get_tasks", {"status": "all"})["tasks"]) == 7


def test_overdue_tasks_are_marked():
    result = tools().run("get_tasks", {"to_date": "2026-11-30"})
    assert [(t["title"], t["overdue"]) for t in result["tasks"]] == [("Homework 2", True)]


def test_tasks_without_a_date_only_appear_without_a_date_filter():
    assert "Read chapter 4" in titles(tools().run("get_tasks", {}))
    assert "Read chapter 4" not in titles(tools().run("get_tasks", {"from_date": "2026-01-01"}))


def test_limit_and_truncated():
    many = [task(str(i), f"T{i}", "C", "2026-12-10 10:00") for i in range(80)]
    result = tools(many).run("get_tasks", {"limit": 500})
    assert len(result["tasks"]) == MAX_TASKS and result["count"] == 80 and result["truncated"] is True
    assert len(tools(many).run("get_tasks", {"limit": 2})["tasks"]) == 2


def test_next_deadlines_skip_overdue_done_and_undated():
    result = tools().run("get_deadlines", {"count": 2})
    assert titles(result) == ["Midterm exam", "Homework 3"]
    assert result["count"] == 4  # midterm, homework 3, lab report, project
    assert len(tools().run("get_deadlines", {})["tasks"]) == 4  # default 5, only 4 exist


@pytest.mark.parametrize(
    "name,args,message",
    [
        ("get_tasks", {"from_date": "next week"}, "YYYY-MM-DD"),
        ("get_tasks", {"from_date": "2026-12-10", "to_date": "2026-12-01"}, "after"),
        ("delete_tasks", {}, "Unknown function"),
    ],
)
def test_bad_calls_return_an_error_for_the_model_instead_of_crashing(name, args, message):
    result = tools().run(name, args)
    assert message in result["error"]


@pytest.mark.parametrize("extra", ["user_id", "self", "now", "start", "matches", "upcoming", "handler"])
def test_unknown_arguments_are_ignored(extra):
    # Including names that are local variables inside the handlers (review of PR #40).
    assert titles(tools().run("get_deadlines", {"count": 1, extra: "x"})) == ["Midterm exam"]
    assert tools().run("get_tasks", {"course": "Physics", extra: "x"})["count"] == 2


# --- Privacy (ADR 0003): task text is anonymized before it goes to Gemini ---

def test_id_numbers_in_task_text_are_replaced_and_can_be_restored():
    # 123456782 is a valid Israeli ID (check digit), so the anonymizer replaces it.
    t = tools([task("1", "Ex 1 of 123456782", "Algorithms", "2026-12-02 10:00",
                    description="Submit with ID 123456782 on the first page", ai_summary="Hand in, ID 123456782")])
    result = t.run("get_tasks", {})
    sent = str(result)
    assert "123456782" not in sent
    item = result["tasks"][0]
    assert item["title"] == "Ex 1 of [ID_1]"  # the same placeholder in every field
    assert item["description"] == "Submit with ID [ID_1] on the first page"
    assert item["summary"] == "Hand in, ID [ID_1]"
    assert t.anonymizer.restore("Submit [ID_1] by Wednesday") == "Submit 123456782 by Wednesday"


def test_anonymization_failure_stops_the_result(monkeypatch):
    from app.anonymizer import AnonymizationError, Anonymizer

    def broken(self, text):
        raise AnonymizationError("bug")

    monkeypatch.setattr(Anonymizer, "anonymize", broken)
    with pytest.raises(AnonymizationError):
        tools().run("get_tasks", {})


def test_tasks_are_read_once_per_question_however_many_calls():
    t = tools()
    t.run("get_tasks", {})
    t.run("get_deadlines", {})
    t.run("get_tasks", {"course": "Physics"})
    assert len(t.loads) == 1
    assert [name for name, _ in t.calls] == ["get_tasks", "get_deadlines", "get_tasks"]
