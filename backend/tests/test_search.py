"""US 4.3.1 (AB#27): free-text task search, GET /api/tasks/search?q=...

Covers the edge cases of task AB#78: an empty search, special characters (including SQL and
full-text operators), Hebrew course names and titles, the length limit, signing in, and a database
that fails. The SQL function itself is in supabase/migrations/20261206120000_task_search.sql;
these tests run against MemoryStore, which applies the same rules (see app/search.py), and check
what SupabaseStore sends to Postgres.
"""
import httpx
import pytest
from fastapi.testclient import TestClient

from app import main
from app.auth import DEV_USER_ID
from app.config import Settings, get_settings
from app.db import MemoryStore, SupabaseStore
from app.db_retry import RetryingStore, RetryPolicy
from app.search import MAX_QUERY_CHARS, MAX_TERMS, matches, search_terms, title_rank

TASKS = [
    {"moodle_id": "calc-mid", "title": "Midterm exam", "course_name": "Calculus 1", "moodle_course_id": 1,
     "due_date": "2026-12-20T09:00:00+02:00", "description": "Chapters 1-4"},
    {"moodle_id": "algo-hw3", "title": "Homework 3", "course_name": "Algorithms", "moodle_course_id": 2,
     "due_date": "2026-12-10T23:59:00+02:00", "description": "Dynamic programming"},
    {"moodle_id": "algo-hw4", "title": "Homework 4", "course_name": "Algorithms", "moodle_course_id": 2,
     "due_date": "2026-12-17T23:59:00+02:00", "description": "Graphs, 50% of the grade"},
    {"moodle_id": "ds-exam", "title": "הבחינה בסוף הסמסטר", "course_name": "מבני נתונים", "moodle_course_id": 3,
     "due_date": "2027-01-15T09:00:00+02:00", "description": "חומר: עצים וגרפים"},
    {"moodle_id": "ds-ex2", "title": "תרגיל 2", "course_name": "מבני נתונים", "moodle_course_id": 3,
     "due_date": "2026-12-12T23:59:00+02:00", "description": "תור עדיפויות"},
    {"moodle_id": "phys-lab", "title": "Lab report", "course_name": "Physics", "moodle_course_id": 4,
     "due_date": None, "description": "Exam preparation sheet"},
]


@pytest.fixture
def client(monkeypatch):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    monkeypatch.setattr(main, "_memory_store", MemoryStore())  # fresh data for every test
    c = TestClient(main.app)
    r = c.post("/api/tasks/sync", json={"tasks": TASKS})
    assert r.status_code == 200, r.text
    yield c
    main.app.dependency_overrides.clear()


def ids(response):
    assert response.status_code == 200, response.text
    return [t["moodle_id"] for t in response.json()]


def search(client, q, **params):
    return client.get("/api/tasks/search", params={"q": q, **params})


# --- search_terms: what is searched for ---------------------------------------------------------


@pytest.mark.parametrize(
    "query, expected",
    [
        ("", []),
        ("   ", []),
        (None, []),
        ("Homework", ["homework"]),
        ("  homework   3 ", ["homework", "3"]),
        ("HOMEWORK homework", ["homework"]),  # repeated words count once
        ("מבני נתונים", ["מבני", "נתונים"]),
        ("בְּחִינָה", ["בחינה"]),  # niqqud is removed
        ("ﬠבודה", ["עבודה"]),  # a Hebrew presentation form becomes the usual letter
        ("Ｈｏｍｅｗｏｒｋ", ["homework"]),  # full-width letters
        ("hw_3", ["hw", "3"]),  # "_" separates words, it is not a LIKE wildcard
        ("50%", ["50"]),
        ("'; drop table tasks; --", ["drop", "table", "tasks"]),
        ("a & b | !c :* (d)", ["a", "b", "c", "d"]),  # full-text operators are dropped
        ("\\ % _ ' \" ; *", []),  # only special characters: nothing to search
        ("תרגיל\x00 2", ["תרגיל", "2"]),
    ],
)
def test_search_terms_keeps_only_letters_and_digits(query, expected):
    assert search_terms(query) == expected


def test_search_terms_uses_at_most_eight_words():
    assert search_terms(" ".join(f"w{i}" for i in range(20))) == [f"w{i}" for i in range(MAX_TERMS)]


def test_matches_needs_every_word_somewhere():
    assert matches(["home", "algo"], "Homework 3", None, "Algorithms")  # title + course name
    assert matches(["dynamic"], "Homework 3", "Dynamic programming", None)  # description
    assert not matches(["home", "physics"], "Homework 3", None, "Algorithms")
    assert matches(["בחינה"], "הבחינה בסוף הסמסטר", None, None)  # inside a word: ה + בחינה


def test_title_rank_prefers_every_word_in_the_title():
    assert title_rank(["exam"], "Midterm exam") == 1
    assert title_rank(["exam"], "Lab report") == 0


# --- The endpoint --------------------------------------------------------------------------------


