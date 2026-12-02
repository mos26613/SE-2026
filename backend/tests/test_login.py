"""Tests for sign-in and token refresh (User Story 1.1.2, AB#188).

The Supabase rules (wrong password, unverified email, used refresh token, rate limit) are tested
against a fake network, so no internet is needed. The endpoints are tested with a fake authenticator
and with the in-memory one used in dev mode.

Run:  python -m pytest tests/test_login.py -v
"""
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main
from app.auth import DEV_USER_ID
from app.config import Settings, get_settings
from app.routers import auth as auth_module
from app.routers.auth import (
    EMAIL_NOT_CONFIRMED_MESSAGE,
    INVALID_CREDENTIALS_MESSAGE,
    SESSION_EXPIRED_MESSAGE,
    TOO_MANY_ATTEMPTS_MESSAGE,
    EmailNotConfirmed,
    InvalidCredentials,
    InvalidRefreshToken,
    MemoryAuthenticator,
    MemoryRegistrar,
    MemoryResetter,
    SignupRejected,
    SupabaseAuthenticator,
    TokenResponse,
    get_authenticator,
)

EMAIL = "student@example.com"
PASSWORD = "Secret123"
USER_ID = "4f1c2b9e-0000-4000-8000-000000000042"

SUPABASE_SESSION = {
    "access_token": "header.payload.signature",
    "token_type": "bearer",
    "expires_in": 3600,
    "expires_at": 1_700_003_600,
    "refresh_token": "r-1",
    "user": {"id": USER_ID, "email": EMAIL},
}


def supabase(handler):
    settings = Settings(_env_file=None, supabase_url="https://project.supabase.co", supabase_key="anon-key")
    return SupabaseAuthenticator(settings, transport=httpx.MockTransport(handler), clock=lambda: 1_700_000_000)


def answer(status_code: int, body: dict):
    return lambda request: httpx.Response(status_code, json=body)


# --- SupabaseAuthenticator: what we send and how we read Supabase's answers ---


def test_sign_in_sends_the_password_grant_and_returns_the_session():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["apikey"] = request.headers.get("apikey")
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json=SUPABASE_SESSION)

    session = supabase(handler).sign_in(EMAIL, PASSWORD)

    assert seen["url"] == "https://project.supabase.co/auth/v1/token?grant_type=password"
    assert seen["apikey"] == "anon-key"
    assert seen["body"] == {"email": EMAIL, "password": PASSWORD}
    assert session == TokenResponse(
        access_token="header.payload.signature",
        refresh_token="r-1",
        expires_in=3600,
        expires_at=1_700_003_600,
        user_id=USER_ID,
        email=EMAIL,
    )


def test_expires_at_is_computed_when_supabase_leaves_it_out():
    body = {k: v for k, v in SUPABASE_SESSION.items() if k != "expires_at"}
    assert supabase(answer(200, body)).sign_in(EMAIL, PASSWORD).expires_at == 1_700_003_600


@pytest.mark.parametrize(
    "body",
    [
        {"code": 400, "error_code": "invalid_credentials", "msg": "Invalid login credentials"},
        {"error": "invalid_grant", "error_description": "Invalid login credentials"},  # older Supabase format
    ],
)
def test_wrong_password_is_invalid_credentials(body):
    with pytest.raises(InvalidCredentials):
        supabase(answer(400, body)).sign_in(EMAIL, "Wrong123")


@pytest.mark.parametrize(
    "body",
    [
        {"code": 400, "error_code": "email_not_confirmed", "msg": "Email not confirmed"},
        {"error": "invalid_grant", "error_description": "Email not confirmed"},  # older Supabase format
    ],
)
def test_unverified_email_is_reported_as_such(body):
    with pytest.raises(EmailNotConfirmed):
        supabase(answer(400, body)).sign_in(EMAIL, PASSWORD)


def test_refresh_sends_the_refresh_token_grant():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={**SUPABASE_SESSION, "refresh_token": "r-2"})

    session = supabase(handler).refresh("r-1")

    assert seen["url"] == "https://project.supabase.co/auth/v1/token?grant_type=refresh_token"
    assert seen["body"] == {"refresh_token": "r-1"}
    assert session.refresh_token == "r-2"


@pytest.mark.parametrize("error_code", ["refresh_token_not_found", "refresh_token_already_used", "session_not_found"])
def test_used_or_revoked_refresh_token_is_invalid(error_code):
    with pytest.raises(InvalidRefreshToken):
        supabase(answer(400, {"code": 400, "error_code": error_code})).refresh("r-old")


@pytest.mark.parametrize("call", [lambda a: a.sign_in(EMAIL, PASSWORD), lambda a: a.refresh("r-1")])
def test_supabase_rate_limit_becomes_429(call):
    with pytest.raises(SignupRejected) as exc:
        call(supabase(answer(429, {"code": 429, "error_code": "over_request_rate_limit"})))
    assert exc.value.status_code == 429


def test_supabase_server_error_is_raised():
    with pytest.raises(httpx.HTTPStatusError):
        supabase(answer(500, {"msg": "internal"})).sign_in(EMAIL, PASSWORD)


# --- The endpoints ---


class FakeAuthenticator:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.calls = []

    def _session(self) -> TokenResponse:
        if self.error:
            raise self.error
        return TokenResponse(
            access_token="a", refresh_token="r", expires_in=3600, expires_at=1_700_003_600, user_id=USER_ID, email=EMAIL
        )

    def sign_in(self, email, password):
        self.calls.append(("sign_in", email, password))
        return self._session()

    def refresh(self, refresh_token):
        self.calls.append(("refresh", refresh_token))
        return self._session()


