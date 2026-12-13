"""Connecting a Google account (User Story 4.4.1, AB#31).

Google is replaced by a fake client (or httpx.MockTransport for HttpGoogleClient), so the tests need
no Google project and no network. Run:  python -m pytest tests/test_google_connect.py -v
"""
import base64
import hashlib
import json
import logging
import time
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from cryptography.fernet import Fernet
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import google_oauth, main
from app.auth import CurrentUser, get_current_user
from app.config import Settings, get_settings
from app.google_oauth import CALENDAR_SCOPE, Connection, GoogleOAuthError, HttpGoogleClient
from app.google_store import MemoryGoogleStore, SupabaseGoogleStore
from app.routers import google as google_router

KEY = Fernet.generate_key().decode()
ALICE = "11111111-1111-1111-1111-111111111111"
BOB = "22222222-2222-2222-2222-222222222222"
CODE = "4/0AQSTgQ-the-code-from-google"
REFRESH = "1//0g-refresh-token-from-google"


def settings(**overrides) -> Settings:
    values = dict(
        _env_file=None,
        supabase_url="",
        google_client_id="client-id.apps.googleusercontent.com",
        google_client_secret="client-secret",
        google_token_encryption_key=KEY,
        google_redirect_uri="http://localhost:5173/google/callback",
    )
    values.update(overrides)
    return Settings(**values)


def id_token(email="student@gmail.com", verified=True) -> str:
    return jwt.encode({"email": email, "email_verified": verified, "sub": "google-123"}, "x" * 32, algorithm="HS256")


def tokens(scope=f"openid email {CALENDAR_SCOPE}", refresh=REFRESH, email="student@gmail.com") -> dict:
    answer = {"access_token": "ya29.access", "expires_in": 3599, "scope": scope, "id_token": id_token(email)}
    if refresh:
        answer["refresh_token"] = refresh
    return answer


def params_of(url: str) -> dict:
    return {k: v[0] for k, v in parse_qs(urlparse(url).query).items()}


# --- the consent URL and the state ---------------------------------------------------------------


def test_the_consent_url_asks_only_for_the_apps_own_calendar_with_pkce():
    url = google_oauth.build_authorization_url(ALICE, settings())
    assert url.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
    p = params_of(url)
    assert p["scope"].split() == ["openid", "email", CALENDAR_SCOPE]
    assert "calendar.events" not in url and "auth/calendar " not in url
    assert p["client_id"] == "client-id.apps.googleusercontent.com"
    assert p["redirect_uri"] == "http://localhost:5173/google/callback"
    assert p["response_type"] == "code"
    assert p["access_type"] == "offline" and p["prompt"] == "consent"  # a refresh token every time
    assert p["code_challenge_method"] == "S256"
    verifier = google_oauth.read_state(p["state"], ALICE, settings())
    expected = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    assert p["code_challenge"] == expected
    assert "client-secret" not in url


def test_the_state_hides_the_verifier_and_the_student():
    state = params_of(google_oauth.build_authorization_url(ALICE, settings()))["state"]
    verifier = google_oauth.read_state(state, ALICE, settings())
    assert verifier not in state and ALICE not in state


def test_a_state_made_for_another_student_is_refused():
    state = params_of(google_oauth.build_authorization_url(ALICE, settings()))["state"]
    with pytest.raises(GoogleOAuthError) as caught:
        google_oauth.read_state(state, BOB, settings())
    assert caught.value.message == google_oauth.INVALID_STATE_MESSAGE


def test_an_expired_state_is_refused():
    old = Fernet(KEY.encode()).encrypt_at_time(
        json.dumps({"purpose": "google-connect", "uid": ALICE, "v": "v" * 64}).encode(), int(time.time()) - 11 * 60
    )
    with pytest.raises(GoogleOAuthError):
        google_oauth.read_state(old.decode(), ALICE, settings())


@pytest.mark.parametrize("state", ["", "not-a-state", "gAAAAAB" + "x" * 80])
def test_a_forged_state_is_refused(state):
    with pytest.raises(GoogleOAuthError):
        google_oauth.read_state(state, ALICE, settings())


