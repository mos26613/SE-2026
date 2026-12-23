"""Secure transport (US 2.4.4, AB#485): HTTPS only with HSTS, and CORS for our own extension only.

Each test builds a small app with the same middleware as app/main.py and its own Settings, so the
result does not depend on the .env of whoever runs the tests.
"""
import pytest
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import main
from app.config import Settings
from app.transport import ANY_EXTENSION_REGEX, CORS_METHODS, HttpsOnlyMiddleware, cors_options, extension_origin

OUR_ID = "abcdefghijklmnopabcdefghijklmnop"
OTHER_ID = "ponmlkjihgfedcbaponmlkjihgfedcba"
OUR_EXTENSION = f"chrome-extension://{OUR_ID}"
OTHER_EXTENSION = f"chrome-extension://{OTHER_ID}"
DASHBOARD = "http://localhost:5173"
PRODUCTION = "https://xyz.supabase.co"


def settings(**values) -> Settings:
    base = {"supabase_url": "", "cors_origins": DASHBOARD, "extension_origins": "", "enforce_https": False}
    return Settings(_env_file=None, **{**base, **values})


def make_client(s: Settings, host: str = "api.example.com") -> TestClient:
    app = FastAPI()

    @app.post("/api/tasks/sync")
    def sync():
        return {"ok": True}

    @app.get("/health")
    def health():
        return {"status": "ok"}

    app.add_middleware(HttpsOnlyMiddleware, settings_provider=lambda: s)
    app.add_middleware(
        CORSMiddleware,
        **cors_options(s),
        allow_methods=CORS_METHODS,
        allow_headers=["Authorization", "Content-Type"],
    )
    return TestClient(app, base_url=f"http://{host}")


def preflight(client: TestClient, origin: str):
    return client.options(
        "/api/tasks/sync",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )


# --- CORS (Task 2.4.4.3) -------------------------------------------------------------------------


def test_preflight_from_our_extension_is_allowed():
    client = make_client(settings(supabase_url=PRODUCTION, extension_origins=OUR_ID))
    r = preflight(client, OUR_EXTENSION)
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == OUR_EXTENSION
    assert "authorization" in r.headers["access-control-allow-headers"].lower()
    assert "POST" in r.headers["access-control-allow-methods"]


def test_the_dashboard_may_use_every_method_of_the_api():
    # Bug AB#643: PUT and DELETE were missing, so the browser blocked saving the semester dates and
    # deleting a reminder. Asked on the real app, for every method that one of its routes has.
    used = {method.upper() for path in main.app.openapi()["paths"].values() for method in path}
    assert {"PUT", "DELETE"} <= used
    client = TestClient(main.app)
    origin = main.get_settings().cors_origin_list[0]
    for method in used:
        r = client.options("/api/semester", headers={"Origin": origin, "Access-Control-Request-Method": method})
        assert r.status_code == 200, f"{method}: {r.text}"


def test_preflight_from_another_extension_is_refused():
    client = make_client(settings(supabase_url=PRODUCTION, extension_origins=OUR_ID))
    r = preflight(client, OTHER_EXTENSION)
    assert r.status_code == 400
    assert "access-control-allow-origin" not in r.headers


def test_a_request_from_another_extension_gets_no_cors_header():
    client = make_client(settings(supabase_url=PRODUCTION, extension_origins=OUR_ID))
    r = client.post("/api/tasks/sync", headers={"Origin": OTHER_EXTENSION})
    assert "access-control-allow-origin" not in r.headers  # the browser hides the answer


def test_the_dashboard_still_passes_preflight():
    client = make_client(settings(supabase_url=PRODUCTION, extension_origins=OUR_ID))
    r = preflight(client, DASHBOARD)
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == DASHBOARD


def test_production_without_extension_ids_allows_no_extension():
    s = settings(supabase_url=PRODUCTION)
    assert cors_options(s)["allow_origin_regex"] is None
    assert preflight(make_client(s), OUR_EXTENSION).status_code == 400


def test_dev_mode_without_ids_allows_any_extension_for_load_unpacked():
    s = settings()
    assert cors_options(s)["allow_origin_regex"] == ANY_EXTENSION_REGEX
    assert preflight(make_client(s), OTHER_EXTENSION).status_code == 200
    # ...but only real extension origins, not a web page that merely mentions one.
    assert preflight(make_client(s), "https://evil.example/chrome-extension://x").status_code == 400


def test_configured_ids_win_over_dev_mode():
    s = settings(extension_origins=OUR_ID)
    assert cors_options(s) == {"allow_origins": [DASHBOARD, OUR_EXTENSION], "allow_origin_regex": None}


