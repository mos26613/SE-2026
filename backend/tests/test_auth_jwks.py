"""Tests for local JWT verification (User Story 1.1.4, AB#201).

Real ES256 keys are made on the fly and the Supabase network is replaced by a fake, so the tests
need no internet. The last test checks the speed requirement: under 50 ms on average.

Run:  python -m pytest tests/test_auth_jwks.py -v
"""
import json
import time

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials

from app import auth
from app.auth import (
    JwksCache,
    LocalVerificationUnavailable,
    LocalVerifier,
    TokenRejected,
    get_current_user,
)
from app.config import Settings

URL = "https://project.supabase.co"
ISSUER = URL + "/auth/v1"
USER = "5b1c2f9e-0000-4000-8000-000000000001"


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


class Signer:
    """A private key, its public JWK, and a way to sign Supabase-like tokens."""

    def __init__(self, kid: str = "key-1") -> None:
        self.kid = kid
        self.private = ec.generate_private_key(ec.SECP256R1())
        jwk = json.loads(jwt.algorithms.ECAlgorithm.to_jwk(self.private.public_key()))
        self.jwk = {**jwk, "kid": kid, "alg": "ES256", "use": "sig"}

    def token(self, **overrides) -> str:
        claims = {"sub": USER, "aud": "authenticated", "iss": ISSUER, "exp": int(time.time()) + 3600, **overrides}
        claims = {k: v for k, v in claims.items() if v is not None}
        return jwt.encode(claims, self.private, algorithm="ES256", headers={"kid": self.kid})


class FakeSupabase:
    """Serves the key set and counts the downloads."""

    def __init__(self, *signers: Signer) -> None:
        self.signers = list(signers)
        self.calls = 0
        self.fail = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.calls += 1
        if self.fail:
            return httpx.Response(503)
        return httpx.Response(200, json={"keys": [s.jwk for s in self.signers]})


def verifier_for(fake: FakeSupabase, clock: Clock | None = None, **cache_args) -> LocalVerifier:
    settings = Settings(_env_file=None, supabase_url=URL, supabase_key="anon")
    cache = JwksCache(
        ISSUER + "/.well-known/jwks.json",
        clock=clock or Clock(),
        transport=httpx.MockTransport(fake),
        **cache_args,
    )
    return LocalVerifier(settings, cache)


# --- verification ----------------------------------------------------------------

def test_valid_token_gives_the_student_id():
    signer = Signer()
    assert verifier_for(FakeSupabase(signer)).verify(signer.token()) == USER


def test_expired_token_is_rejected():
    signer = Signer()
    with pytest.raises(TokenRejected):
        verifier_for(FakeSupabase(signer)).verify(signer.token(exp=int(time.time()) - 3600))


def test_token_signed_with_another_key_is_rejected():
    real, attacker = Signer("key-1"), Signer("key-1")  # same kid, different key
    with pytest.raises(TokenRejected):
        verifier_for(FakeSupabase(real)).verify(attacker.token())


def test_token_from_another_project_is_rejected():
    signer = Signer()
    with pytest.raises(TokenRejected):
        verifier_for(FakeSupabase(signer)).verify(signer.token(iss="https://other.supabase.co/auth/v1"))


def test_token_for_another_audience_is_rejected():
    signer = Signer()
    with pytest.raises(TokenRejected):
        verifier_for(FakeSupabase(signer)).verify(signer.token(aud="anon-or-something"))


def test_token_without_expiry_or_subject_is_rejected():
    signer = Signer()
    verifier = verifier_for(FakeSupabase(signer))
    with pytest.raises(TokenRejected):
        verifier.verify(signer.token(exp=None))
    with pytest.raises(TokenRejected):
        verifier.verify(signer.token(sub=None))


def test_unsigned_and_garbage_tokens_are_rejected():
    signer = Signer()
    verifier = verifier_for(FakeSupabase(signer))
    unsigned = jwt.encode({"sub": USER, "aud": "authenticated", "iss": ISSUER}, key=None, algorithm="none")
    for bad in (unsigned, "not-a-jwt", ""):
        with pytest.raises(TokenRejected):
            verifier.verify(bad)


def test_unknown_signing_key_is_rejected():
    with pytest.raises(TokenRejected):
        verifier_for(FakeSupabase(Signer("key-1"))).verify(Signer("other-kid").token())


def test_old_shared_secret_tokens_are_left_to_supabase():
    token = jwt.encode({"sub": USER}, "secret" * 8, algorithm="HS256")
    with pytest.raises(LocalVerificationUnavailable):
        verifier_for(FakeSupabase(Signer())).verify(token)


