"""Tests for rate limiting of the sync endpoint (User Story 3.1.4, AB#381) and of sign-in (task 1.1.2.5, AB#577).
The limit on the whole API (US 1.3.3) is in test_api_rate_limit.py.

The limiter is tested with a fake clock (no sleeping), the two counters (per-IP middleware and the
per-student dependency) on a tiny app that has the same endpoint, and the real app once to see the sync
endpoint is really protected.

Run:  python -m pytest tests/test_rate_limit.py -v
"""
import pytest
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.testclient import TestClient

from app import main, rate_limit
from app.auth import CurrentUser, get_current_user
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.rate_limit import RateLimitMiddleware, SlidingWindowLimiter, limit_per_student
from app.routers.auth import InvalidCredentials, get_authenticator, get_registrar

SYNC = "/api/tasks/sync"


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


# --- the limiter ---------------------------------------------------------------

def test_requests_within_the_quota_are_allowed():
    limiter = SlidingWindowLimiter(clock=Clock())
    decisions = [limiter.hit("a", 3) for _ in range(3)]
    assert all(d.allowed for d in decisions)
    assert [d.remaining for d in decisions] == [2, 1, 0]


def test_request_over_the_quota_is_refused_with_a_wait_time():
    clock = Clock()
    limiter = SlidingWindowLimiter(clock=clock)
    for _ in range(3):
        limiter.hit("a", 3)
    clock.now += 20
    refused = limiter.hit("a", 3)
    assert not refused.allowed
    assert refused.remaining == 0
    assert refused.retry_after == 40  # the first hit leaves the 60 s window 40 s from now


def test_slot_frees_up_when_the_window_passes():
    clock = Clock()
    limiter = SlidingWindowLimiter(clock=clock)
    for _ in range(3):
        limiter.hit("a", 3)
    assert not limiter.hit("a", 3).allowed
    clock.now += 60
    assert limiter.hit("a", 3).allowed


def test_keys_are_counted_separately():
    limiter = SlidingWindowLimiter(clock=Clock())
    for _ in range(3):
        limiter.hit("a", 3)
    assert not limiter.hit("a", 3).allowed
    assert limiter.hit("b", 3).allowed


def test_refused_requests_do_not_extend_the_block():
    clock = Clock()
    limiter = SlidingWindowLimiter(clock=clock)
    limiter.hit("a", 1)
    for _ in range(50):
        clock.now += 1
        limiter.hit("a", 1)  # hammering while blocked
    clock.now += 10  # 60 s after the only accepted request
    assert limiter.hit("a", 1).allowed


