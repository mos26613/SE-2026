"""CORS policy and the rate limit on the whole API (User Story 1.3.3, AB#236).

The real app is used wherever possible. The lower limits (sync, sign-in, AI) are in test_rate_limit.py,
and which extensions CORS lets in is in test_transport.py.

Run:  python -m pytest tests/test_api_rate_limit.py -v
"""
import pytest
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import main, rate_limit
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.openapi_docs import add_security_responses, security_description
from app.rate_limit import RateLimitMiddleware, SlidingWindowLimiter
from app.transport import cors_options, trusted_origin

DASHBOARD = "http://localhost:5173"


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def make_settings(**values) -> Settings:
    base = {"supabase_url": "", "rate_limit_enabled": True, "cors_origins": DASHBOARD, "web_concurrency": 1}
    return Settings(_env_file=None, **{**base, **values})


@pytest.fixture
def clock(monkeypatch):
    """A fake clock in the limiter the real app uses."""
    fake = Clock()
    monkeypatch.setattr(rate_limit._limiter, "_clock", fake)
    rate_limit._limiter.clear()
    yield fake
    rate_limit._limiter.clear()


@pytest.fixture
def use(monkeypatch, clock):
    """use(api_rate_limit_per_minute=3) -> a client of the real app with these settings."""
    def start(ip="10.0.0.1", **values) -> TestClient:
        settings = make_settings(**values)
        monkeypatch.setattr(rate_limit, "get_settings", lambda: settings)  # the middleware reads settings this way
        main.app.dependency_overrides[get_settings] = lambda: settings
        return TestClient(main.app, client=(ip, 50000))

    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    yield start
    main.app.dependency_overrides.clear()


# --- 100 requests per minute (tasks AB#238, AB#239) ----------------------------------------------


def test_the_limit_is_100_per_minute_by_default(monkeypatch):
    monkeypatch.delenv("API_RATE_LIMIT_PER_MINUTE", raising=False)
    assert Settings(_env_file=None).api_rate_limit_per_minute == 100


def test_the_101st_request_in_a_minute_gets_429(use):
    client = use()
    assert [client.get("/api/tasks").status_code for _ in range(100)] == [200] * 100
    r = client.get("/api/tasks")
    assert r.status_code == 429
    assert r.headers["content-type"] == "application/json"
    assert r.headers["Retry-After"] == "60"
    assert r.headers["X-RateLimit-Limit"] == "100"
    assert r.headers["X-RateLimit-Remaining"] == "0"
    assert r.headers["X-RateLimit-Reset"] == "60"
    assert r.json() == {"detail": "Too many requests. Please wait 60 seconds and try again."}


def test_works_again_after_retry_after(use, clock):
    client = use(api_rate_limit_per_minute=2)
    client.get("/api/tasks")
    clock.now += 20
    client.get("/api/tasks")
    blocked = client.get("/api/tasks")
    assert (blocked.status_code, blocked.headers["Retry-After"]) == (429, "40")
    clock.now += 39
    assert client.get("/api/tasks").status_code == 429
    clock.now += 1
    assert client.get("/api/tasks").status_code == 200


def test_a_normal_answer_says_how_many_requests_are_left(use):
    client = use(api_rate_limit_per_minute=5)
    assert [client.get("/api/tasks").headers["X-RateLimit-Remaining"] for _ in range(3)] == ["4", "3", "2"]


def test_all_endpoints_count_together(use):
    client = use(api_rate_limit_per_minute=4)
    assert client.get("/").status_code == 200
    assert client.get("/api/dashboard").status_code == 200
    assert client.get("/api/tasks/summary").status_code == 200
    assert client.get("/api/no-such-endpoint").status_code == 404  # scanning for endpoints counts too
    for path in ("/", "/api/tasks", "/api/google/status", "/health/db", "/api/no-such-endpoint"):
        assert client.get(path).status_code == 429, path
    assert client.post("/api/auth/signup", json={}).status_code == 429
    assert client.patch("/api/tasks/1", json={}).status_code == 429


def test_the_docker_health_check_is_never_refused(use):
    client = use(api_rate_limit_per_minute=1)
    answers = [client.get("/health") for _ in range(5)]
    assert [r.status_code for r in answers] == [200] * 5
    assert "X-RateLimit-Limit" not in answers[0].headers
    assert client.get("/api/tasks").status_code == 200  # the health checks used up nothing