def test_a_state_made_with_another_key_or_purpose_is_refused():
    other_key = Fernet(Fernet.generate_key()).encrypt(
        json.dumps({"purpose": "google-connect", "uid": ALICE, "v": "v"}).encode()
    )
    wrong_purpose = Fernet(KEY.encode()).encrypt(json.dumps({"purpose": "other", "uid": ALICE, "v": "v"}).encode())
    for state in (other_key, wrong_purpose):
        with pytest.raises(GoogleOAuthError):
            google_oauth.read_state(state.decode(), ALICE, settings())


def test_without_settings_the_feature_is_off():
    with pytest.raises(GoogleOAuthError) as caught:
        google_oauth.build_authorization_url(ALICE, settings(google_client_id=""))
    assert caught.value.status_code == 503


# --- encrypting the refresh token ----------------------------------------------------------------


def test_the_refresh_token_is_saved_encrypted_and_can_be_read_back():
    connection = google_oauth.connection_from_tokens(tokens(), settings())
    assert REFRESH not in connection.refresh_token_encrypted
    assert google_oauth.decrypt_token(connection.refresh_token_encrypted, settings()) == REFRESH
    assert connection.google_email == "student@gmail.com"
    assert CALENDAR_SCOPE in connection.scopes.split()


def test_a_token_encrypted_with_another_key_cannot_be_read():
    ciphertext = google_oauth.encrypt_token(REFRESH, settings())
    with pytest.raises(GoogleOAuthError) as caught:
        google_oauth.decrypt_token(ciphertext, settings(google_token_encryption_key=Fernet.generate_key().decode()))
    assert caught.value.status_code == 409


def test_a_bad_encryption_key_is_a_server_problem_and_is_not_echoed():
    with pytest.raises(GoogleOAuthError) as caught:
        google_oauth.encrypt_token(REFRESH, settings(google_token_encryption_key="not-a-key"))
    assert caught.value.status_code == 503
    assert "not-a-key" not in caught.value.message


def test_the_calendar_permission_must_be_granted():
    with pytest.raises(GoogleOAuthError) as caught:
        google_oauth.connection_from_tokens(tokens(scope="openid email"), settings())
    assert caught.value.message == google_oauth.CALENDAR_NOT_GRANTED_MESSAGE


def test_a_refresh_token_is_required():
    with pytest.raises(GoogleOAuthError) as caught:
        google_oauth.connection_from_tokens(tokens(refresh=None), settings())
    assert caught.value.message == google_oauth.NO_REFRESH_TOKEN_MESSAGE


def test_an_unverified_or_missing_email_is_not_shown():
    unverified = {**tokens(), "id_token": id_token(verified=False)}
    assert google_oauth.connection_from_tokens(unverified, settings()).google_email is None
    no_id = {k: v for k, v in tokens().items() if k != "id_token"}
    assert google_oauth.connection_from_tokens(no_id, settings()).google_email is None


# --- the HTTP client for Google ------------------------------------------------------------------


def google_http(handler) -> HttpGoogleClient:
    return HttpGoogleClient(settings(), httpx.Client(transport=httpx.MockTransport(handler)))


def test_the_code_is_exchanged_with_the_verifier_and_the_client_secret():
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(200, json=tokens())

    assert google_http(handler).exchange_code(CODE, "the-verifier")["refresh_token"] == REFRESH
    assert str(seen[0].url) == google_oauth.TOKEN_URL
    form = parse_qs(seen[0].content.decode())
    assert form["code"] == [CODE] and form["code_verifier"] == ["the-verifier"]
    assert form["grant_type"] == ["authorization_code"]
    assert form["client_secret"] == ["client-secret"]
    assert form["redirect_uri"] == ["http://localhost:5173/google/callback"]


def test_a_used_or_expired_code_asks_to_connect_again():
    client = google_http(lambda r: httpx.Response(400, json={"error": "invalid_grant"}))
    with pytest.raises(GoogleOAuthError) as caught:
        client.exchange_code(CODE, "v")
    assert caught.value.status_code == 400


