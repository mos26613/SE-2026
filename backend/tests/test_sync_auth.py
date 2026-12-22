"""The sync endpoint accepts only a valid login token (User Story 3.1.3, AB#376, task AB#380).

Security integration tests through the real HTTP endpoint POST /api/tasks/sync, with real ES256
tokens checked by the real verifier (auth.py, US 1.1.4). Only three things are replaced, through
FastAPI's dependency_overrides and monkeypatch like the other API tests: the settings (a real-looking
Supabase project instead of dev mode), Supabase's key download (a fake JWKS endpoint, so no internet)
and the task store (in memory). Gemini is off.
"""
import time

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient

from app import ai_filter, auth, main
from app.auth import JwksCache, LocalVerifier
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.google_store import MemoryGoogleStore
from app.routers import google as google_router
from app.routers import semester as semester_router
from app.semester import MemorySemesterStore
from tests.test_auth_jwks import ISSUER, URL, USER, FakeSupabase, Signer

SETTINGS = Settings(_env_file=None, supabase_url=URL, supabase_key="anon-key", gemini_api_key="")
TASK = {"moodle_id": "971083", "title": "Homework 3", "due_date": "2026-12-20T23:59:00+02:00"}


@pytest.fixture
def api(monkeypatch):
    """The app as in production (not dev mode), with the store and the key download replaced."""
    signer = Signer()
    jwks = FakeSupabase(signer)
    store = MemoryStore()
    asked_supabase = []

    monkeypatch.setattr(auth, "_verifiers", {})
    monkeypatch.setattr(
        auth,
        "get_verifier",
        lambda settings: LocalVerifier(
            settings, JwksCache(ISSUER + "/.well-known/jwks.json", transport=httpx.MockTransport(jwks))
        ),
    )
    # Tokens the local check cannot decide go to Supabase; here Supabase knows no one.
    monkeypatch.setattr(auth, "_ask_supabase", lambda token, settings: asked_supabase.append(token) or None)
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda tasks, settings: {})

    main.app.dependency_overrides[get_settings] = lambda: SETTINGS
    main.app.dependency_overrides[main.get_store] = lambda: store
    # Nothing is in Google Calendar here (US 3.3.2): no Supabase call for the exported tasks either.
    main.app.dependency_overrides[google_router.get_google_store] = lambda: MemoryGoogleStore()
    main.app.dependency_overrides[semester_router.get_semester_store] = lambda: MemorySemesterStore()  # US 4.1.6
    try:
        yield TestClient(main.app), signer, store, asked_supabase
    finally:
        main.app.dependency_overrides.clear()


def sync(client, headers=None):
    return client.post("/api/tasks/sync", json={"tasks": [TASK]}, headers=headers or {})


def bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


# --- AC 1: no Bearer token -> 401 -----------------------------------------------------------


def test_a_request_without_a_token_gets_401(api):
    client, _, store, _ = api
    r = sync(client)
    assert r.status_code == 401
    assert store.list_tasks(USER, include_filtered=True) == []  # nothing was saved


@pytest.mark.parametrize("header", ["Basic dXNlcjpwYXNz", "Bearer", "Bearer ", "Token abc", "bearer-abc"])
def test_a_malformed_authorization_header_gets_401(api, header):
    client, _, _, _ = api
    assert sync(client, {"Authorization": header}).status_code == 401


# --- AC 2: an invalid or expired token -> 401 -----------------------------------------------


def test_an_expired_token_gets_401(api):
    client, signer, store, _ = api
    r = sync(client, bearer(signer.token(exp=int(time.time()) - 60)))
    assert r.status_code == 401
    assert store.list_tasks(USER, include_filtered=True) == []


def test_a_token_signed_with_another_key_gets_401(api):
    client, _, _, _ = api
    assert sync(client, bearer(Signer().token())).status_code == 401  # same kid, foreign key


@pytest.mark.parametrize(
    "claims",
    [
        {"iss": "https://other-project.supabase.co/auth/v1"},  # another Supabase project
        {"aud": "anon"},  # not a logged-in student
        {"sub": None},  # no student id
    ],
)
def test_a_token_with_wrong_claims_gets_401(api, claims):
    client, signer, _, _ = api
    assert sync(client, bearer(signer.token(**claims))).status_code == 401


def test_garbage_and_unsigned_tokens_get_401(api):
    client, _, _, _ = api
    unsigned = jwt.encode({"sub": USER, "aud": "authenticated", "iss": ISSUER}, key=None, algorithm="none")
    for token in ("not-a-jwt", "a.b.c", unsigned):
        assert sync(client, bearer(token)).status_code == 401


def test_the_401_answer_says_nothing_about_why_the_token_failed(api):
    client, signer, _, _ = api
    expired = sync(client, bearer(signer.token(exp=int(time.time()) - 60)))
    foreign = sync(client, bearer(Signer().token()))
    # The same short message for every bad token: no hint for someone probing tokens.
    assert expired.json() == foreign.json() == {"detail": "Invalid or expired token"}


# --- AC 3: a valid token -> the request is handled normally --------------------------------


def test_a_valid_token_is_accepted_and_the_tasks_are_saved_for_its_student(api):
    client, signer, store, asked_supabase = api
    r = sync(client, bearer(signer.token()))
    assert r.status_code == 200
    assert r.json()["received"] == 1
    saved = store.list_tasks(USER, include_filtered=True)
    assert [t.moodle_id for t in saved] == ["971083"]  # under the id from the token, not from the body
    assert asked_supabase == []  # checked locally, no call to Supabase


def test_the_student_id_comes_from_the_token_only(api):
    client, signer, store, _ = api
    other = "5b1c2f9e-0000-4000-8000-000000000002"
    r = client.post("/api/tasks/sync", json={"tasks": [TASK], "user_id": other}, headers=bearer(signer.token()))
    assert r.status_code in (200, 422)  # an unknown field is ignored or refused, never trusted
    assert store.list_tasks(other, include_filtered=True) == []