def test_each_ip_address_has_its_own_limit(use):
    first = use(ip="10.0.0.1", api_rate_limit_per_minute=1)
    second = use(ip="10.0.0.2", api_rate_limit_per_minute=1)
    assert first.get("/api/tasks").status_code == 200
    assert first.get("/api/tasks").status_code == 429
    assert second.get("/api/tasks").status_code == 200


def test_changing_the_token_or_a_forwarded_header_does_not_get_around_the_limit(use):
    client = use(api_rate_limit_per_minute=2)
    codes = [
        client.get("/api/tasks", headers={"Authorization": f"Bearer t{i}", "X-Forwarded-For": f"1.2.3.{i}"}).status_code
        for i in range(4)
    ]
    assert codes == [200, 200, 429, 429]


def test_a_refused_request_reaches_neither_the_login_check_nor_the_database(use, monkeypatch):
    client = use(api_rate_limit_per_minute=1)
    reads = []
    monkeypatch.setattr(main._memory_store, "list_tasks", lambda *a, **k: reads.append(1) or [])
    assert client.get("/api/tasks").status_code == 200
    assert client.get("/api/tasks").status_code == 429
    assert reads == [1]


def test_requests_without_a_login_count_too(use):
    client = use(api_rate_limit_per_minute=2, supabase_url="https://xyz.supabase.co")
    assert [client.get("/api/tasks").status_code for _ in range(3)] == [401, 401, 429]


def test_the_lower_sync_limit_still_applies_and_its_headers_win(use):
    client = use(api_rate_limit_per_minute=50, sync_rate_limit_per_minute=1)
    body = {"tasks": [{"moodle_id": "1", "title": "Homework"}]}
    ok = client.post("/api/tasks/sync", json=body)
    assert (ok.status_code, ok.headers["X-RateLimit-Limit"]) == (200, "1")
    over = client.post("/api/tasks/sync", json=body)
    assert (over.status_code, over.headers["X-RateLimit-Limit"]) == (429, "1")
    assert over.headers.get_list("X-RateLimit-Limit") == ["1"]  # not sent twice
    assert client.get("/api/tasks").status_code == 200  # only the sync is blocked


def test_a_streamed_download_works_and_carries_the_headers(use):
    r = use().get("/api/tasks/export?format=csv")
    assert r.status_code == 200
    assert r.headers["X-RateLimit-Limit"] == "100"
    assert "attachment" in r.headers["Content-Disposition"]


def test_can_be_switched_off(use):
    client = use(api_rate_limit_per_minute=1, rate_limit_enabled=False)
    answers = [client.get("/api/tasks") for _ in range(5)]
    assert [r.status_code for r in answers] == [200] * 5
    assert "X-RateLimit-Limit" not in answers[0].headers


def test_with_four_workers_each_allows_a_quarter(use):
    client = use(web_concurrency=4)
    assert [client.get("/api/tasks").status_code for _ in range(26)] == [200] * 25 + [429]


@pytest.mark.parametrize("bad", [0, -1])
def test_a_limit_below_1_fails_at_startup(bad):
    with pytest.raises(ValidationError):
        make_settings(api_rate_limit_per_minute=bad)


# --- CORS (task AB#237) --------------------------------------------------------------------------


def cors_client(**values) -> TestClient:
    """A small app with the CORS and rate-limit setup of main.py, independent of the local .env."""
    settings = make_settings(**values)
    [real] = [m for m in main.app.user_middleware if m.cls is CORSMiddleware]
    app = FastAPI()

    @app.get("/api/tasks")
    def tasks():
        return []

    app.add_middleware(
        RateLimitMiddleware, limiter=SlidingWindowLimiter(clock=Clock()), settings_provider=lambda: settings
    )
    app.add_middleware(CORSMiddleware, **{**real.kwargs, **cors_options(settings)})
    return TestClient(app)


def preflight(client, origin=DASHBOARD, method="GET", headers="authorization"):
    return client.options("/api/tasks", headers={
        "Origin": origin, "Access-Control-Request-Method": method, "Access-Control-Request-Headers": headers,
    })


