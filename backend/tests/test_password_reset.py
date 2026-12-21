"""Tests for password reset (User Story 1.1.3, AB#189).

HTTP tests use the in-memory resetter. The Supabase rules (redirect link, expired token,
global sign-out) are tested against a fake network, so no internet is needed.
Token expiry is tested with a fake clock.

Run:  python -m pytest tests/test_password_reset.py -v
"""
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main
from app.config import Settings, get_settings
from app.routers import auth as auth_module
from app.routers.auth import (
    INVALID_RESET_LINK_MESSAGE,
    PASSWORD_RULES,
    RESET_DONE_NOT_SIGNED_OUT_MESSAGE,
    RESET_REQUEST_MESSAGE,
    SAME_PASSWORD_MESSAGE,
    InvalidResetToken,
    MemoryRegistrar,
    MemoryResetter,
    SamePassword,
    SignupRejected,
    SupabaseResetter,
)

EMAIL = "student@example.com"
NEW_PASSWORD = "NewSecret456"


class Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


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


def only_token(resetter: MemoryResetter) -> str:
    assert len(resetter._tokens) == 1
    return next(iter(resetter._tokens))


# --- request -----------------------------------------------------------------

def test_registered_email_gets_a_token(client, resetter):
    r = client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    assert r.status_code == 200
    assert r.json()["message"] == RESET_REQUEST_MESSAGE
    assert len(resetter._tokens) == 1


def test_unknown_email_gets_the_same_answer_and_no_token(client, resetter):
    known = client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    unknown = client.post("/api/auth/reset-password-request", json={"email": "nobody@example.com"})
    assert unknown.status_code == known.status_code == 200
    assert unknown.json() == known.json()  # nothing reveals whether the account exists
    assert len(resetter._tokens) == 1  # only the registered email got one


def test_email_is_matched_in_lowercase(client, resetter):
    client.post("/api/auth/reset-password-request", json={"email": "Student@Example.COM"})
    assert len(resetter._tokens) == 1


def test_bad_email_is_rejected(client):
    assert client.post("/api/auth/reset-password-request", json={"email": "not-an-email"}).status_code == 422


def test_internal_error_does_not_reveal_anything(client, monkeypatch):
    class Broken:
        def request_reset(self, email):
            raise RuntimeError("boom")

    main.app.dependency_overrides[auth_module.get_resetter] = lambda: Broken()
    r = client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    assert r.status_code == 200
    assert r.json()["message"] == RESET_REQUEST_MESSAGE


# --- confirm -----------------------------------------------------------------

def test_confirm_sets_password_and_signs_out_everywhere(client, resetter):
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    token = only_token(resetter)
    r = client.post("/api/auth/reset-password-confirm", json={"access_token": token, "password": NEW_PASSWORD})
    assert r.status_code == 200
    assert r.json()["signed_out_everywhere"] is True
    assert resetter.passwords[EMAIL] == NEW_PASSWORD
    assert resetter.signed_out == [EMAIL]


def test_token_works_only_once(client, resetter):
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    token = only_token(resetter)
    body = {"access_token": token, "password": NEW_PASSWORD}
    assert client.post("/api/auth/reset-password-confirm", json=body).status_code == 200
    again = client.post("/api/auth/reset-password-confirm", json={**body, "password": "Another789x"})
    assert again.status_code == 400
    assert again.json()["detail"] == INVALID_RESET_LINK_MESSAGE


def test_unknown_token_is_rejected(client):
    r = client.post("/api/auth/reset-password-confirm", json={"access_token": "made-up", "password": NEW_PASSWORD})
    assert r.status_code == 400
    assert r.json()["detail"] == INVALID_RESET_LINK_MESSAGE


def test_token_is_valid_just_before_one_hour(client, resetter, clock):
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    token = only_token(resetter)
    clock.now += 3599
    r = client.post("/api/auth/reset-password-confirm", json={"access_token": token, "password": NEW_PASSWORD})
    assert r.status_code == 200


def test_token_expires_after_one_hour(client, resetter, clock):
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    token = only_token(resetter)
    clock.now += 3600
    r = client.post("/api/auth/reset-password-confirm", json={"access_token": token, "password": NEW_PASSWORD})
    assert r.status_code == 400
    assert r.json()["detail"] == INVALID_RESET_LINK_MESSAGE
    assert EMAIL not in resetter.passwords  # the password was not changed


def test_weak_new_password_is_rejected_before_the_token_is_used(client, resetter):
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    token = only_token(resetter)
    r = client.post("/api/auth/reset-password-confirm", json={"access_token": token, "password": "weak"})
    assert r.status_code == 422
    assert PASSWORD_RULES in r.text
    assert only_token(resetter) == token  # still usable with a better password


def test_same_password_is_rejected(client, resetter):
    resetter.passwords[EMAIL] = NEW_PASSWORD
    client.post("/api/auth/reset-password-request", json={"email": EMAIL})
    r = client.post(
        "/api/auth/reset-password-confirm", json={"access_token": only_token(resetter), "password": NEW_PASSWORD}
    )
    assert r.status_code == 400
    assert r.json()["detail"] == SAME_PASSWORD_MESSAGE


# --- Supabase behaviour (fake client / fake network) -------------------------

def supabase_settings(**extra) -> Settings:
    return Settings(
        _env_file=None, supabase_url="https://example.supabase.co", supabase_key="anon-key", **extra
    )


def make_resetter(handler, **extra) -> SupabaseResetter:
    return SupabaseResetter(supabase_settings(**extra), transport=httpx.MockTransport(handler))


