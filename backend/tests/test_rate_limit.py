"""Tests for rate limiting of the sync endpoint (User Story 3.1.4, AB#381).

The limiter is tested with a fake clock (no sleeping), the middleware on a tiny app that has the
same endpoint, and the real app once to see the sync endpoint is really protected.

Run:  python -m pytest tests/test_rate_limit.py -v
"""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import main, rate_limit
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.rate_limit import RateLimitMiddleware, SlidingWindowLimiter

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


# --- the middleware ------------------------------------------------------------

def make_client(limit=3, ip_limit=60, enabled=True, clock=None):
    settings = Settings(
        _env_file=None, rate_limit_enabled=enabled, sync_rate_limit_per_minute=limit, rate_limit_ip_per_minute=ip_limit
    )
    limiter = SlidingWindowLimiter(clock=clock or Clock())
    app = FastAPI()
    app.add_middleware(RateLimitMiddleware, limiter=limiter, settings_provider=lambda: settings)

    @app.post(SYNC)
    def sync():
        return {"ok": True}

    @app.get(SYNC)
    def read_sync():
        return {"ok": True}

    @app.post("/api/chat")
    def chat():
        return {"ok": True}

    return TestClient(app)


def bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def test_requests_within_the_quota_are_processed_without_throttling():
    client = make_client(limit=3)
    for _ in range(3):
        assert client.post(SYNC, headers=bearer("t1")).status_code == 200


def test_every_answer_carries_the_rate_limit_headers():
    client = make_client(limit=3)
    first = client.post(SYNC, headers=bearer("t1"))
    assert first.headers["X-RateLimit-Limit"] == "3"
    assert first.headers["X-RateLimit-Remaining"] == "2"
    assert int(first.headers["X-RateLimit-Reset"]) > 0
    assert client.post(SYNC, headers=bearer("t1")).headers["X-RateLimit-Remaining"] == "1"


def test_request_over_the_quota_gets_429_with_retry_after():
    client = make_client(limit=3)
    for _ in range(3):
        client.post(SYNC, headers=bearer("t1"))
    r = client.post(SYNC, headers=bearer("t1"))
    assert r.status_code == 429
    assert int(r.headers["Retry-After"]) >= 1
    assert r.headers["X-RateLimit-Limit"] == "3"
    assert r.headers["X-RateLimit-Remaining"] == "0"
    assert "Too many requests" in r.json()["detail"]


def test_works_again_after_the_wait():
    clock = Clock()
    client = make_client(limit=2, clock=clock)
    client.post(SYNC, headers=bearer("t1"))
    client.post(SYNC, headers=bearer("t1"))
    blocked = client.post(SYNC, headers=bearer("t1"))
    clock.now += int(blocked.headers["Retry-After"])
    assert client.post(SYNC, headers=bearer("t1")).status_code == 200


def test_each_student_has_their_own_quota():
    client = make_client(limit=2)
    for _ in range(2):
        client.post(SYNC, headers=bearer("student-1"))
    assert client.post(SYNC, headers=bearer("student-1")).status_code == 429
    assert client.post(SYNC, headers=bearer("student-2")).status_code == 200


def test_changing_tokens_does_not_get_around_the_ip_ceiling():
    client = make_client(limit=3, ip_limit=5)
    codes = [client.post(SYNC, headers=bearer(f"garbage-{i}")).status_code for i in range(7)]
    assert codes == [200] * 5 + [429] * 2


def test_without_a_token_the_ip_address_is_counted():
    client = make_client(limit=2)
    assert [client.post(SYNC).status_code for _ in range(3)] == [200, 200, 429]


def test_other_methods_and_endpoints_are_not_counted():
    client = make_client(limit=1)
    for _ in range(5):
        assert client.get(SYNC, headers=bearer("t1")).status_code == 200
        assert client.post("/api/chat", headers=bearer("t1")).status_code == 200
    assert client.post(SYNC, headers=bearer("t1")).status_code == 200  # still has its quota


def test_can_be_switched_off():
    client = make_client(limit=1, enabled=False)
    assert all(client.post(SYNC, headers=bearer("t1")).status_code == 200 for _ in range(5))
    assert "X-RateLimit-Limit" not in client.post(SYNC, headers=bearer("t1")).headers


# --- the real app ----------------------------------------------------------------

@pytest.fixture
def real_client(monkeypatch):
    settings = Settings(
        _env_file=None, supabase_url="", rate_limit_enabled=True, sync_rate_limit_per_minute=2, cors_origins="http://localhost:5173"
    )
    monkeypatch.setattr(rate_limit, "get_settings", lambda: settings)
    rate_limit._limiter.clear()
    main.app.dependency_overrides[get_settings] = lambda: settings
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()
    rate_limit._limiter.clear()


BODY = {"tasks": [{"moodle_id": "101", "title": "Homework 3"}]}


def test_the_real_sync_endpoint_is_limited(real_client):
    assert real_client.post(SYNC, json=BODY).status_code == 200
    assert real_client.post(SYNC, json=BODY).status_code == 200
    third = real_client.post(SYNC, json=BODY)
    assert third.status_code == 429
    assert "Retry-After" in third.headers


def test_the_429_answer_can_be_read_by_the_dashboard_and_the_extension(real_client):
    for _ in range(2):
        real_client.post(SYNC, json=BODY, headers={"Origin": "http://localhost:5173"})
    r = real_client.post(SYNC, json=BODY, headers={"Origin": "http://localhost:5173"})
    assert r.status_code == 429
    assert r.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "Retry-After" in r.headers["access-control-expose-headers"]


def test_reading_tasks_is_not_limited(real_client):
    for _ in range(5):
        assert real_client.get("/api/tasks").status_code == 200