@pytest.mark.parametrize("origin", [
    "https://evil.example",
    "http://localhost:5174",  # another port
    "https://localhost:5173",  # another scheme
    "http://localhost:5173.evil.example",
    "http://evil.example/http://localhost:5173",
    "null",
])
def test_an_unknown_origin_is_refused(origin):
    client = cors_client()
    r = preflight(client, origin)
    assert r.status_code == 400
    assert "access-control-allow-origin" not in r.headers
    assert "access-control-allow-origin" not in client.get("/api/tasks", headers={"Origin": origin}).headers


def test_the_dashboard_is_allowed_and_only_by_its_exact_name():
    r = preflight(cors_client())
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == DASHBOARD  # never "*"
    assert "access-control-allow-credentials" not in r.headers  # the token is a header: no cookies


@pytest.mark.parametrize("method", ["TRACE", "CONNECT"])
def test_methods_the_api_does_not_use_are_refused(method):
    assert preflight(cors_client(), method=method).status_code == 400


def test_headers_the_api_does_not_use_are_refused():
    assert preflight(cors_client(), headers="x-something-else").status_code == 400


def test_preflights_are_not_counted():
    client = cors_client(api_rate_limit_per_minute=1)
    assert [preflight(client).status_code for _ in range(5)] == [200] * 5
    assert client.get("/api/tasks").status_code == 200


def test_the_dashboard_can_read_a_429_and_its_headers():
    client = cors_client(api_rate_limit_per_minute=1)
    client.get("/api/tasks", headers={"Origin": DASHBOARD})
    r = client.get("/api/tasks", headers={"Origin": DASHBOARD})
    assert r.status_code == 429
    assert r.headers["access-control-allow-origin"] == DASHBOARD
    for name in ("Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"):
        assert name in r.headers["access-control-expose-headers"]


@pytest.mark.parametrize("bad", [
    "*",
    "https://*.example.com",
    "http://localhost:*",
    "null",
    "localhost:5173",  # no scheme
    "https://hub.example.com/app",  # a path: would never match
    "https://user@hub.example.com",
    "ftp://hub.example.com",
    "https://",
    "chrome-extension://*",
    f"{DASHBOARD},*",  # one bad entry among good ones
])
def test_an_origin_that_is_not_exact_fails_at_startup(bad):
    with pytest.raises(ValidationError):
        make_settings(cors_origins=bad)


def test_origins_are_written_the_way_browsers_send_them():
    extension = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
    settings = make_settings(cors_origins=f" HTTPS://Hub.Example.com/ , http://[::1]:3000,, {extension}")
    assert settings.cors_origin_list == ["https://hub.example.com", "http://[::1]:3000", extension]
    assert trusted_origin("http://127.0.0.1:5173") == "http://127.0.0.1:5173"


# --- the OpenAPI documentation (task AB#240) -----------------------------------------------------


@pytest.fixture(scope="module")
def schema():
    return TestClient(main.app).get("/openapi.json").json()


def operations(schema):
    return [(p, m, op) for p, ops in schema["paths"].items() for m, op in ops.items()]


def test_every_limited_endpoint_documents_429_with_its_headers(schema):
    for path, method, op in operations(schema):
        if path == "/health":
            assert "429" not in op["responses"]
            continue
        headers = op["responses"]["429"]["headers"]
        assert set(headers) == {"Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset"}, path


def test_every_endpoint_with_a_login_documents_401(schema):
    secured = [op for _, _, op in operations(schema) if op.get("security")]
    assert secured
    assert all("401" in op["responses"] for op in secured)
    assert "401" not in schema["paths"]["/"]["get"]["responses"]


def test_what_an_endpoint_already_documents_is_kept(schema):
    login = schema["paths"]["/api/auth/login"]["post"]["responses"]
    assert login["429"]["description"] == "Too many sign-in attempts"
    assert login["401"]["description"].startswith("Wrong email or password")


def test_the_description_lists_the_policies(schema):
    text = schema["info"]["description"]
    assert text.startswith("Receives Moodle assignments")
    for word in ("Security policies", "requests per minute", "429", "Retry-After", "CORS", "HTTPS", "Bearer"):
        assert word in text


def test_the_description_shows_the_configured_limit():
    assert "**70 requests per minute**" in security_description(make_settings(api_rate_limit_per_minute=70))


def test_adding_the_answers_twice_changes_nothing(schema):
    import copy

    assert add_security_responses(copy.deepcopy(schema)) == schema