def test_request_sends_the_link_to_the_reset_page(monkeypatch):
    sent = {}

    class FakeAuth:
        def reset_password_for_email(self, email, options):
            sent.update(email=email, options=options)

    r = make_resetter(lambda req: httpx.Response(200), frontend_url="http://localhost:5173/")
    r._client = SimpleNamespace(auth=FakeAuth())
    r.request_reset(EMAIL)
    assert sent == {"email": EMAIL, "options": {"redirect_to": "http://localhost:5173/reset-password"}}


def test_request_without_frontend_url_uses_the_supabase_site_url():
    sent = {}

    class FakeAuth:
        def reset_password_for_email(self, email, options):
            sent["options"] = options

    r = make_resetter(lambda req: httpx.Response(200))
    r._client = SimpleNamespace(auth=FakeAuth())
    r.request_reset(EMAIL)
    assert sent["options"] == {}


def test_request_maps_supabase_rate_limit_to_429():
    class FakeAuth:
        def reset_password_for_email(self, email, options):
            exc = Exception("rate limit")
            exc.code = "over_email_send_rate_limit"
            raise exc

    r = make_resetter(lambda req: httpx.Response(200))
    r._client = SimpleNamespace(auth=FakeAuth())
    with pytest.raises(SignupRejected) as caught:
        r.request_reset(EMAIL)
    assert caught.value.status_code == 429


def test_confirm_updates_password_then_signs_out_all_devices():
    calls = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append((req.method, req.url.path, dict(req.url.params), req.headers["authorization"]))
        return httpx.Response(200, json={})

    make_resetter(handler).confirm_reset("recovery-token", NEW_PASSWORD)
    assert calls == [
        ("PUT", "/auth/v1/user", {}, "Bearer recovery-token"),
        ("POST", "/auth/v1/logout", {"scope": "global"}, "Bearer recovery-token"),
    ]


@pytest.mark.parametrize("status_code", [400, 401, 403])
def test_confirm_maps_expired_or_invalid_token(status_code):
    calls = []

    def handler(req):
        calls.append(req.url.path)
        return httpx.Response(status_code, json={"error_code": "bad_jwt", "msg": "token is expired"})

    with pytest.raises(InvalidResetToken):
        make_resetter(handler).confirm_reset("old-token", NEW_PASSWORD)
    assert calls == ["/auth/v1/user"]  # no sign-out is attempted after a failed change


def test_confirm_maps_same_password():
    def handler(req):
        return httpx.Response(422, json={"error_code": "same_password", "msg": "same"})

    with pytest.raises(SamePassword):
        make_resetter(handler).confirm_reset("token", NEW_PASSWORD)


def test_confirm_reports_a_failed_global_sign_out_instead_of_failing():
    def handler(req):
        return httpx.Response(500) if req.url.path.endswith("/logout") else httpx.Response(200, json={})

    assert make_resetter(handler).confirm_reset("token", NEW_PASSWORD) is False  # the password WAS changed


def test_confirm_reports_a_network_error_during_global_sign_out():
    def handler(req):
        if req.url.path.endswith("/logout"):
            raise httpx.ConnectError("network down")
        return httpx.Response(200, json={})

    assert make_resetter(handler).confirm_reset("token", NEW_PASSWORD) is False


def test_confirm_reports_full_success_as_true():
    assert make_resetter(lambda req: httpx.Response(200, json={})).confirm_reset("token", NEW_PASSWORD) is True


def test_password_changed_but_sign_out_failed_gets_200_with_a_warning(client):
    class SignOutFails:
        def confirm_reset(self, token, password):
            return False

    main.app.dependency_overrides[auth_module.get_resetter] = lambda: SignOutFails()
    r = client.post("/api/auth/reset-password-confirm", json={"access_token": "t", "password": NEW_PASSWORD})
    assert r.status_code == 200  # not a 502: a retry would say "must be different from your current password"
    assert r.json()["signed_out_everywhere"] is False
    assert r.json()["message"] == RESET_DONE_NOT_SIGNED_OUT_MESSAGE


# --- Bug AB#635: the emailed reset link opened the home page, and could not be used (US 1.1.3, TC AB#612) ---

def test_the_reset_email_uses_the_implicit_flow_so_the_link_carries_the_token():
    # PKCE (the library's default) would send ?code=pkce_..., which the reset page cannot exchange.
    r = make_resetter(lambda req: httpx.Response(200), frontend_url="http://localhost:3000")
    assert r._client.auth._flow_type == "implicit"


def test_the_link_goes_to_the_reset_page_of_the_docker_dashboard():
    sent = {}

    class FakeAuth:
        def reset_password_for_email(self, email, options):
            sent["options"] = options

    r = make_resetter(lambda req: httpx.Response(200), frontend_url="http://localhost:3000")
    r._client = SimpleNamespace(auth=FakeAuth())
    r.request_reset(EMAIL)
    assert sent["options"] == {"redirect_to": "http://localhost:3000/reset-password"}


def test_a_missing_frontend_url_is_warned_about_on_startup(caplog):
    with caplog.at_level("WARNING", logger="task-api"):
        assert auth_module.warn_if_no_frontend_url(supabase_settings()) is True
    assert "FRONTEND_URL is not set" in caplog.text
    assert auth_module.warn_if_no_frontend_url(supabase_settings(frontend_url="http://localhost:3000")) is False
    assert auth_module.warn_if_no_frontend_url(Settings(_env_file=None, supabase_url="")) is False  # dev mode

