"""User Story 5.3.3 (AB#45, tasks AB#155-158): reminders and events from free text.

Acceptance criterion: the assistant confirms the details before creating the reminder or event.
Gemini is a fake (see test_chat.py).
"""
from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from app import chat, main
from app.auth import DEV_USER_ID, CurrentUser, get_current_user
from app.chat_tools import FUNCTION_DECLARATIONS, MAX_PROPOSALS, TaskTools
from app.config import get_settings
from app.models import LOCAL_TIMEZONE
from app.reminders import MemoryReminderStore, WhenError, parse_when, propose
from app.routers import reminders as reminders_router
from tests.test_chat import FakeGemini, ask, call, function_results, settings  # noqa: F401

WEDNESDAY = datetime(2026, 12, 9, 10, 0, tzinfo=LOCAL_TIMEZONE)
ALICE = "11111111-1111-1111-1111-111111111111"
BOB = "22222222-2222-2222-2222-222222222222"


def at(dt: datetime) -> str:
    return f"{dt:%a %Y-%m-%d %H:%M}"


def tomorrow(hour=18, minute=0) -> datetime:
    """Tomorrow in Israel at a given time: always in the future, whenever the tests run."""
    day = datetime.now(LOCAL_TIMEZONE).date() + timedelta(days=1)
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=LOCAL_TIMEZONE)


# --- Task 156: dates and times as students write them ------------------------------------------

@pytest.mark.parametrize(
    "text, expected, time_given",
    [
        ("Thursday", "Thu 2026-12-10 09:00", False),
        ("on Thursday at 18:00", "Thu 2026-12-10 18:00", True),
        ("tomorrow 6pm", "Thu 2026-12-10 18:00", True),
        ("today at 9:30 pm", "Wed 2026-12-09 21:30", True),
        ("tonight", "Wed 2026-12-09 20:00", True),
        ("Sunday morning", "Sun 2026-12-13 09:00", True),
        ("Friday afternoon", "Fri 2026-12-11 15:00", True),
        ("next Wednesday", "Wed 2026-12-16 09:00", False),
        ("in 3 days", "Sat 2026-12-12 09:00", False),
        ("next week", "Wed 2026-12-16 09:00", False),
        ("עוד 3 ימים", "Sat 2026-12-12 09:00", False),
        ("tomorrow in 3 hours", "Thu 2026-12-10 09:00", False),  # another day: not counted from now
        ("10/12 18:30", "Thu 2026-12-10 18:30", True),  # day/month, as in Israel
        ("12/1", "Tue 2027-01-12 09:00", False),  # already passed this year: next year
        ("15/12/2026", "Tue 2026-12-15 09:00", False),
        ("2026-12-10", "Thu 2026-12-10 09:00", False),
        ("2026-12-10 18:00", "Thu 2026-12-10 18:00", True),
        ("2026-12-10T18:00:00", "Thu 2026-12-10 18:00", True),
        ("2026-12-10T16:00:00Z", "Thu 2026-12-10 18:00", True),  # UTC from the model, shown in Israel time
        ("יום חמישי בשעה 18:00", "Thu 2026-12-10 18:00", True),
        ("מחר בערב", "Thu 2026-12-10 19:00", True),
        ("מחרתיים", "Fri 2026-12-11 09:00", False),
    ],
)
def test_dates_as_students_write_them(text, expected, time_given):
    moment, given = parse_when(text, WEDNESDAY)
    assert at(moment) == expected
    assert given is time_given
    assert moment.tzinfo is not None


@pytest.mark.parametrize(
    "text, reason",
    [
        ("", "No date"),
        ("soon", "Could not tell which day"),
        ("at 7", "Could not tell which day"),  # a time without a day: the assistant asks
        ("2026-12-08", "in the past"),
        ("today at 8am", "in the past"),
        ("31/2", "not a real date"),
        ("25:00 tomorrow", "not a time of day"),
        ("2030-01-01", "too far ahead"),
    ],
)
def test_dates_that_cannot_be_used_say_why(text, reason):
    with pytest.raises(WhenError, match=reason):
        parse_when(text, WEDNESDAY)


