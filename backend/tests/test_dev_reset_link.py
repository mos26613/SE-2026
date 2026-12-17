"""GET /api/auth/dev/reset-link: in dev mode, the reset token the email would carry (no email is sent).

Used by the system test of "forgot password" (frontend/e2e/password-reset.e2e.js, Test Case for US 1.1.3).
It must not exist outside dev mode.
"""
import pytest
from fastapi.testclient import TestClient

from app import main
from app.config import Settings, get_settings
from app.routers import auth as auth_module
from app.routers.auth import MemoryRegistrar, MemoryResetter
from tests.test_password_reset import EMAIL, NEW_PASSWORD, Clock


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def resetter(monkeypatch, clock):
    registrar = MemoryRegistrar()
    registrar.emails.add(EMAIL)
    r = MemoryResetter(known_emails=lambda: registrar.emails, clock=clock)
    monkeypatch.setattr(auth_module, "_memory_resetter", r)
    return r


@pytest.fixture
def client(resetter):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="")
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def test_it_gives_the_token_of_the_email_that_was_requested(client, resetter):
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    r = client.get("/api/auth/dev/reset-link", params={"email": EMAIL.upper()})
    assert r.status_code == 200
    token = r.json()["access_token"]
    assert client.post(
        "/api/auth/reset-password-confirm", json={"access_token": token, "password": NEW_PASSWORD}
    ).status_code == 200


def test_the_newest_link_wins_and_a_used_one_is_gone(client, resetter, clock):
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    clock.now += 10
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    newest = client.get("/api/auth/dev/reset-link", params={"email": EMAIL}).json()["access_token"]
    assert resetter._tokens[newest][1] == max(expires for _, expires in resetter._tokens.values())
    client.post("/api/auth/reset-password-confirm", json={"access_token": newest, "password": NEW_PASSWORD})
    assert client.get("/api/auth/dev/reset-link", params={"email": EMAIL}).json()["access_token"] != newest


def test_nothing_for_an_email_without_a_request_or_an_expired_link(client, resetter, clock):
    assert client.get("/api/auth/dev/reset-link", params={"email": EMAIL}).status_code == 404
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    clock.now += 3601
    assert client.get("/api/auth/dev/reset-link", params={"email": EMAIL}).status_code == 404


def test_it_does_not_exist_outside_dev_mode(resetter):
    main.app.dependency_overrides[get_settings] = lambda: Settings(
        _env_file=None, supabase_url="https://project.supabase.co", supabase_key="anon"
    )
    try:
        r = TestClient(main.app).get("/api/auth/dev/reset-link", params={"email": EMAIL})
    finally:
        main.app.dependency_overrides.clear()
    assert r.status_code == 404
    assert "access_token" not in r.text