def test_extension_ids_accept_both_spellings():
    s = settings(extension_origins=f" {OUR_ID} , {OTHER_EXTENSION}/ ")
    assert s.extension_origin_list == [OUR_EXTENSION, OTHER_EXTENSION]


@pytest.mark.parametrize("bad", ["abc", "chrome-extension://*", OUR_ID.upper(), "https://example.com", OUR_ID + "q"])
def test_a_mistyped_extension_id_fails_at_startup(bad):
    with pytest.raises(ValidationError):
        settings(extension_origins=bad)
    with pytest.raises(ValueError):
        extension_origin(bad)


def test_the_real_app_no_longer_allows_every_extension():
    from starlette.middleware.cors import CORSMiddleware as StarletteCORS

    [cors] = [m for m in main.app.user_middleware if m.cls is StarletteCORS]
    assert cors.kwargs["allow_origin_regex"] in (None, ANY_EXTENSION_REGEX)
    assert cors.kwargs["allow_origin_regex"] != r"chrome-extension://.*"


# --- HTTPS only (Task 2.4.4.1) -------------------------------------------------------------------


def test_plain_http_is_refused_when_https_is_enforced():
    client = make_client(settings(enforce_https=True))
    r = client.post("/api/tasks/sync", json={})
    assert r.status_code == 403
    assert r.json() == {"detail": "HTTPS is required"}
    assert "strict-transport-security" not in r.headers


def test_https_behind_the_proxy_passes_and_gets_hsts():
    client = make_client(settings(enforce_https=True, hsts_max_age_seconds=600))
    r = client.post("/api/tasks/sync", json={}, headers={"X-Forwarded-Proto": "https"})
    assert r.status_code == 200
    assert r.headers["strict-transport-security"] == "max-age=600; includeSubDomains"


def test_direct_https_passes():
    s = settings(enforce_https=True)
    app_client = make_client(s)
    client = TestClient(app_client.app, base_url="https://api.example.com")
    r = client.get("/health")
    assert r.status_code == 200
    assert r.headers["strict-transport-security"].startswith("max-age=31536000")


def test_the_proxy_saying_http_is_refused_even_on_an_https_socket():
    s = settings(enforce_https=True)
    client = TestClient(make_client(s).app, base_url="https://api.example.com")
    assert client.get("/health", headers={"X-Forwarded-Proto": "http"}).status_code == 403


@pytest.mark.parametrize("host", ["localhost:8000", "127.0.0.1:8000", "[::1]:8000"])
def test_the_docker_health_check_over_plain_http_is_answered(host):
    # backend/Dockerfile: HEALTHCHECK calls http://localhost:8000/health, straight to the app.
    client = make_client(settings(enforce_https=True), host=host)
    r = client.get("/health")
    assert r.status_code == 200
    assert "strict-transport-security" not in r.headers


@pytest.mark.parametrize("host", ["localhost:8000", "127.0.0.1:8000", "localhost"])
def test_host_localhost_behind_a_proxy_is_still_refused_over_http(host):
    # Review of PR #81: nginx with `proxy_pass http://localhost:8000` sends Host: localhost:8000 on
    # every request. The Host header must not switch the HTTPS check off.
    client = make_client(settings(enforce_https=True), host=host)
    r = client.post("/api/tasks/sync", json={}, headers={"X-Forwarded-Proto": "http"})
    assert r.status_code == 403
    assert r.json() == {"detail": "HTTPS is required"}


def test_host_localhost_behind_a_proxy_over_https_gets_hsts():
    client = make_client(settings(enforce_https=True), host="localhost:8000")
    r = client.post("/api/tasks/sync", json={}, headers={"X-Forwarded-Proto": "https"})
    assert r.status_code == 200
    assert r.headers["strict-transport-security"].startswith("max-age=")


def test_only_the_health_check_is_answered_over_plain_http_without_a_proxy():
    client = make_client(settings(enforce_https=True), host="localhost:8000")
    assert client.post("/api/tasks/sync", json={}).status_code == 403  # not a health check
    assert client.get("/health/db").status_code == 403  # only /health itself
    assert client.get("/health", headers={"X-Forwarded-Proto": "http"}).status_code == 403  # via the proxy


def test_off_by_default_nothing_changes():
    assert Settings(_env_file=None).enforce_https is False
    r = make_client(settings()).get("/health")
    assert r.status_code == 200
    assert "strict-transport-security" not in r.headers


def test_the_refusal_still_carries_cors_headers_so_the_dashboard_can_read_it():
    client = make_client(settings(enforce_https=True))
    r = client.post("/api/tasks/sync", json={}, headers={"Origin": DASHBOARD})
    assert r.status_code == 403
    assert r.headers["access-control-allow-origin"] == DASHBOARD
