"""Tests for database timeouts and retries (User Story 3.2.3, AB#397).

Network failures are simulated in three layers, none of which needs the internet:
- RetryPolicy with a fake sleep: which errors are retried, how many times, how long it waits.
- SupabaseStore against a fake network (httpx.MockTransport): real postgrest-py requests that time
  out or lose the connection, then recover, so the timeouts and the retry layering are checked too.
- The API with a store that fails and recovers: what the extension and the dashboard get back.

Run:  python -m pytest tests/test_db_retry.py -v
"""
import logging

import httpx
import pytest
from fastapi.testclient import TestClient
from postgrest.exceptions import APIError

from app import main
from app.config import Settings, get_settings
from app.db import MemoryStore, SupabaseStore
from app.db_retry import RetryingStore, RetryPolicy, describe, is_transient

SETTINGS = Settings(_env_file=None, supabase_url="https://project.supabase.co", supabase_key="anon-key")


class FakeSleep:
    def __init__(self) -> None:
        self.waits: list[float] = []

    def __call__(self, seconds: float) -> None:
        self.waits.append(seconds)


def policy(attempts=3, sleep=None):
    # jitter=0 makes the delays exact: 0.5, 1.0, 2.0, ...
    return RetryPolicy(
        max_attempts=attempts, base_delay=0.5, max_delay=4.0, sleep=sleep or FakeSleep(), jitter=lambda: 0
    )


def api_error(code: str) -> APIError:
    return APIError({"message": "error", "code": code, "hint": None, "details": None})


def failing(errors: list[Exception], result="ok"):
    """A call that raises the given errors one by one, then returns `result`."""
    calls = []

    def call():
        calls.append(1)
        if len(calls) <= len(errors):
            raise errors[len(calls) - 1]
        return result

    return call, calls


# --- Which errors are transient ---


@pytest.mark.parametrize(
    "error",
    [
        httpx.ConnectError("connection refused"),
        httpx.ConnectTimeout("connect timed out"),
        httpx.ReadTimeout("read timed out"),
        httpx.PoolTimeout("no free connection"),
        httpx.ReadError("connection reset"),
        httpx.RemoteProtocolError("server disconnected"),
        api_error("PGRST000"),  # PostgREST could not connect to the database
        api_error("PGRST003"),  # timed out waiting for a pooled connection
        api_error("08006"),  # connection failure
        api_error("53300"),  # too many connections
        api_error("57P01"),  # the database is restarting
        api_error("40001"),  # serialization failure
        api_error("503"),  # the gateway in front of PostgREST
        api_error("504"),
    ],
)
def test_transient_errors(error):
    assert is_transient(error)


@pytest.mark.parametrize(
    "error",
    [
        api_error("42501"),  # permission denied (RLS)
        api_error("PGRST301"),  # the login token expired: retrying cannot help
        api_error("23505"),  # unique violation
        api_error("22P02"),  # invalid input
        api_error("400"),
        ValueError("a bug in our code"),
    ],
)
def test_permanent_errors(error):
    assert not is_transient(error)


def test_describe_shows_the_type_and_code_only():
    assert describe(api_error("PGRST000")) == "APIError [PGRST000]: error"
    assert describe(httpx.ReadTimeout("timed out")) == "ReadTimeout: timed out"


# --- RetryPolicy: how many times and how long ---


def test_recovers_after_transient_failures_with_exponential_backoff(caplog):
    sleep = FakeSleep()
    call, calls = failing([httpx.ConnectError("down"), httpx.ReadTimeout("slow")])
    with caplog.at_level(logging.WARNING, logger="task-api"):
        assert policy(attempts=3, sleep=sleep).run("read of saved tasks", call) == "ok"
    assert len(calls) == 3
    assert sleep.waits == [0.5, 1.0]
    warnings = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert warnings == [
        "Database read of saved tasks failed (attempt 1 of 3), retrying in 0.5 s: ConnectError: down",
        "Database read of saved tasks failed (attempt 2 of 3), retrying in 1.0 s: ReadTimeout: slow",
    ]


def test_gives_up_after_the_configured_attempts_and_logs_an_error(caplog):
    sleep = FakeSleep()
    error = api_error("PGRST000")
    call, calls = failing([error] * 10)
    with caplog.at_level(logging.WARNING, logger="task-api"), pytest.raises(APIError) as raised:
        policy(attempts=4, sleep=sleep).run("save of tasks", call)
    assert raised.value is error  # the original error, so the endpoints answer as before
    assert len(calls) == 4
    assert sleep.waits == [0.5, 1.0, 2.0]
    errors = [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR]
    assert errors == ["Database save of tasks failed after 4 attempts, giving up: APIError [PGRST000]: error"]


def test_permanent_error_fails_at_once():
    sleep = FakeSleep()
    call, calls = failing([api_error("42501")])
    with pytest.raises(APIError):
        policy(sleep=sleep).run("list of tasks", call)
    assert len(calls) == 1
    assert sleep.waits == []


def test_delay_is_capped_and_jitter_adds_at_most_ten_percent():
    p = RetryPolicy(base_delay=0.5, max_delay=4.0, jitter=lambda: 1.0)
    assert [p.delay(n) for n in (1, 2, 3, 4, 5, 6)] == pytest.approx([0.55, 1.1, 2.2, 4.4, 4.4, 4.4])


def test_one_attempt_means_no_retry():
    call, calls = failing([httpx.ConnectError("down")])
    with pytest.raises(httpx.ConnectError):
        policy(attempts=1).run("read", call)
    assert len(calls) == 1


def test_policy_reads_the_settings():
    p = RetryPolicy.from_settings(
        Settings(_env_file=None, db_max_attempts=5, db_retry_base_delay_seconds=1, db_retry_max_delay_seconds=8)
    )
    assert (p.max_attempts, p.base_delay, p.max_delay) == (5, 1, 8)


