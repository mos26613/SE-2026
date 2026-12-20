"""Tests for the chat's quick questions without AI (User Story 5.3.5, AB#572, task 576).

Run:  python -m pytest -v tests/test_quick_questions.py
"""
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app import main, rate_limit
from app.auth import DEV_USER_ID, CurrentUser, get_current_user
from app.config import get_settings
from app.db import MemoryStore
from app.models import LOCAL_TIMEZONE, TaskOut
from app.quick_questions import MAX_LISTED, QuickQuestion, answer, select
from app.summary import summarize
from tests.test_chat import settings

# Thursday 3 Dec 2026, 12:00 Israel time.
NOW = datetime(2026, 12, 3, 12, 0, tzinfo=LOCAL_TIMEZONE)


def task(due, title="t", status="open", course="Algorithms", moodle_id=None, url=None):
    return TaskOut(moodle_id=moodle_id or f"{title}-{due}", title=title, course_name=course,
                   due_date=due, status=status, moodle_url=url)


def titles(tasks, question):
    return [t.title for t in select(tasks, question, NOW)]


# --- which tasks answer each question (task 574) ---

def test_overdue_starts_the_second_the_deadline_passes():
    tasks = [task(NOW - timedelta(seconds=1), "late"), task(NOW, "now"), task(NOW + timedelta(hours=1), "soon")]
    assert titles(tasks, QuickQuestion.overdue) == ["late"]


def test_overdue_lists_the_most_recent_first():
    tasks = [task(NOW - timedelta(days=5), "old"), task(NOW - timedelta(hours=2), "recent")]
    assert titles(tasks, QuickQuestion.overdue) == ["recent", "old"]


def test_done_tasks_and_tasks_without_a_date_are_never_listed():
    tasks = [task(NOW - timedelta(days=1), "done late", status="done"),
             task(NOW + timedelta(days=1), "done soon", status="done"),
             task(None, "no date")]
    for question in QuickQuestion:
        assert titles(tasks, question) == []


def test_next_is_the_soonest_deadline_that_has_not_passed():
    tasks = [task(NOW + timedelta(days=3), "later"), task(NOW - timedelta(hours=1), "missed"),
             task(NOW + timedelta(hours=5), "next")]
    assert titles(tasks, QuickQuestion.next) == ["next"]


def test_this_week_is_the_next_seven_days_soonest_first():
    tasks = [task(NOW + timedelta(days=7), "a week from now"), task(NOW + timedelta(days=6, hours=23), "day 7"),
             task(NOW + timedelta(hours=1), "in an hour"), task(NOW - timedelta(minutes=1), "late")]
    assert titles(tasks, QuickQuestion.week) == ["in an hour", "day 7"]


def test_this_month_is_the_next_thirty_days():
    tasks = [task(NOW + timedelta(days=29), "day 29"), task(NOW + timedelta(days=30), "day 30"),
             task(NOW + timedelta(days=2), "day 2")]
    assert titles(tasks, QuickQuestion.month) == ["day 2", "day 29"]


@pytest.mark.parametrize("hours", [-200, -25, -1, 0, 1, 23, 25, 24 * 6, 24 * 7, 24 * 8])
def test_the_buttons_agree_with_the_summary_widgets(hours):
    tasks = [task(NOW + timedelta(hours=h), f"t{h}") for h in (-200, -25, -1, 0, 1, 23, 25, 24 * 6, 24 * 7, 24 * 8)]
    tasks.append(task(NOW + timedelta(hours=hours), "extra"))
    widgets = summarize(tasks, NOW)
    assert answer(tasks, QuickQuestion.overdue, NOW).count == widgets.overdue
    assert answer(tasks, QuickQuestion.week, NOW).count == widgets.due_this_week


# --- the answer's format (task 575) ---

def test_a_line_has_course_title_weekday_and_time():
    reply = answer([task(datetime(2026, 12, 8, 23, 59, tzinfo=LOCAL_TIMEZONE), "Homework 3")],
                   QuickQuestion.week, NOW).reply
    assert reply == "1 task due in the next 7 days:\n\n- **Algorithms**: Homework 3, due Tue 8 Dec, 23:59"


def test_an_overdue_line_says_how_long_ago():
    tasks = [task(NOW - timedelta(days=2, hours=3), "HW 1"), task(NOW - timedelta(hours=5), "HW 2"),
             task(NOW - timedelta(minutes=10), "HW 3")]
    reply = answer(tasks, QuickQuestion.overdue, NOW).reply
    assert reply.startswith("3 tasks past the deadline:")
    assert "HW 3, due Thu 3 Dec, 11:50 (10 minutes ago)" in reply
    assert "(5 hours ago)" in reply and "(2 days ago)" in reply