def test_partial_words_find_tasks(client):
    assert ids(search(client, "home")) == ["algo-hw3", "algo-hw4"]  # soonest deadline first
    assert ids(search(client, "ework")) == ["algo-hw3", "algo-hw4"]  # the middle of a word
    assert ids(search(client, "algo")) == ["algo-hw3", "algo-hw4"]  # the course name


def test_every_word_must_match(client):
    assert ids(search(client, "homework 4")) == ["algo-hw4"]
    assert ids(search(client, "homework algorithms graphs")) == ["algo-hw4"]
    assert ids(search(client, "homework physics")) == []


def test_case_does_not_matter(client):
    assert ids(search(client, "MIDTERM")) == ids(search(client, "midterm")) == ["calc-mid"]


def test_title_matches_come_before_description_matches(client):
    # "exam" is in the title of calc-mid, and only in the description of phys-lab.
    assert ids(search(client, "exam")) == ["calc-mid", "phys-lab"]


def test_hebrew_title_and_course_name(client):
    assert ids(search(client, "בחינה")) == ["ds-exam"]  # "הבחינה": the ה prefix is part of the word
    assert ids(search(client, "מבני נתונים")) == ["ds-ex2", "ds-exam"]  # the course name, soonest first
    assert ids(search(client, "נתונים תרגיל")) == ["ds-ex2"]
    assert ids(search(client, "גרפים")) == ["ds-exam"]  # Hebrew description
    assert ids(search(client, "בְּחִינָה")) == ["ds-exam"]  # with niqqud


def test_mixed_hebrew_and_digits(client):
    assert ids(search(client, "תרגיל 2")) == ["ds-ex2"]


def test_empty_search_returns_nothing_without_reading_the_database(client, monkeypatch):
    def fail(*args, **kwargs):
        raise AssertionError("the database must not be asked")

    monkeypatch.setattr(main._memory_store, "search_tasks", fail)
    for q in ["", "   ", "%%%", "' \" \\ ;"]:
        assert ids(search(client, q)) == []
    assert ids(client.get("/api/tasks/search")) == []  # no q at all


@pytest.mark.parametrize("q", ["%", "_", "%_%", "\\", "*", "!", "(", ":*", "' \" ;"])
def test_wildcards_and_operators_alone_find_nothing(client, q):
    # A LIKE wildcard or a full-text operator is not a way to list every task.
    assert ids(search(client, q)) == []


@pytest.mark.parametrize("q", ["' OR 1=1 --", "'; delete from tasks; --", "x' UNION SELECT * FROM users --"])
def test_sql_fragments_are_only_words(client, q):
    assert len(ids(search(client, q))) < len(TASKS)
    assert len(client.get("/api/tasks").json()) == len(TASKS)  # nothing was deleted


def test_percent_sign_is_searched_as_text_not_as_a_wildcard(client):
    # "50%" -> the word "50": finds the task whose description says "50% of the grade" only.
    assert ids(search(client, "50%")) == ["algo-hw4"]


def test_the_search_text_has_a_length_limit(client):
    assert search(client, "a" * MAX_QUERY_CHARS).status_code == 200
    r = search(client, "a" * (MAX_QUERY_CHARS + 1))
    assert r.status_code == 422


def test_at_most_fifty_results(client):
    many = [{"moodle_id": f"t{i}", "title": f"Quiz {i}", "due_date": None} for i in range(60)]
    assert client.post("/api/tasks/sync", json={"tasks": many}).status_code == 200
    assert len(search(client, "quiz").json()) == 50


def test_tasks_marked_not_relevant_are_left_out_unless_asked(client):
    main._memory_store.update_task(DEV_USER_ID, "phys-lab", {"is_relevant": False})
    assert ids(search(client, "lab")) == []
    assert ids(search(client, "lab", include_filtered="true")) == ["phys-lab"]


def test_results_have_the_same_shape_as_the_task_list(client):
    found = search(client, "midterm").json()[0]
    listed = next(t for t in client.get("/api/tasks").json() if t["moodle_id"] == "calc-mid")
    assert found == listed
    assert found["course_name"] == "Calculus 1"


def test_another_students_tasks_are_never_found(client):
    other = "00000000-0000-0000-0000-00000000beef"
    main._memory_store.upsert(other, [{"moodle_id": "secret", "title": "Homework secret", "due_date": None}])
    assert "secret" not in ids(search(client, "homework"))


# --- Signing in and database failures ------------------------------------------------------------


@pytest.fixture
def real_mode_client(monkeypatch):
    settings = Settings(
        _env_file=None, supabase_url="https://example.supabase.co", supabase_key="anon-key", gemini_api_key=""
    )
    main.app.dependency_overrides[get_settings] = lambda: settings
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def test_signing_in_is_required(real_mode_client):
    r = real_mode_client.get("/api/tasks/search", params={"q": "homework"})
    assert r.status_code == 401


class FailingStore:
    def __init__(self, error):
        self.error = error
        self.calls = 0

    def search_tasks(self, *args):
        self.calls += 1
        raise self.error


