"""Supabase connection diagnostics (User Story 3.2.1, AB#387, task 3.2.1.4).

Supabase is replaced with httpx.MockTransport, so these tests need no internet and no keys.
The check against the real project is done by starting the server: the first log lines say
"Supabase connection OK" or why it failed, and GET /health/db checks again.
"""
import logging

import httpx
import pytest
from fastapi.testclient import TestClient

from app import db_health, main
from app.config import Settings, get_settings
from app.db_health import check_database

URL = "https://abc.supabase.co"


def settings(**overrides) -> Settings:
    values = {"supabase_url": URL, "supabase_key": "anon-key", "gemini_api_key": "", **overrides}
    return Settings(_env_file=None, **values)


def fake_supabase(handler):
    """An httpx client whose requests go to `handler` instead of the internet."""
    return httpx.Client(transport=httpx.MockTransport(handler))


def answers(status_code: int, seen: list | None = None):
    def handler(request: httpx.Request) -> httpx.Response:
        if seen is not None:
            seen.append(request)
        return httpx.Response(status_code, json={})

    return fake_supabase(handler)


def fails_with(exc: Exception):
    def handler(request: httpx.Request) -> httpx.Response:
        raise exc

    return fake_supabase(handler)


# --- check_database ----------------------------------------------------------


def test_connected_calls_auth_health_with_the_anon_key():
    seen = []
    result = check_database(settings(supabase_url=URL + "/"), answers(200, seen))
    assert result.status == "connected" and result.ok
    assert str(seen[0].url) == URL + "/auth/v1/health"  # no double slash from a trailing "/"
    assert seen[0].headers["apikey"] == "anon-key"
    assert "authorization" not in seen[0].headers  # no student login needed


def test_dev_mode_does_not_call_anything():
    def handler(request):
        raise AssertionError("dev mode must not call Supabase")

    result = check_database(settings(supabase_url=""), fake_supabase(handler))
    assert result.status == "not configured" and result.ok


def test_url_without_key_is_reported_without_calling():
    def handler(request):
        raise AssertionError("no key: nothing to check")

    result = check_database(settings(supabase_key=""), fake_supabase(handler))
    assert result.status == "rejected" and not result.ok
    assert "SUPABASE_KEY" in result.detail


@pytest.mark.parametrize("code", [401, 403])
def test_wrong_key_is_rejected_not_connected(code):
    result = check_database(settings(), answers(code))
    assert result.status == "rejected" and not result.ok
    assert result.http_status == code
    assert "SUPABASE_KEY" in result.detail


def test_wrong_url_path_is_rejected():
    result = check_database(settings(), answers(404))
    assert result.status == "rejected"
    assert "SUPABASE_URL" in result.detail


def test_supabase_down_is_unreachable():
    result = check_database(settings(), answers(503))
    assert result.status == "unreachable" and result.http_status == 503


def test_no_network_or_bad_host_is_unreachable():
    result = check_database(settings(), fails_with(httpx.ConnectError("Name or service not known")))
    assert result.status == "unreachable"
    assert "ConnectError" in result.detail


def test_ssl_problem_is_unreachable_with_the_reason():
    # What a network filter that replaces certificates looks like from Python.
    error = httpx.ConnectError("[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed")
    result = check_database(settings(), fails_with(error))
    assert result.status == "unreachable"
    assert "CERTIFICATE_VERIFY_FAILED" in result.detail


def test_timeout_is_unreachable():
    result = check_database(settings(), fails_with(httpx.ReadTimeout("timed out")))
    assert result.status == "unreachable"
    assert "seconds" in result.detail


def test_the_key_never_appears_in_the_result():
    result = check_database(settings(supabase_key="secret-anon-key"), answers(401))
    assert "secret-anon-key" not in str(result.as_dict())


# --- startup and endpoints ---------------------------------------------------


@pytest.fixture
def use_settings():
    def _use(s: Settings):
        main.app.dependency_overrides[get_settings] = lambda: s
        return s

    yield _use
    main.app.dependency_overrides.clear()


def test_startup_logs_the_check_and_health_shows_it(monkeypatch, caplog, use_settings):
    use_settings(settings())
    monkeypatch.setattr(main, "get_settings", lambda: settings())
    monkeypatch.setattr(
        db_health, "check_database", lambda s, client=None: db_health.DatabaseStatus("unreachable", "boom")
    )

    with caplog.at_level(logging.ERROR, logger="task-api"), TestClient(main.app) as client:  # runs startup
        body = client.get("/health").json()

    assert "Supabase connection FAILED on startup (unreachable): boom" in caplog.text
    # The server still starts and /health still answers 200, so Docker doesn't restart it in a loop.
    assert body["status"] == "ok"
    assert body["database"] == "unreachable"


def test_startup_logs_ok_when_connected(monkeypatch, caplog):
    monkeypatch.setattr(main, "get_settings", lambda: settings())
    monkeypatch.setattr(db_health, "check_database", lambda s, client=None: db_health.DatabaseStatus("connected"))
    with caplog.at_level(logging.INFO, logger="task-api"), TestClient(main.app):
        pass
    assert "Supabase connection OK (https://abc.supabase.co)" in caplog.text


def test_health_db_is_200_when_connected(monkeypatch, use_settings):
    use_settings(settings())
    monkeypatch.setattr(main, "check_database", lambda s: db_health.DatabaseStatus("connected", http_status=200))
    r = TestClient(main.app).get("/health/db")
    assert r.status_code == 200
    assert r.json() == {"status": "connected"}


def test_health_db_is_503_and_keeps_the_reason_in_the_log(monkeypatch, caplog, use_settings):
    use_settings(settings())
    monkeypatch.setattr(
        main, "check_database", lambda s: db_health.DatabaseStatus("rejected", "Supabase refused SUPABASE_KEY", 401)
    )
    with caplog.at_level(logging.ERROR, logger="task-api"):
        r = TestClient(main.app).get("/health/db")
    assert r.status_code == 503
    # Anyone can call /health/db, so the answer says only the status; the reason is in the server log.
    assert r.json()["detail"] == {"status": "rejected"}
    assert "Supabase refused SUPABASE_KEY" not in r.text
    assert "Supabase connection check FAILED (rejected): Supabase refused SUPABASE_KEY" in caplog.text


def test_missing_url_is_info_not_an_error(caplog):
    # Decision: no SUPABASE_URL means dev mode on purpose, so it is not logged as an error.
    with caplog.at_level(logging.INFO, logger="task-api"):
        db_health.log_startup_check(settings(supabase_url=""))
    assert [r.levelname for r in caplog.records] == ["INFO"]
    assert "Supabase not configured" in caplog.text


def test_health_db_in_dev_mode_is_200(use_settings):
    use_settings(settings(supabase_url=""))
    r = TestClient(main.app).get("/health/db")
    assert r.status_code == 200
    assert r.json()["status"] == "not configured"