def test_times_are_israel_time_even_for_a_utc_date():
    from datetime import timezone
    due = datetime(2026, 12, 4, 21, 59, tzinfo=timezone.utc)  # 23:59 in Israel
    assert "due Fri 4 Dec, 23:59" in answer([task(due)], QuickQuestion.next, NOW).reply


def test_the_title_links_to_moodle():
    reply = answer([task(NOW + timedelta(days=1), "HW", url="https://moodle.example/mod/assign/view.php?id=5")],
                   QuickQuestion.next, NOW).reply
    assert "[HW](<https://moodle.example/mod/assign/view.php?id=5>)" in reply


def test_a_non_web_link_is_not_turned_into_a_link():
    reply = answer([task(NOW + timedelta(days=1), "HW", url="javascript:alert(1)")], QuickQuestion.next, NOW).reply
    assert "javascript" not in reply


def test_moodle_text_is_shown_as_written_not_as_markdown_or_math():
    reply = answer([task(NOW + timedelta(days=1), "Prove $x^2$ is *even*", course="[Calc]")],
                   QuickQuestion.next, NOW).reply
    assert r"Prove \$x^2\$ is \*even\*" in reply
    assert r"**\[Calc\]**" in reply


def test_a_long_list_stops_at_ten():
    tasks = [task(NOW + timedelta(hours=i + 1), f"HW {i}") for i in range(13)]
    result = answer(tasks, QuickQuestion.week, NOW)
    assert result.count == 13
    assert result.reply.count("\n- ") == MAX_LISTED + 1
    assert result.reply.endswith("…and 3 more. See the task list for all of them.")


@pytest.mark.parametrize("question,text", [
    (QuickQuestion.next, "You have no upcoming deadlines. 🎉"),
    (QuickQuestion.week, "Nothing is due in the next 7 days. 🎉"),
    (QuickQuestion.month, "Nothing is due in the next 30 days. 🎉"),
    (QuickQuestion.overdue, "Nothing is overdue. 🎉"),
])
def test_an_empty_answer_says_so(question, text):
    assert answer([], question, NOW).reply == text


def test_the_question_is_given_back_for_the_chat():
    assert answer([], QuickQuestion.overdue, NOW).question == "What's overdue?"


# --- the endpoint ---

@pytest.fixture
def client():
    main.app.dependency_overrides[get_settings] = lambda: settings()
    rate_limit._limiter.clear()
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()
    rate_limit._limiter.clear()


@pytest.fixture
def no_gemini(monkeypatch):
    from google import genai

    def fail(**kwargs):
        raise AssertionError("a quick question must not call Gemini")

    monkeypatch.setattr(genai, "Client", fail)


def test_the_endpoint_answers_from_the_students_tasks_without_gemini(client, no_gemini, monkeypatch):
    s = MemoryStore()
    s.upsert(DEV_USER_ID, [{"moodle_id": "1", "title": "Homework 1", "course_name": "Algorithms",
                            "due_date": "2020-01-01T23:59:00+02:00", "is_relevant": True}])
    monkeypatch.setattr(main, "_memory_store", s)
    r = client.get("/api/chat/quick", params={"q": "overdue"})
    assert r.status_code == 200
    body = r.json()
    assert body["count"] == 1 and "Homework 1" in body["reply"]
    assert body["question"] == "What's overdue?"


def test_tasks_filtered_out_as_not_relevant_are_left_out(client, no_gemini, monkeypatch):
    s = MemoryStore()
    s.upsert(DEV_USER_ID, [{"moodle_id": "1", "title": "Forum post", "course_name": "Algorithms",
                            "due_date": "2020-01-01T23:59:00+02:00", "is_relevant": False}])
    monkeypatch.setattr(main, "_memory_store", s)
    assert client.get("/api/chat/quick", params={"q": "overdue"}).json()["count"] == 0


def test_a_database_failure_is_a_502_like_get_tasks(client, no_gemini):
    class BrokenStore:
        def list_tasks(self, user_id, include_filtered=False):
            raise ConnectionError("database unreachable")

    from app.routers import chat as chat_router
    main.app.dependency_overrides[chat_router._store] = lambda: BrokenStore()
    r = client.get("/api/chat/quick", params={"q": "overdue"})
    assert r.status_code == 502
    assert r.json() == {"detail": "Could not read tasks from the database"}