@pytest.mark.parametrize("answer", [httpx.Response(500), httpx.ConnectError("down")])
def test_google_being_down_is_a_502(answer):
    def handler(request):
        if isinstance(answer, Exception):
            raise answer
        return answer

    with pytest.raises(GoogleOAuthError) as caught:
        google_http(handler).exchange_code(CODE, "v")
    assert caught.value.status_code == 502


def test_without_a_given_client_each_call_opens_and_closes_its_own(monkeypatch):
    opened = []

    class RecordingClient(httpx.Client):
        def __init__(self, **kwargs):
            super().__init__(transport=httpx.MockTransport(lambda request: httpx.Response(200)), **kwargs)
            opened.append(self)

    monkeypatch.setattr(google_oauth.httpx, "Client", RecordingClient)
    google = HttpGoogleClient(settings())
    google.revoke(REFRESH)
    google.revoke(REFRESH)
    assert len(opened) == 2
    assert all(client.is_closed for client in opened)


def test_revoking_sends_the_token_and_never_raises():
    seen = []

    def handler(request):
        seen.append(parse_qs(request.content.decode()))
        raise httpx.ConnectError("down")

    google_http(handler).revoke(REFRESH)  # no exception: disconnecting must not fail because of Google
    assert seen == [{"token": [REFRESH]}]


# --- the endpoints ------------------------------------------------------------------------------


class FakeGoogle:
    def __init__(self, answer=None, error=None) -> None:
        self.answer = answer or tokens()
        self.error = error
        self.exchanged = []
        self.revoked = []

    def exchange_code(self, code, verifier):
        self.exchanged.append((code, verifier))
        if self.error:
            raise self.error
        return self.answer

    def revoke(self, token):
        self.revoked.append(token)


class FailingStore(MemoryGoogleStore):
    def save(self, user_id, connection):
        raise RuntimeError("database down")


@pytest.fixture
def app_state():
    state = {"user": ALICE, "settings": settings(), "store": MemoryGoogleStore(), "google": FakeGoogle()}
    main.app.dependency_overrides[get_settings] = lambda: state["settings"]
    main.app.dependency_overrides[get_current_user] = lambda: CurrentUser(id=state["user"], access_token="t")
    main.app.dependency_overrides[google_router.get_google_store] = lambda: state["store"]
    main.app.dependency_overrides[google_router.get_google_client] = lambda: state["google"]
    state["client"] = TestClient(main.app)
    yield state
    main.app.dependency_overrides.clear()


def start(client) -> str:
    """Click Connect: the state Google would send back."""
    r = client.get("/api/google/connect")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"
    return params_of(r.json()["authorization_url"])["state"]


def finish(client, state, code=CODE):
    return client.post("/api/google/callback", json={"code": code, "state": state})


def test_not_connected_at_first(app_state):
    r = app_state["client"].get("/api/google/status")
    assert r.status_code == 200
    assert r.json() == {
        "connected": False, "google_email": None, "connected_at": None, "available": True,
        "reconnect_needed": False, "has_calendar": False, "calendar_checked_at": None,  # US 4.4.4
    }


def test_connect_then_status_shows_the_account(app_state):
    client = app_state["client"]
    r = finish(client, start(client))
    assert r.status_code == 200
    assert r.json()["connected"] is True and r.json()["google_email"] == "student@gmail.com"
    assert r.headers["cache-control"] == "no-store"

    status = client.get("/api/google/status").json()
    assert status["connected"] is True and status["google_email"] == "student@gmail.com"

    saved = app_state["store"].get(ALICE)
    assert REFRESH not in saved.refresh_token_encrypted  # AC: tokens are stored encrypted
    assert google_oauth.decrypt_token(saved.refresh_token_encrypted, app_state["settings"]) == REFRESH
    code, verifier = app_state["google"].exchanged[0]
    assert code == CODE and len(verifier) >= 43