# --- SupabaseStore against a fake network ---


class FlakyNetwork:
    """Fails the first `failures` requests with `error`, then answers like PostgREST."""

    def __init__(self, failures: int, error: type[Exception] = httpx.ConnectError, body=None) -> None:
        self.failures = failures
        self.error = error
        self.body = body if body is not None else []
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if len(self.requests) <= self.failures:
            raise self.error("simulated network failure", request=request)
        return httpx.Response(200, json=self.body)


def supabase_store(network: FlakyNetwork, attempts=3):
    http = httpx.Client(transport=httpx.MockTransport(network))
    return RetryingStore(SupabaseStore(SETTINGS, "student-token", http_client=http), policy(attempts=attempts))


def test_supabase_read_recovers_after_network_drops():
    network = FlakyNetwork(failures=2, body=[{"moodle_id": "m1", "title": "HW 1", "courses": {"name": "Algebra"}}])
    found = supabase_store(network).existing_tasks("user-1", ["m1"])
    assert found["m1"]["course_name"] == "Algebra"
    # Exactly 3 requests: postgrest-py's own retry is off, so the two layers do not multiply.
    assert len(network.requests) == 3


@pytest.mark.parametrize("error", [httpx.ReadTimeout, httpx.ConnectTimeout])
def test_supabase_timeouts_are_retried(error):
    network = FlakyNetwork(failures=1, error=error)
    assert supabase_store(network).list_tasks("user-1", include_filtered=True) == []
    assert len(network.requests) == 2


def test_supabase_writes_are_retried_too():
    network = FlakyNetwork(failures=1)
    supabase_store(network).upsert("user-1", [{"moodle_id": "m1", "title": "HW 1"}])
    assert [r.method for r in network.requests] == ["POST", "POST"]  # the same upsert, sent again


def test_supabase_store_gives_up_when_the_database_stays_down():
    network = FlakyNetwork(failures=99)
    with pytest.raises(httpx.ConnectError):
        supabase_store(network, attempts=3).list_tasks("user-1", include_filtered=False)
    assert len(network.requests) == 3


def test_supabase_store_sets_our_timeouts_and_turns_off_the_builtin_retry():
    store = SupabaseStore(
        Settings(_env_file=None, supabase_url="https://p.supabase.co", supabase_key="k", db_timeout_seconds=7,
                 db_connect_timeout_seconds=3),
        "token",
    )
    postgrest = store._client
    # The timeouts live on the shared connection pool (US 1.2.4) instead of postgrest's 120 s.
    assert postgrest.session.timeout == httpx.Timeout(7, connect=3)
    assert postgrest.retry_enabled is False


# --- The API: what the extension and the dashboard get ---


class FlakyStore(MemoryStore):
    """A MemoryStore whose calls fail with `error` `failures` times before working."""

    def __init__(self, failures: int, error: Exception) -> None:
        super().__init__()
        self.failures = failures
        self.error = error
        self.calls = 0

    def _maybe_fail(self):
        self.calls += 1
        if self.calls <= self.failures:
            raise self.error

    def existing_tasks(self, user_id, moodle_ids):
        self._maybe_fail()
        return super().existing_tasks(user_id, moodle_ids)

    def upsert(self, user_id, rows):
        self._maybe_fail()
        return super().upsert(user_id, rows)

    def list_tasks(self, user_id, include_filtered, **date_range):
        self._maybe_fail()
        return super().list_tasks(user_id, include_filtered, **date_range)


@pytest.fixture
def api():
    def install(store):
        # Dev-mode settings, so no login token is needed and a developer's .env does not change the test.
        main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="")
        main.app.dependency_overrides[main.get_store] = lambda: RetryingStore(store, policy())
        return TestClient(main.app)

    yield install
    main.app.dependency_overrides.pop(main.get_store, None)
    main.app.dependency_overrides.pop(get_settings, None)


def test_sync_succeeds_when_the_database_recovers_during_retries(api, monkeypatch):
    monkeypatch.setattr(main.ai_filter, "classify_tasks", lambda tasks, settings: {})
    store = FlakyStore(failures=2, error=httpx.ConnectError("down"))
    r = api(store).post("/api/tasks/sync", json={"tasks": [{"moodle_id": "m1", "title": "HW 1"}]})
    assert r.status_code == 200
    assert r.json()["created"] == 1
    assert [t.title for t in store.list_tasks("00000000-0000-0000-0000-000000000001", True)] == ["HW 1"]


def test_database_that_stays_down_gives_a_clear_error_and_a_log(api, caplog):
    store = FlakyStore(failures=99, error=api_error("PGRST000"))
    with caplog.at_level(logging.ERROR, logger="task-api"):
        r = api(store).get("/api/tasks")
    assert r.status_code == 502
    assert r.json() == {"detail": "Could not read tasks from the database"}
    assert store.calls == 3
    assert "Database list of tasks failed after 3 attempts, giving up: APIError [PGRST000]" in caplog.text


def test_permanent_database_error_is_not_retried_by_the_api(api):
    store = FlakyStore(failures=99, error=api_error("42501"))
    assert api(store).get("/api/tasks").status_code == 502
    assert store.calls == 1


def test_get_store_wraps_supabase_with_retries():
    from app.auth import CurrentUser

    store = main.get_store(CurrentUser(id="u", access_token="t"), SETTINGS)
    # The notes are encrypted outside the retries (US 3.4.3), so a retry re-sends the same ciphertext.
    retrying = store._store
    assert isinstance(retrying, RetryingStore)
    assert isinstance(retrying._store, SupabaseStore)