def test_old_counters_are_swept(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(rate_limit, "MAX_TRACKED_KEYS", 5)
    limiter = SlidingWindowLimiter(clock=clock)
    for i in range(10):
        limiter.hit(f"k{i}", 1)
    clock.now += 120
    limiter.hit("new", 1)
    assert set(limiter._hits) == {"new"}


# --- the two counters on a tiny app -------------------------------------------------

def make_client(limit=3, ip_limit=60, enabled=True, clock=None, workers=1):
    settings = Settings(
        _env_file=None,
        rate_limit_enabled=enabled,
        sync_rate_limit_per_minute=limit,
        rate_limit_ip_per_minute=ip_limit,
        web_concurrency=workers,
    )
    limiter = SlidingWindowLimiter(clock=clock or Clock())
    # The per-student counter reads the shared limiter, so this app gets its own for the test.
    rate_limit._limiter = limiter
    app = FastAPI()
    app.add_middleware(RateLimitMiddleware, limiter=limiter, settings_provider=lambda: settings)
    app.dependency_overrides[get_settings] = lambda: settings

    def fake_login(x_student: str | None = Header(None), authorization: str | None = Header(None)):
        # The student is named by X-Student; the token (Authorization) may change freely.
        if not x_student:
            raise HTTPException(401, "Missing login")
        return CurrentUser(id=x_student, access_token=authorization or "")

    app.dependency_overrides[get_current_user] = fake_login

    @app.post(SYNC, dependencies=[Depends(limit_per_student)])
    def sync():
        return {"ok": True}

    @app.get(SYNC)
    def read_sync():
        return {"ok": True}

    @app.post("/api/chat", dependencies=[Depends(limit_per_student)])
    def chat():
        return {"ok": True}

    return TestClient(app)


@pytest.fixture(autouse=True)
def restore_limiter():
    original = rate_limit._limiter
    yield
    rate_limit._limiter = original


def student(name: str, token: str = "token") -> dict:
    return {"X-Student": name, "Authorization": f"Bearer {token}"}


def test_requests_within_the_quota_are_processed_without_throttling():
    client = make_client(limit=3)
    for _ in range(3):
        assert client.post(SYNC, headers=student("s1")).status_code == 200


def test_every_answer_carries_the_rate_limit_headers():
    client = make_client(limit=3)
    first = client.post(SYNC, headers=student("s1"))
    assert first.headers["X-RateLimit-Limit"] == "3"
    assert first.headers["X-RateLimit-Remaining"] == "2"
    assert int(first.headers["X-RateLimit-Reset"]) > 0
    assert client.post(SYNC, headers=student("s1")).headers["X-RateLimit-Remaining"] == "1"


def test_request_over_the_quota_gets_429_with_retry_after():
    client = make_client(limit=3)
    for _ in range(3):
        client.post(SYNC, headers=student("s1"))
    r = client.post(SYNC, headers=student("s1"))
    assert r.status_code == 429
    assert int(r.headers["Retry-After"]) >= 1
    assert r.headers["X-RateLimit-Limit"] == "3"
    assert r.headers["X-RateLimit-Remaining"] == "0"
    assert "Too many requests" in r.json()["detail"]


def test_works_again_after_the_wait():
    clock = Clock()
    client = make_client(limit=2, clock=clock)
    client.post(SYNC, headers=student("s1"))
    client.post(SYNC, headers=student("s1"))
    blocked = client.post(SYNC, headers=student("s1"))
    clock.now += int(blocked.headers["Retry-After"])
    assert client.post(SYNC, headers=student("s1")).status_code == 200


def test_each_student_has_their_own_quota():
    client = make_client(limit=2)
    for _ in range(2):
        client.post(SYNC, headers=student("student-1"))
    assert client.post(SYNC, headers=student("student-1")).status_code == 429
    assert client.post(SYNC, headers=student("student-2")).status_code == 200


def test_a_new_token_does_not_reset_the_students_quota():
    client = make_client(limit=2)
    client.post(SYNC, headers=student("s1", token="before-refresh"))
    client.post(SYNC, headers=student("s1", token="after-refresh"))
    assert client.post(SYNC, headers=student("s1", token="a-third-token")).status_code == 429


def test_an_endpoint_without_a_rule_is_not_limited():
    client = make_client(limit=1)
    # /api/chat has the dependency but no entry in RULES: it is not limited, only the sync endpoint is
    assert client.post(SYNC, headers=student("s1")).status_code == 200
    assert client.post("/api/chat", headers=student("s1")).status_code == 200
    assert client.post("/api/chat", headers=student("s1")).status_code == 200
    assert client.post(SYNC, headers=student("s1")).status_code == 429


def test_requests_without_a_valid_login_do_not_use_up_a_students_quota():
    client = make_client(limit=2)
    for _ in range(5):
        assert client.post(SYNC).status_code == 401  # no login: refused before the quota is counted
    assert client.post(SYNC, headers=student("s1")).status_code == 200
    assert client.post(SYNC, headers=student("s1")).status_code == 200


def test_changing_students_does_not_get_around_the_ip_ceiling():
    client = make_client(limit=3, ip_limit=5)
    codes = [client.post(SYNC, headers=student(f"made-up-{i}")).status_code for i in range(7)]
    assert codes == [200] * 5 + [429] * 2


def test_the_ip_ceiling_also_counts_requests_without_a_login():
    client = make_client(limit=3, ip_limit=3)
    assert [client.post(SYNC).status_code for _ in range(4)] == [401, 401, 401, 429]


def test_the_ip_ceiling_answer_has_retry_after_too():
    client = make_client(limit=3, ip_limit=1)
    client.post(SYNC, headers=student("s1"))
    r = client.post(SYNC, headers=student("s2"))
    assert r.status_code == 429
    assert int(r.headers["Retry-After"]) >= 1
    assert r.headers["X-RateLimit-Limit"] == "1"


def test_other_methods_are_not_counted():
    client = make_client(limit=1)
    for _ in range(5):
        assert client.get(SYNC, headers=student("s1")).status_code == 200
    assert client.post(SYNC, headers=student("s1")).status_code == 200  # still has its quota


def test_can_be_switched_off():
    client = make_client(limit=1, enabled=False)
    assert all(client.post(SYNC, headers=student("s1")).status_code == 200 for _ in range(5))
    assert "X-RateLimit-Limit" not in client.post(SYNC, headers=student("s1")).headers


# --- the real app ----------------------------------------------------------------

@pytest.fixture
def real_client(monkeypatch):
    settings = Settings(
        _env_file=None, supabase_url="", rate_limit_enabled=True,
        sync_rate_limit_per_minute=2, cors_origins="http://localhost:5173"
    )
    monkeypatch.setattr(rate_limit, "get_settings", lambda: settings)  # the middleware reads settings this way
    rate_limit._limiter.clear()
    main.app.dependency_overrides[get_settings] = lambda: settings
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()
    rate_limit._limiter.clear()


BODY = {"tasks": [{"moodle_id": "101", "title": "Homework 3"}]}


def test_the_real_sync_endpoint_is_limited_per_student(real_client):
    first = real_client.post(SYNC, json=BODY)
    assert first.status_code == 200
    assert first.headers["X-RateLimit-Remaining"] == "1"
    assert real_client.post(SYNC, json=BODY).status_code == 200
    third = real_client.post(SYNC, json=BODY)
    assert third.status_code == 429
    assert "Retry-After" in third.headers


def test_a_refused_request_does_not_reach_the_ai_or_the_database(real_client, monkeypatch):
    called = []
    monkeypatch.setattr(main.ai_filter, "classify_tasks", lambda tasks, settings: called.append(1) or {})
    for _ in range(2):
        real_client.post(SYNC, json=BODY)
    assert real_client.post(SYNC, json=BODY).status_code == 429
    assert len(called) == 2  # only the two accepted requests ran the AI filter


def test_the_429_answer_can_be_read_by_the_dashboard_and_the_extension(real_client):
    for _ in range(2):
        real_client.post(SYNC, json=BODY, headers={"Origin": "http://localhost:5173"})
    r = real_client.post(SYNC, json=BODY, headers={"Origin": "http://localhost:5173"})
    assert r.status_code == 429
    assert r.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "Retry-After" in r.headers["access-control-expose-headers"]


def test_reading_tasks_has_no_lower_limit_of_its_own(real_client):
    for _ in range(5):
        assert real_client.get("/api/tasks").status_code == 200


# --- sign-in: per IP, with its own lower limit (task 1.1.2.5, AB#577) ------------------------------

LOGIN = "/api/auth/login"
LOGIN_BODY = {"email": "student@example.com", "password": "Wrong-password1"}


def make_login_app(login_limit=2, ip_limit=60, enabled=True):
    settings = Settings(
        _env_file=None,
        rate_limit_enabled=enabled,
        rate_limit_ip_per_minute=ip_limit,
        login_rate_limit_ip_per_minute=login_limit,
    )
    limiter = SlidingWindowLimiter(clock=Clock())
    app = FastAPI()
    app.add_middleware(RateLimitMiddleware, limiter=limiter, settings_provider=lambda: settings)

    @app.post(LOGIN)
    def login():
        return {"ok": True}

    @app.post("/api/auth/refresh")
    def refresh():
        return {"ok": True}

    @app.post(SYNC)
    def sync():
        return {"ok": True}

    return app


def from_ip(app, ip: str) -> TestClient:
    return TestClient(app, client=(ip, 50000))


def test_sign_in_is_limited_per_ip_with_its_own_lower_limit():
    client = from_ip(make_login_app(login_limit=2), "10.0.0.1")
    assert client.post(LOGIN, json=LOGIN_BODY).status_code == 200
    assert client.post(LOGIN, json=LOGIN_BODY).status_code == 200
    r = client.post(LOGIN, json=LOGIN_BODY)
    assert r.status_code == 429
    assert r.headers["X-RateLimit-Limit"] == "2"
    assert int(r.headers["Retry-After"]) > 0
    assert "Too many requests" in r.json()["detail"]


def test_sign_in_attempts_from_another_ip_are_counted_separately():
    app = make_login_app(login_limit=1)
    assert from_ip(app, "10.0.0.1").post(LOGIN, json=LOGIN_BODY).status_code == 200
    assert from_ip(app, "10.0.0.1").post(LOGIN, json=LOGIN_BODY).status_code == 429
    assert from_ip(app, "10.0.0.2").post(LOGIN, json=LOGIN_BODY).status_code == 200


def test_sign_in_and_sync_have_separate_ip_counters():
    client = from_ip(make_login_app(login_limit=2, ip_limit=2), "10.0.0.1")
    for _ in range(2):
        client.post(LOGIN, json=LOGIN_BODY)
    assert client.post(LOGIN, json=LOGIN_BODY).status_code == 429
    # The sign-in attempts did not use up the sync endpoint's per-IP ceiling.
    assert client.post(SYNC).status_code == 200
    assert client.post(SYNC).status_code == 200


def test_token_refresh_has_no_lower_limit_of_its_own():
    client = from_ip(make_login_app(login_limit=1), "10.0.0.1")
    for _ in range(10):
        assert client.post("/api/auth/refresh").status_code == 200


def test_sign_in_limit_can_be_switched_off():
    client = from_ip(make_login_app(login_limit=1, enabled=False), "10.0.0.1")
    for _ in range(5):
        assert client.post(LOGIN, json=LOGIN_BODY).status_code == 200


def test_the_sign_in_limit_defaults_to_5_per_minute():
    assert Settings(_env_file=None).login_rate_limit_ip_per_minute == 5


class CountingAuthenticator:
    """Answers every sign-in with "wrong email or password" and counts the calls to Supabase."""

    def __init__(self) -> None:
        self.calls = 0

    def sign_in(self, email, password):
        self.calls += 1
        raise InvalidCredentials()

    def refresh(self, refresh_token):
        raise AssertionError("not used")


def test_wrong_passwords_count_and_a_blocked_attempt_never_reaches_supabase(monkeypatch):
    settings = Settings(_env_file=None, supabase_url="", rate_limit_enabled=True, login_rate_limit_ip_per_minute=3)
    monkeypatch.setattr(rate_limit, "get_settings", lambda: settings)  # the middleware reads settings this way
    rate_limit._limiter.clear()
    fake = CountingAuthenticator()
    main.app.dependency_overrides[get_authenticator] = lambda: fake
    try:
        client = TestClient(main.app)
        for _ in range(3):
            assert client.post(LOGIN, json=LOGIN_BODY).status_code == 401
        blocked = client.post(LOGIN, json=LOGIN_BODY)
        assert blocked.status_code == 429
        assert "Retry-After" in blocked.headers
        assert fake.calls == 3  # the fourth attempt was stopped before it reached Supabase Auth
    finally:
        main.app.dependency_overrides.pop(get_authenticator, None)
        rate_limit._limiter.clear()


# --- sign-up: per IP, so a script cannot use up Supabase's email limit (US 1.1.5, AB#580) -------

SIGNUP = "/api/auth/signup"


class CountingRegistrar:
    """Accepts every sign-up and counts the calls to Supabase."""

    def __init__(self) -> None:
        self.calls = 0

    def sign_up(self, email, password):
        self.calls += 1


def test_the_sign_up_limit_defaults_to_3_per_minute():
    assert Settings(_env_file=None).signup_rate_limit_ip_per_minute == 3


def test_sign_ups_are_limited_per_ip_and_a_blocked_one_never_reaches_supabase(monkeypatch):
    settings = Settings(_env_file=None, supabase_url="", rate_limit_enabled=True, signup_rate_limit_ip_per_minute=2)
    monkeypatch.setattr(rate_limit, "get_settings", lambda: settings)  # the middleware reads settings this way
    rate_limit._limiter.clear()
    fake = CountingRegistrar()
    main.app.dependency_overrides[get_registrar] = lambda: fake
    try:
        client = from_ip(main.app, "10.0.0.1")
        for n in range(2):
            body = {"email": f"new{n}@example.com", "password": "Secret123"}
            assert client.post(SIGNUP, json=body).status_code == 201
        blocked = client.post(SIGNUP, json={"email": "new2@example.com", "password": "Secret123"})
        assert blocked.status_code == 429
        assert int(blocked.headers["Retry-After"]) > 0
        assert "Too many requests" in blocked.json()["detail"]
        assert fake.calls == 2  # the third sign-up was stopped before Supabase sent an email

        # Another address is counted on its own, and sign-in keeps its own counter.
        assert from_ip(main.app, "10.0.0.2").post(
            SIGNUP, json={"email": "other@example.com", "password": "Secret123"}
        ).status_code == 201
        assert rate_limit._ip_limit("POST", LOGIN, settings) == settings.login_rate_limit_ip_per_minute
    finally:
        main.app.dependency_overrides.pop(get_registrar, None)
        rate_limit._limiter.clear()


def test_sign_up_limit_can_be_switched_off():
    settings = Settings(_env_file=None, rate_limit_enabled=False, signup_rate_limit_ip_per_minute=1)
    assert rate_limit._ip_limit("POST", SIGNUP, settings) is None


# --- several workers (US 1.2.4): each worker allows only its share ---------------------------


def test_each_worker_gets_its_share_of_a_limit():
    four = Settings(_env_file=None, web_concurrency=4)
    assert rate_limit.per_worker(5, four) == 1  # sign-in: 4 workers x 1 = 4, still <= 5
    assert rate_limit.per_worker(10, four) == 2
    assert rate_limit.per_worker(60, four) == 15
    assert rate_limit.per_worker(3, four) == 1  # never 0: every worker lets at least one request through
    assert rate_limit.per_worker(10, Settings(_env_file=None, web_concurrency=1)) == 10


def test_the_worker_count_comes_from_web_concurrency(monkeypatch):
    monkeypatch.setenv("WEB_CONCURRENCY", "4")
    assert Settings(_env_file=None).web_concurrency == 4


def test_with_four_workers_one_worker_allows_only_its_share_of_the_student_quota():
    client = make_client(limit=8, workers=4)  # 8 per minute in total -> 2 per worker
    assert [client.post(SYNC, headers=student("dana")).status_code for _ in range(3)] == [200, 200, 429]


def test_with_four_workers_the_sign_in_limit_stays_under_the_total():
    settings = Settings(_env_file=None, rate_limit_enabled=True, login_rate_limit_ip_per_minute=5, web_concurrency=4)
    assert rate_limit._ip_limit("POST", "/api/auth/login", settings) == 1
    assert 4 * rate_limit._ip_limit("POST", "/api/auth/login", settings) <= 5