def test_project_without_asymmetric_keys_is_left_to_supabase():
    with pytest.raises(LocalVerificationUnavailable):
        verifier_for(FakeSupabase()).verify(Signer().token())  # empty key set


# --- the key cache ---------------------------------------------------------------

def test_keys_are_downloaded_once_for_many_requests():
    signer, fake = Signer(), FakeSupabase(Signer())
    fake.signers = [signer]
    verifier = verifier_for(fake)
    for _ in range(50):
        verifier.verify(signer.token())
    assert fake.calls == 1  # no network call per request


def test_keys_are_downloaded_again_after_the_ttl():
    signer, clock = Signer(), Clock()
    fake = FakeSupabase(signer)
    verifier = verifier_for(fake, clock, ttl=3600)
    verifier.verify(signer.token())
    clock.now += 3601
    verifier.verify(signer.token())
    assert fake.calls == 2


def test_key_rotation_is_picked_up_but_garbage_cannot_cause_a_download_storm():
    old, new, clock = Signer("old"), Signer("new"), Clock()
    fake = FakeSupabase(old)
    verifier = verifier_for(fake, clock, cooldown=30)
    verifier.verify(old.token())
    fake.signers = [old, new]  # Supabase rotates the key
    clock.now += 31  # the cooldown after the first download has passed
    for _ in range(20):
        with pytest.raises(TokenRejected):
            verifier.verify(Signer("junk").token())
    assert fake.calls == 2  # the first download plus ONE refresh, not 21
    assert verifier.verify(new.token()) == USER  # the rotated key came with that refresh
    assert fake.calls == 2


def test_cached_keys_keep_working_when_supabase_is_down():
    signer, clock = Signer(), Clock()
    fake = FakeSupabase(signer)
    verifier = verifier_for(fake, clock, ttl=3600, cooldown=30)
    verifier.verify(signer.token())
    fake.fail = True
    clock.now += 7200
    assert verifier.verify(signer.token()) == USER


def test_when_the_keys_cannot_be_downloaded_at_all_supabase_is_asked():
    fake = FakeSupabase(Signer())
    fake.fail = True
    with pytest.raises(LocalVerificationUnavailable):
        verifier_for(fake).verify(Signer().token())


# --- get_current_user ------------------------------------------------------------

@pytest.fixture
def wired(monkeypatch):
    signer = Signer()
    fake = FakeSupabase(signer)
    monkeypatch.setattr(auth, "_verifiers", {})
    monkeypatch.setattr(auth, "get_verifier", lambda settings: verifier_for(fake))
    remote = []
    monkeypatch.setattr(auth, "_ask_supabase", lambda token, settings: remote.append(token) or None)
    settings = Settings(_env_file=None, supabase_url=URL, supabase_key="anon")
    return signer, settings, remote


def call(token: str, settings: Settings):
    return get_current_user(HTTPAuthorizationCredentials(scheme="Bearer", credentials=token), settings)


def test_valid_token_is_accepted_without_asking_supabase(wired):
    signer, settings, remote = wired
    user = call(signer.token(), settings)
    assert user.id == USER
    assert remote == []


def test_bad_token_gets_401_without_asking_supabase(wired):
    signer, settings, remote = wired
    with pytest.raises(HTTPException) as caught:
        call(signer.token(exp=int(time.time()) - 60), settings)
    assert caught.value.status_code == 401
    assert remote == []


def test_old_tokens_are_checked_with_supabase_as_before(wired):
    _, settings, remote = wired
    token = jwt.encode({"sub": USER}, "secret" * 8, algorithm="HS256")
    with pytest.raises(HTTPException) as caught:
        call(token, settings)
    assert caught.value.status_code == 401
    assert remote == [token]


def test_local_check_can_be_switched_off(wired):
    signer, settings, remote = wired
    off = settings.model_copy(update={"jwks_local_verify": False})
    with pytest.raises(HTTPException):
        call(signer.token(), off)  # the fake Supabase answer is "not known"
    assert len(remote) == 1


def test_missing_token_gets_401():
    settings = Settings(_env_file=None, supabase_url=URL, supabase_key="anon")
    with pytest.raises(HTTPException) as caught:
        get_current_user(None, settings)
    assert caught.value.status_code == 401


# --- the requirement: under 50 ms on average ---------------------------------------

def test_verification_takes_well_under_50_ms_on_average():
    signer = Signer()
    verifier = verifier_for(FakeSupabase(signer))
    token = signer.token()
    verifier.verify(token)  # the first call downloads the keys; the requirement is about the normal case
    runs = 300
    start = time.perf_counter()
    for _ in range(runs):
        verifier.verify(token)
    average_ms = (time.perf_counter() - start) / runs * 1000
    assert average_ms < 50, f"average {average_ms:.2f} ms"