@pytest.mark.parametrize(
    "text, minutes",
    [
        ("עוד 5 שעות", 300),
        ("היום - עוד 5 שעות", 300),  # what a student wrote on the live site
        ("בעוד 20 דקות", 20),
        ("בעוד שעתיים", 120),
        ("עוד שעה וחצי", 90),
        ("עוד חצי שעה", 30),
        ("עוד שעה", 60),
        ("in 5 hours", 300),
        ("today, in 1 hour", 60),
        ("in an hour", 60),
        ("in half an hour", 30),
        ("in 45 minutes", 45),
    ],
)
def test_hours_and_minutes_from_now_need_no_day(text, minutes):
    moment, given = parse_when(text, WEDNESDAY)
    assert moment - WEDNESDAY.replace(second=0, microsecond=0) == timedelta(minutes=minutes)
    assert given is True


def test_hours_from_now_are_right_when_the_clock_changes():
    # Israel moves from 02:00 to 03:00 on Friday 26 March 2027.
    moment, _ = parse_when("in 5 hours", datetime(2027, 3, 26, 0, 0, tzinfo=LOCAL_TIMEZONE))
    assert at(moment) == "Fri 2027-03-26 06:00"


def test_an_event_ends_at_the_given_time_or_after_an_hour():
    start = tomorrow(16)
    event = propose("event", "Study group", f"{start:%Y-%m-%d} 16:00", end="18:00")
    assert (event.starts_at.hour, event.ends_at.hour) == (16, 18)
    event = propose("event", "Study group", f"{start:%Y-%m-%d} 16:00", end="6pm")
    assert event.ends_at.hour == 18
    event = propose("event", "Office hours", f"{start:%Y-%m-%d} 16:00")
    assert event.ends_at - event.starts_at == timedelta(minutes=60)
    with pytest.raises(ValueError, match="end after it starts"):
        propose("event", "Backwards", f"{start:%Y-%m-%d} 16:00", end="15:00")


# --- Task 155: the functions, which only propose ----------------------------------------------

def test_the_two_functions_are_declared_with_the_required_details():
    by_name = {f["name"]: f for f in FUNCTION_DECLARATIONS}
    assert by_name["create_reminder"]["parameters"]["required"] == ["title", "when"]
    assert set(by_name["create_event"]["parameters"]["properties"]) == {"title", "when", "end", "duration_minutes"}
    for name in ("create_reminder", "create_event"):
        assert "NOT created" in by_name[name]["description"]


def tools():
    return TaskTools(lambda: [], now=lambda: datetime.now(LOCAL_TIMEZONE))


def test_create_reminder_prepares_a_proposal_and_creates_nothing():
    t = tools()
    when = tomorrow(18)
    result = t.run("create_reminder", {"title": "Study for the exam", "when": f"{when:%Y-%m-%d} 18:00"})
    assert result["status"] == "waiting_for_student_confirmation"
    assert "Confirm" in result["note"]
    [proposal] = t.proposals
    assert (proposal.kind, proposal.title, proposal.starts_at) == ("reminder", "Study for the exam", when)
    assert proposal.ends_at is None


def test_without_a_time_it_says_09_00_was_assumed():
    t = tools()
    result = t.run("create_reminder", {"title": "Return the book", "when": f"{tomorrow():%Y-%m-%d}"})
    assert "09:00" in result["time_assumed"]
    assert t.proposals[0].time_given is False


@pytest.mark.parametrize(
    "args, reason",
    [
        ({"title": "", "when": "tomorrow"}, "title is missing"),
        ({"title": "Study", "when": "soon"}, "Ask the student for the date"),
        ({"title": "Study", "when": "2020-01-01"}, "in the past"),
    ],
)
def test_bad_details_go_back_to_gemini_as_an_error_and_nothing_is_proposed(args, reason):
    t = tools()
    result = t.run("create_reminder", args)
    assert reason in result["error"]
    assert t.proposals == []


def test_at_most_five_proposals_per_message():
    t = tools()
    for i in range(MAX_PROPOSALS + 1):
        result = t.run("create_reminder", {"title": f"Item {i}", "when": "tomorrow"})
    assert "At most" in result["error"]
    assert len(t.proposals) == MAX_PROPOSALS