def test_another_student_cannot_finish_my_connection(app_state):
    client = app_state["client"]
    state = start(client)  # Alice starts
    app_state["user"] = BOB  # Bob sends Alice's code and state
    r = finish(client, state)
    assert r.status_code == 400
    assert app_state["google"].exchanged == []  # Google was never asked
    assert app_state["store"].get(BOB) is None and app_state["store"].get(ALICE) is None


def test_the_callback_needs_a_login(app_state):
    main.app.dependency_overrides.pop(get_current_user)
    app_state["settings"] = settings(supabase_url="https://project.supabase.co", supabase_key="anon")
    r = app_state["client"].post("/api/google/callback", json={"code": CODE, "state": "s"})
    assert r.status_code == 401


def test_a_code_google_refuses_is_reported_and_nothing_is_saved(app_state):
    client = app_state["client"]
    app_state["google"] = FakeGoogle(error=GoogleOAuthError(google_oauth.INVALID_STATE_MESSAGE))
    r = finish(client, start(client))
    assert r.status_code == 400
    assert r.json()["detail"] == google_oauth.INVALID_STATE_MESSAGE
    assert app_state["store"].get(ALICE) is None


def test_unticking_the_calendar_permission_is_reported(app_state):
    client = app_state["client"]
    app_state["google"] = FakeGoogle(answer=tokens(scope="openid email"))
    r = finish(client, start(client))
    assert r.status_code == 400
    assert r.json()["detail"] == google_oauth.CALENDAR_NOT_GRANTED_MESSAGE
    assert app_state["store"].get(ALICE) is None


def saved_token(app_state) -> str:
    return google_oauth.decrypt_token(app_state["store"].get(ALICE).refresh_token_encrypted, app_state["settings"])


def test_connecting_another_account_replaces_and_revokes_the_old_access(app_state):
    client = app_state["client"]
    finish(client, start(client))
    app_state["google"] = FakeGoogle(answer=tokens(refresh="1//new-refresh", email="other@gmail.com"))
    r = finish(client, start(client))
    assert r.json()["google_email"] == "other@gmail.com"
    assert app_state["google"].revoked == [REFRESH]
    assert saved_token(app_state) == "1//new-refresh"


def test_connecting_the_same_account_again_revokes_nothing(app_state):
    # Google's revoke ends the app's whole access to the account, so revoking the old token would
    # also kill the new one that was just saved.
    client = app_state["client"]
    finish(client, start(client))
    app_state["google"] = FakeGoogle(answer=tokens(refresh="1//new-refresh", email="Student@gmail.com"))
    r = finish(client, start(client))
    assert r.status_code == 200
    assert app_state["google"].revoked == []
    assert saved_token(app_state) == "1//new-refresh"


def test_when_an_email_is_unknown_nothing_is_revoked(app_state):
    client = app_state["client"]
    finish(client, start(client))
    app_state["google"] = FakeGoogle(answer=tokens(refresh="1//new-refresh", email=None))
    finish(client, start(client))
    assert app_state["google"].revoked == []
    assert saved_token(app_state) == "1//new-refresh"


def test_if_saving_fails_the_new_access_is_taken_back(app_state):
    client = app_state["client"]
    app_state["store"] = FailingStore()
    r = finish(client, start(client))
    assert r.status_code == 502
    assert app_state["google"].revoked == [REFRESH]


def test_if_saving_fails_for_the_same_account_the_saved_access_is_kept(app_state):
    client = app_state["client"]
    finish(client, start(client))
    failing = FailingStore()
    failing._rows = app_state["store"]._rows
    app_state["store"] = failing
    app_state["google"] = FakeGoogle(answer=tokens(refresh="1//new-refresh"))
    r = finish(client, start(client))
    assert r.status_code == 502
    assert app_state["google"].revoked == []  # revoking the new token would also end the saved one


def test_disconnect_revokes_and_forgets_the_token(app_state):
    client = app_state["client"]
    finish(client, start(client))
    r = client.post("/api/google/disconnect")
    assert r.status_code == 200
    assert r.json()["connected"] is False
    assert app_state["google"].revoked == [REFRESH]
    assert app_state["store"].get(ALICE) is None
    assert client.get("/api/google/status").json()["connected"] is False