@pytest.fixture
def use_authenticator():
    def install(authenticator):
        main.app.dependency_overrides[get_authenticator] = lambda: authenticator
        return TestClient(main.app)

    yield install
    main.app.dependency_overrides.pop(get_authenticator, None)


def test_login_returns_the_tokens_and_forbids_caching(use_authenticator):
    fake = FakeAuthenticator()
    r = use_authenticator(fake).post("/api/auth/login", json={"email": "Student@Example.com", "password": PASSWORD})

    assert r.status_code == 200
    assert r.json() == {
        "access_token": "a",
        "refresh_token": "r",
        "token_type": "bearer",
        "expires_in": 3600,
        "expires_at": 1_700_003_600,
        "user_id": USER_ID,
        "email": EMAIL,
    }
    assert r.headers["cache-control"] == "no-store"
    assert fake.calls == [("sign_in", EMAIL, PASSWORD)]  # the email is lowercased


@pytest.mark.parametrize(
    "error, status_code, detail",
    [
        (InvalidCredentials(), 401, INVALID_CREDENTIALS_MESSAGE),
        (EmailNotConfirmed(), 403, EMAIL_NOT_CONFIRMED_MESSAGE),
        (SignupRejected(TOO_MANY_ATTEMPTS_MESSAGE, 429), 429, TOO_MANY_ATTEMPTS_MESSAGE),
    ],
)
def test_login_errors(use_authenticator, error, status_code, detail):
    r = use_authenticator(FakeAuthenticator(error)).post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})
    assert r.status_code == status_code
    assert r.json() == {"detail": detail}


def test_login_hides_unexpected_errors(use_authenticator, caplog):
    r = use_authenticator(FakeAuthenticator(RuntimeError("boom"))).post(
        "/api/auth/login", json={"email": EMAIL, "password": PASSWORD}
    )
    assert r.status_code == 502
    assert "boom" not in r.text
    assert PASSWORD not in caplog.text


@pytest.mark.parametrize(
    "body",
    [{"email": "not-an-email", "password": PASSWORD}, {"email": EMAIL, "password": ""}, {"email": EMAIL}],
)
def test_login_rejects_invalid_input(use_authenticator, body):
    fake = FakeAuthenticator()
    assert use_authenticator(fake).post("/api/auth/login", json=body).status_code == 422
    assert fake.calls == []


def test_refresh_returns_a_new_pair(use_authenticator):
    fake = FakeAuthenticator()
    r = use_authenticator(fake).post("/api/auth/refresh", json={"refresh_token": "r-1"})
    assert r.status_code == 200
    assert r.json()["access_token"] == "a"
    assert r.headers["cache-control"] == "no-store"
    assert fake.calls == [("refresh", "r-1")]


def test_refresh_with_a_dead_token_asks_to_sign_in_again(use_authenticator):
    r = use_authenticator(FakeAuthenticator(InvalidRefreshToken())).post(
        "/api/auth/refresh", json={"refresh_token": "r-old"}
    )
    assert r.status_code == 401
    assert r.json() == {"detail": SESSION_EXPIRED_MESSAGE}


def test_login_and_refresh_need_no_bearer_token():
    # They are how a client gets a token in the first place. Checked with the real app and settings.
    main.app.dependency_overrides[get_settings] = lambda: Settings(
        _env_file=None, supabase_url="https://project.supabase.co", supabase_key="anon-key"
    )
    main.app.dependency_overrides[get_authenticator] = lambda: FakeAuthenticator()
    try:
        client = TestClient(main.app)
        assert client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        assert client.post("/api/auth/refresh", json={"refresh_token": "r"}).status_code == 200
        assert client.get("/api/tasks").status_code == 401  # other endpoints still need one
    finally:
        main.app.dependency_overrides.clear()


# --- Dev mode: signup, then login and refresh, all in memory ---


@pytest.fixture
def dev_client(monkeypatch):
    registrar = MemoryRegistrar()
    resetter = MemoryResetter(known_emails=lambda: registrar.emails)
    authenticator = MemoryAuthenticator(
        password_of=lambda email: resetter.passwords.get(email) or registrar.passwords.get(email)
    )
    monkeypatch.setattr(auth_module, "_memory_registrar", registrar)
    monkeypatch.setattr(auth_module, "_memory_resetter", resetter)
    monkeypatch.setattr(auth_module, "_memory_authenticator", authenticator)
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="")
    yield TestClient(main.app), resetter
    main.app.dependency_overrides.clear()


def test_dev_mode_signup_then_login_then_refresh(dev_client):
    client, _ = dev_client
    assert client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD}).status_code == 201

    login = client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})
    assert login.status_code == 200
    assert login.json()["user_id"] == DEV_USER_ID

    first = login.json()["refresh_token"]
    renewed = client.post("/api/auth/refresh", json={"refresh_token": first})
    assert renewed.status_code == 200
    assert renewed.json()["refresh_token"] != first
    # A refresh token works once, like in Supabase.
    assert client.post("/api/auth/refresh", json={"refresh_token": first}).status_code == 401


def test_dev_mode_wrong_password_and_unknown_email(dev_client):
    client, _ = dev_client
    client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD})
    wrong = client.post("/api/auth/login", json={"email": EMAIL, "password": "Wrong1234"})
    unknown = client.post("/api/auth/login", json={"email": "nobody@example.com", "password": PASSWORD})
    # Same answer for both: the response never tells whether an email has an account.
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json() == {"detail": INVALID_CREDENTIALS_MESSAGE}


def test_dev_mode_login_uses_the_password_set_by_a_reset(dev_client):
    client, resetter = dev_client
    client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD})
    resetter.passwords[EMAIL] = "NewSecret456"  # what a dev-mode password reset leaves behind
    assert client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 401
    assert client.post("/api/auth/login", json={"email": EMAIL, "password": "NewSecret456"}).status_code == 200