# --- Task 157: the chat returns proposals; only Confirm creates -------------------------------

@pytest.fixture
def chat_client(monkeypatch):
    store = MemoryReminderStore()
    main.app.dependency_overrides[get_settings] = lambda: settings()
    main.app.dependency_overrides[reminders_router.get_reminder_store] = lambda: store
    yield TestClient(main.app), store
    main.app.dependency_overrides.clear()


def install(monkeypatch, *answers):
    from google import genai

    client = FakeGemini(*answers)
    monkeypatch.setattr(genai, "Client", lambda **kwargs: client)
    monkeypatch.setattr(chat, "RETRY_DELAY_SECONDS", 0)
    return client


def test_the_chat_returns_the_proposal_for_the_student_to_confirm(monkeypatch, chat_client):
    client, store = chat_client
    when = tomorrow(18)
    gemini = install(
        monkeypatch,
        [call("create_reminder", title="Study for the exam", when=f"{when:%Y-%m-%d} 18:00")],
        "I prepared a reminder to study for the exam tomorrow at 18:00. Press Confirm to add it.",
    )
    r = ask(client, ("user", "Remind me to study for the exam tomorrow at 6pm"))
    assert r.status_code == 200
    body = r.json()
    assert "Press Confirm" in body["reply"]
    [proposal] = body["proposals"]
    assert proposal["kind"] == "reminder" and proposal["title"] == "Study for the exam"
    assert datetime.fromisoformat(proposal["starts_at"]) == when
    assert proposal["id"] and proposal["time_given"] is True
    # Gemini was told it is not created yet, and nothing was saved.
    [(name, result)] = function_results(gemini.calls[1])
    assert name == "create_reminder" and result["status"] == "waiting_for_student_confirmation"
    assert store.list(DEV_USER_ID) == []
    assert client.get("/api/reminders").json() == []


CLAIM = "הכנתי עבורך תזכורת להתכונן לשבת. אפשר לאשר את התזכורת באפליקציה!"


def test_a_claim_without_a_proposal_is_sent_back_and_the_reminder_is_prepared(monkeypatch, chat_client):
    client, _ = chat_client
    gemini = install(
        monkeypatch,
        CLAIM,  # no function call, so there would be no Confirm button
        [call("create_reminder", title="להתכונן לשבת", when="עוד 5 שעות")],
        CLAIM,
    )
    body = ask(client, ("user", "תזכיר לי עוד 5 שעות להתכונן לשבת")).json()
    assert body["reply"] == CLAIM
    assert [p["title"] for p in body["proposals"]] == ["להתכונן לשבת"]
    assert gemini.calls[1]["contents"][-1].parts[0].text == chat.NOTHING_PREPARED_NOTE


@pytest.mark.parametrize(
    "question, claim, shown",
    [
        ("תזכיר לי להתכונן לשבת", CLAIM, "לא הוכנה כאן תזכורת"),
        ("תזכיר לי", "אני יוצר עבורך תזכורת חדשה שתוכל לאשר באפליקציה:", "לא הוכנה כאן תזכורת"),
        ("Remind me to study", "I've prepared a reminder for you.", "No new reminder was prepared"),
    ],
)
def test_a_repeated_false_claim_never_reaches_the_student(monkeypatch, chat_client, question, claim, shown):
    gemini = install(monkeypatch, claim, claim)
    body = ask(chat_client[0], ("user", question)).json()
    assert shown in body["reply"] and body["proposals"] == []
    assert len(gemini.calls) == 2  # corrected once, not in a loop


@pytest.mark.parametrize(
    "reply",
    [
        "באיזה יום להזכיר לך?",
        "לא הכנתי תזכורת, כי חסר יום.",
        "To create a reminder, tell me the day.",
        "I added the two numbers.",
    ],
)
def test_other_replies_are_not_sent_back(monkeypatch, chat_client, reply):
    gemini = install(monkeypatch, reply)
    assert ask(chat_client[0], ("user", "Remind me to study")).json()["reply"] == reply
    assert len(gemini.calls) == 1