def test_database_failure_answers_502_without_the_search_text_in_the_log(client, caplog):
    store = FailingStore(RuntimeError("relation tasks does not exist"))
    main.app.dependency_overrides[main.get_store] = lambda: store
    try:
        r = search(client, "secret homework")
    finally:
        del main.app.dependency_overrides[main.get_store]
    assert r.status_code == 502
    assert r.json() == {"detail": "Could not search tasks in the database"}
    # What the student searched for is not in the API's own log. (The test client's httpx log
    # line, which prints the request URL, is not part of the server.)
    api_lines = [r.getMessage() for r in caplog.records if r.name == "task-api"]
    assert api_lines and not any("secret" in line for line in api_lines)


def test_a_passing_database_error_is_retried():
    class Flaky:
        def __init__(self):
            self.calls = 0

        def search_tasks(self, user_id, terms, include_filtered, limit):
            self.calls += 1
            if self.calls == 1:
                raise httpx.ConnectTimeout("timed out")
            return []

    inner = Flaky()
    store = RetryingStore(inner, RetryPolicy(max_attempts=3, sleep=lambda s: None))
    assert store.search_tasks("u1", ["homework"], False, 50) == []
    assert inner.calls == 2


# --- What SupabaseStore sends to Postgres ---------------------------------------------------------


class Recorder:
    """Stands in for the Supabase client: records the calls and answers with canned rows."""

    def __init__(self, ranked, rows):
        self.log = []
        self._answers = {"rpc": ranked, "table": rows}

    def _query(self, kind):
        log, data = self.log, self._answers[kind]

        class Query:
            def __getattr__(self, name):
                def call(*args, **kwargs):
                    log.append((name, args, kwargs))
                    return self

                return call

            def execute(self):
                return type("Res", (), {"data": data})()

        return Query()

    def rpc(self, name, params):
        self.log.append(("rpc", (name, params), {}))
        return self._query("rpc")

    def table(self, name):
        self.log.append(("table", (name,), {}))
        return self._query("table")


def _store(client):
    store = SupabaseStore.__new__(SupabaseStore)
    store._table, store._courses, store._client = "tasks", "courses", client
    return store


def test_supabase_store_sends_the_words_as_a_parameter_and_keeps_the_rank_order():
    ranked = [{"moodle_id": "b", "rank": 1.2}, {"moodle_id": "a", "rank": 0.3}]
    rows = [
        {"moodle_id": "a", "title": "Homework A", "courses": {"name": "Algorithms"}},
        {"moodle_id": "b", "title": "Homework B", "courses": None},
    ]
    client = Recorder(ranked, rows)
    found = _store(client).search_tasks("u1", ["homework"], False, 50)

    assert ("rpc", ("search_tasks", {"p_terms": ["homework"], "p_include_filtered": False, "p_limit": 50}), {}) \
        in client.log
    assert ("eq", ("user_id", "u1"), {}) in client.log  # the second query stays on one student
    assert ("in_", ("moodle_id", ["b", "a"]), {}) in client.log
    assert [t.moodle_id for t in found] == ["b", "a"]  # rank order, not the order rows came back in
    assert found[1].course_name == "Algorithms"


def test_supabase_store_skips_the_second_query_when_nothing_matched():
    client = Recorder([], [])
    assert _store(client).search_tasks("u1", ["nothing"], False, 50) == []
    assert not any(entry[0] == "table" for entry in client.log)


def test_the_migration_defines_the_function_the_store_calls():
    from pathlib import Path

    migrations = Path(__file__).resolve().parents[2] / "supabase" / "migrations"
    sql = (migrations / "20261206120000_task_search.sql").read_text(encoding="utf-8")
    assert "create or replace function public.search_tasks(" in sql
    for parameter in ("p_terms text[]", "p_include_filtered boolean", "p_limit integer"):
        assert parameter in sql
    assert "returns table (moodle_id text, rank real)" in sql
    assert "security invoker" in sql and "auth.uid()" in sql
    assert "grant execute on function public.search_tasks(text[], boolean, integer) to authenticated" in sql
    assert "create extension if not exists pg_trgm" in sql
    assert "using gin (search_vector)" in sql


def test_the_trash_does_not_take_the_place_of_other_results(client):
    # Bug AB#656: tasks in the trash filled the limit, and nothing was left to show.
    assert client.patch("/api/tasks/algo-hw3", json={"status": "dismissed"}).status_code == 200
    found = main._memory_store.search_tasks(DEV_USER_ID, ["homework"], False, 1)
    assert [t.moodle_id for t in found] == ["algo-hw4"]


def test_the_newest_search_function_leaves_out_the_trash_before_the_limit():
    from pathlib import Path

    migrations = Path(__file__).resolve().parents[2] / "supabase" / "migrations"
    defining = [f for f in sorted(migrations.glob("*.sql")) if "function public.search_tasks(" in f.read_text("utf-8")]
    sql = defining[-1].read_text(encoding="utf-8")
    body, limit = sql.split("  limit ")[0], sql.split("  limit ")[1]
    assert "not t.hidden" in body and "'dismissed'" in body and limit
    assert "security invoker" in sql and "auth.uid()" in sql