def test_an_unknown_question_is_rejected(client):
    assert client.get("/api/chat/quick", params={"q": "everything"}).status_code == 422
    assert client.get("/api/chat/quick").status_code == 422


def test_a_student_only_sees_their_own_tasks(client, no_gemini, monkeypatch):
    s = MemoryStore()
    s.upsert("student-a", [{"moodle_id": "1", "title": "A's homework", "course_name": "Algorithms",
                            "due_date": "2099-01-01T10:00:00+02:00", "is_relevant": True}])
    s.upsert("student-b", [{"moodle_id": "2", "title": "B's exam", "course_name": "Algorithms",
                            "due_date": "2099-01-01T09:00:00+02:00", "is_relevant": True}])
    monkeypatch.setattr(main, "_memory_store", s)
    main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id="student-a", access_token="t")
    reply = client.get("/api/chat/quick", params={"q": "next"}).json()["reply"]
    assert "A's homework" in reply and "B's exam" not in reply


def test_quick_questions_have_their_own_generous_rate_limit(monkeypatch):
    main.app.dependency_overrides[get_settings] = lambda: settings(
        rate_limit_enabled=True, quick_question_rate_limit_per_minute=2
    )
    rate_limit._limiter.clear()
    try:
        client = TestClient(main.app)
        codes = [client.get("/api/chat/quick", params={"q": "next"}).status_code for _ in range(3)]
        assert codes == [200, 200, 429]
    finally:
        main.app.dependency_overrides.clear()
        rate_limit._limiter.clear()


def test_the_default_limit_is_generous():
    assert settings().quick_question_rate_limit_per_minute >= 30


# --- Bug AB#626: the same answers in Hebrew, for the app's Hebrew view ---------------------------

def test_a_hebrew_line_has_course_title_weekday_and_time():
    reply = answer([task(datetime(2026, 12, 8, 23, 59, tzinfo=LOCAL_TIMEZONE), "Homework 3")],
                   QuickQuestion.week, NOW, lang="he").reply
    assert reply == "משימה אחת להגשה ב-7 הימים הקרובים:\n\n- **Algorithms**: Homework 3, להגשה עד יום ג׳ 8.12, 23:59"


def test_a_hebrew_overdue_answer_says_how_long_ago_with_the_dual_forms():
    tasks = [task(NOW - timedelta(days=2, hours=3), "HW 1"), task(NOW - timedelta(hours=1), "HW 2"),
             task(NOW - timedelta(minutes=10), "HW 3")]
    reply = answer(tasks, QuickQuestion.overdue, NOW, lang="he").reply
    assert reply.startswith("3 משימות אחרי מועד ההגשה:")
    assert "(לפני 10 דקות)" in reply and "(לפני שעה)" in reply and "(לפני יומיים)" in reply


@pytest.mark.parametrize("question", list(QuickQuestion))
def test_every_hebrew_question_and_empty_answer_is_hebrew(question):
    result = answer([], question, NOW, lang="he")
    assert any("\u0590" <= ch <= "\u05ff" for ch in result.question)
    assert any("\u0590" <= ch <= "\u05ff" for ch in result.reply)


def test_a_long_hebrew_list_says_how_many_more():
    tasks = [task(NOW + timedelta(hours=i + 1), f"HW {i}") for i in range(MAX_LISTED + 2)]
    assert answer(tasks, QuickQuestion.month, NOW, lang="he").reply.endswith("- …ועוד 2. כל המשימות מופיעות ברשימה.")


def test_the_endpoint_answers_in_hebrew_when_asked(client, no_gemini, monkeypatch):
    s = MemoryStore()
    s.upsert(DEV_USER_ID, [{"moodle_id": "1", "title": "Homework 1", "course_name": "Algorithms",
                            "due_date": "2020-01-01T23:59:00+02:00", "is_relevant": True}])
    monkeypatch.setattr(main, "_memory_store", s)
    body = client.get("/api/chat/quick", params={"q": "overdue", "lang": "he"}).json()
    assert body["question"] == "מה עבר את מועד ההגשה?"
    assert body["reply"].startswith("משימה אחת אחרי מועד ההגשה:") and "Homework 1" in body["reply"]
    assert client.get("/api/chat/quick", params={"q": "overdue", "lang": "fr"}).status_code == 422