def test_confirming_saves_it_and_the_calendar_can_list_it(chat_client):
    client, _ = chat_client
    when = tomorrow(18)
    body = {"kind": "reminder", "title": "Study for the exam", "starts_at": when.isoformat()}
    r = client.post("/api/reminders", json=body)
    assert r.status_code == 201
    saved = r.json()
    assert saved["id"] and saved["title"] == "Study for the exam"
    assert [i["title"] for i in client.get("/api/reminders").json()] == ["Study for the exam"]


# --- The API checks everything again (task 158) -----------------------------------------------

@pytest.fixture
def api():
    state = {"user": ALICE, "store": MemoryReminderStore()}
    main.app.dependency_overrides[get_settings] = lambda: settings()
    main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id=state["user"], access_token="t")
    main.app.dependency_overrides[reminders_router.get_reminder_store] = lambda: state["store"]
    state["client"] = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


def event(start: datetime, end: datetime | None, title="Study group") -> dict:
    ends_at = end.isoformat() if end else None
    return {"kind": "event", "title": title, "starts_at": start.isoformat(), "ends_at": ends_at}


def test_events_are_listed_soonest_first(api):
    c = api["client"]
    c.post("/api/reminders", json=event(tomorrow(18), tomorrow(19), "Later"))
    c.post("/api/reminders", json=event(tomorrow(9), tomorrow(10), "Sooner"))
    assert [i["title"] for i in c.get("/api/reminders").json()] == ["Sooner", "Later"]


@pytest.mark.parametrize(
    "body, reason",
    [
        ({"kind": "reminder", "title": "x", "starts_at": "2020-01-01T10:00:00+02:00"}, "already passed"),
        ({"kind": "reminder", "title": "   ", "starts_at": tomorrow().isoformat()}, "must not be empty"),
        ({"kind": "reminder", "title": "x" * 201, "starts_at": tomorrow().isoformat()}, "at most 200"),
        ({"kind": "alarm", "title": "x", "starts_at": tomorrow().isoformat()}, "reminder"),
        ({"kind": "reminder", "title": "x", "starts_at": tomorrow(9).isoformat(), "ends_at": tomorrow(10).isoformat()},
         "no end time"),
        (event(tomorrow(10), tomorrow(9)), "end after it starts"),
        (event(tomorrow(1), tomorrow(1) + timedelta(hours=25)), "at most 24 hours"),
    ],
)
def test_invalid_items_are_refused_with_the_reason(api, body, reason):
    r = api["client"].post("/api/reminders", json=body)
    assert r.status_code == 422
    assert reason in r.text
    assert api["client"].get("/api/reminders").json() == []


def test_an_item_can_be_deleted_and_each_student_sees_only_their_own(api):
    c = api["client"]
    item = c.post("/api/reminders", json=event(tomorrow(18), None)).json()
    api["user"] = BOB
    assert c.get("/api/reminders").json() == []
    assert c.delete(f"/api/reminders/{item['id']}").status_code == 404  # not Bob's
    api["user"] = ALICE
    assert c.delete(f"/api/reminders/{item['id']}").status_code == 204
    assert c.get("/api/reminders").json() == []


def test_an_id_that_is_not_a_uuid_is_refused_before_the_database(api):
    class Watched(MemoryReminderStore):
        def delete(self, user_id, item_id):
            raise AssertionError("the database must not be asked")

    api["store"] = Watched()
    r = api["client"].delete("/api/reminders/not-a-uuid")
    assert r.status_code == 422


def test_a_database_failure_is_a_502(api):
    class Broken(MemoryReminderStore):
        def list(self, user_id):
            raise RuntimeError("down")

    api["store"] = Broken()
    assert api["client"].get("/api/reminders").status_code == 502
    assert api["client"].post("/api/reminders", json=event(tomorrow(18), None)).status_code == 502


def test_a_login_is_needed(api):
    main.app.dependency_overrides.pop(get_current_user)
    main.app.dependency_overrides[get_settings] = lambda: settings(
        supabase_url="https://p.supabase.co", supabase_key="anon"
    )
    assert api["client"].get("/api/reminders").status_code == 401
    assert api["client"].post("/api/reminders", json=event(tomorrow(18), None)).status_code == 401