def test_disconnect_when_not_connected_is_harmless(app_state):
    r = app_state["client"].post("/api/google/disconnect")
    assert r.status_code == 200 and r.json()["connected"] is False
    assert app_state["google"].revoked == []


def test_without_google_settings_connect_answers_503_and_status_says_unavailable(app_state):
    app_state["settings"] = settings(google_client_id="", google_client_secret="")
    client = app_state["client"]
    assert client.get("/api/google/connect").status_code == 503
    assert client.post("/api/google/callback", json={"code": CODE, "state": "s"}).status_code == 503
    assert client.get("/api/google/status").json()["available"] is False


def test_codes_tokens_and_the_state_are_never_logged(app_state, caplog):
    caplog.set_level(logging.DEBUG)
    client = app_state["client"]
    state = start(client)
    finish(client, state)
    client.post("/api/google/disconnect")
    app_state["store"] = FailingStore()
    finish(client, start(client))
    text = caplog.text
    for secret in (CODE, REFRESH, state, KEY, "client-secret"):
        assert secret not in text


# --- the Supabase store -------------------------------------------------------------------------


def fake_supabase_store(calls, rows=None) -> SupabaseGoogleStore:
    class Query:
        def __init__(self, table):
            self.table = table

        def __getattr__(self, name):
            def record(*args, **kwargs):
                calls.append((self.table, name, args, kwargs))
                return self

            return record

        def execute(self):
            return type("Res", (), {"data": rows or []})()

    store = SupabaseGoogleStore.__new__(SupabaseGoogleStore)
    store._client = type("C", (), {"table": lambda self, name: Query(name)})()
    return store


def test_the_supabase_store_upserts_one_row_per_student():
    calls = []
    when = datetime(2026, 12, 3, 15, 0, tzinfo=timezone.utc)
    fake_supabase_store(calls).save(ALICE, Connection("student@gmail.com", "ciphertext", "email openid", when))
    table, name, args, kwargs = calls[0]
    assert table == "google_connections" and name == "upsert"
    assert args[0] == {
        "user_id": ALICE,
        "google_email": "student@gmail.com",
        "refresh_token_encrypted": "ciphertext",
        "scopes": "email openid",
        "connected_at": when.isoformat(),
        "calendar_id": None,
        "reconnect_needed": False,  # US 4.4.4: a new connection always starts usable
        "calendar_checked_at": None,
        "notices_seen_at": None,
    }
    assert kwargs == {"on_conflict": "user_id"}


def test_the_supabase_store_reads_and_deletes_by_student():
    calls = []
    rows = [{
        "google_email": "s@gmail.com", "refresh_token_encrypted": "c", "scopes": "email",
        "connected_at": "2026-12-03T15:00:00+00:00",
    }]
    store = fake_supabase_store(calls, rows)
    connection = store.get(ALICE)
    assert connection.google_email == "s@gmail.com" and connection.connected_at.year == 2026
    assert ("google_connections", "eq", ("user_id", ALICE), {}) in calls
    calls.clear()
    store.delete(ALICE)
    assert [c[1] for c in calls] == ["delete", "eq"] and calls[1][2] == ("user_id", ALICE)


def test_the_migration_turns_on_row_level_security_for_the_new_table():
    from pathlib import Path

    migration = "supabase/migrations/20261203170000_google_connections.sql"
    sql = (Path(__file__).resolve().parents[2] / migration).read_text()
    assert "enable row level security" in sql
    assert "using ((select auth.uid()) = user_id)" in sql and "with check ((select auth.uid()) = user_id)" in sql
    assert "revoke all on table public.google_connections from anon" in sql


def test_http_exception_is_used_for_errors():
    # The router turns GoogleOAuthError into HTTPException with the same status and message.
    e = google_router._fail(GoogleOAuthError("msg", 409))
    assert isinstance(e, HTTPException) and e.status_code == 409 and e.detail == "msg"
