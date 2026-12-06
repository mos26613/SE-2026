"""Who is calling?

The extension and the dashboard log the student in with Supabase Auth and send the
token in every request:  Authorization: Bearer <access_token>

The token is checked here, without a network call (US 1.1.4, AB#201): Supabase signs it with a private
key and publishes the matching public key at <SUPABASE_URL>/auth/v1/.well-known/jwks.json (JWKS).
We download that key set once, keep it in memory (JwksCache) and verify the signature, issuer,
audience and expiry locally, which takes well under a millisecond. No valid token -> 401.

Fallback: a project that still signs with the old shared secret (HS256), or a key set that cannot be
fetched and is not cached yet, is checked the old way: we ask Supabase who the token belongs to.
JWKS_LOCAL_VERIFY=false forces that old way for every request.

Trade-off of local checking: a token that was revoked (for example by the global sign-out after a
password reset, US 1.1.3) stays accepted until it expires, at most one hour. Supabase's own check
notices a revoked session at once.

In dev mode (no SUPABASE_URL) everyone is the same test user, so you can try the
API from /docs without logging in.
"""
import logging
import threading
import time
from dataclasses import dataclass
from typing import Callable

import httpx
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .config import Settings, get_settings

log = logging.getLogger("task-api")

DEV_USER_ID = "00000000-0000-0000-0000-000000000001"

_bearer = HTTPBearer(auto_error=False)


@dataclass
class CurrentUser:
    id: str
    access_token: str


ASYMMETRIC_ALGORITHMS = ("ES256", "RS256")


class TokenRejected(Exception):
    """The token is forged, expired, for another project, or signed with an unknown key."""


class LocalVerificationUnavailable(Exception):
    """This token cannot be checked locally (old HS256 project, key set not reachable): ask Supabase."""


class JwksCache:
    """The public signing keys of the Supabase project, kept in memory.

    Keys are downloaded on first use and again after `ttl` seconds. A token signed with a key we do not
    know (a key rotation) triggers a download too, but at most once per `cooldown` seconds, so garbage
    tokens cannot make us hammer Supabase. If a download fails the keys we already have keep working.
    """

    def __init__(
        self,
        url: str,
        ttl: float = 3600,
        cooldown: float = 30,
        clock: Callable[[], float] = time.monotonic,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._url = url
        self._ttl = ttl
        self._cooldown = cooldown
        self._clock = clock
        self._transport = transport
        self._keys: dict[str, object] | None = None  # None = never downloaded
        self._fetched_at = 0.0
        self._last_attempt: float | None = None
        self._lock = threading.Lock()
        self.downloads = 0  # how many times the key set was downloaded (tests, diagnostics)

    def get_key(self, kid: str | None):
        with self._lock:
            now = self._clock()
            known = self._keys is not None and kid in self._keys
            stale = self._keys is None or now - self._fetched_at >= self._ttl
            may_try = self._last_attempt is None or now - self._last_attempt >= self._cooldown
            if (stale or not known) and may_try:
                self._download(now)
            if not self._keys:
                raise LocalVerificationUnavailable("no signing keys available")
            if kid not in self._keys:
                raise TokenRejected("signed with an unknown key")
            return self._keys[kid]

    def _download(self, now: float) -> None:
        self._last_attempt = now
        try:
            with httpx.Client(timeout=5, transport=self._transport) as http:
                response = http.get(self._url)
                response.raise_for_status()
                document = response.json()
            keys = {}
            for jwk in document.get("keys", []):
                if jwk.get("kid") and jwk.get("kty") in ("EC", "RSA"):
                    keys[jwk["kid"]] = jwt.PyJWK(jwk).key
        except Exception:
            log.warning("Could not download the Supabase signing keys (JWKS)", exc_info=True)
            return  # keep whatever we had
        self.downloads += 1
        self._keys = keys
        self._fetched_at = now


class LocalVerifier:
    def __init__(self, settings: Settings, cache: JwksCache | None = None) -> None:
        base = settings.supabase_url.rstrip("/") + "/auth/v1"
        self._issuer = base
        self._audience = settings.jwt_audience
        self._cache = cache or JwksCache(base + "/.well-known/jwks.json", ttl=settings.jwks_cache_seconds)

    def verify(self, token: str) -> str:
        """Return the student's id (the `sub` claim), or raise TokenRejected / LocalVerificationUnavailable."""
        try:
            header = jwt.get_unverified_header(token)
        except jwt.InvalidTokenError as exc:
            raise TokenRejected("not a JWT") from exc
        algorithm = header.get("alg")
        if algorithm == "HS256":
            raise LocalVerificationUnavailable("shared-secret token")
        if algorithm not in ASYMMETRIC_ALGORITHMS:
            raise TokenRejected(f"algorithm {algorithm!r} is not accepted")
        key = self._cache.get_key(header.get("kid"))
        try:
            claims = jwt.decode(
                token,
                key,
                algorithms=[algorithm],
                audience=self._audience,
                issuer=self._issuer,
                options={"require": ["exp", "sub"]},
                leeway=10,
            )
        except jwt.InvalidTokenError as exc:
            raise TokenRejected(str(exc)) from exc
        return str(claims["sub"])


_verifiers: dict[tuple[str, str], LocalVerifier] = {}


def get_verifier(settings: Settings) -> LocalVerifier:
    """One verifier (and key cache) per Supabase project, shared by all requests."""
    key = (settings.supabase_url, settings.jwt_audience)
    if key not in _verifiers:
        _verifiers[key] = LocalVerifier(settings)
    return _verifiers[key]


def _ask_supabase(token: str, settings: Settings) -> str | None:
    """The slow way: Supabase says who the token belongs to. None if it does not accept it."""
    try:
        from supabase import create_client

        client = create_client(settings.supabase_url, settings.supabase_key)
        result = client.auth.get_user(token)
        user = result.user if result else None
    except Exception:
        return None
    return user.id if user is not None else None


def get_current_user(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    settings: Settings = Depends(get_settings),
) -> CurrentUser:
    if settings.dev_mode:
        return CurrentUser(id=DEV_USER_ID, access_token="dev")

    if credentials is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Missing Authorization: Bearer <token> header")

    token = credentials.credentials
    if settings.jwks_local_verify:
        try:
            return CurrentUser(id=get_verifier(settings).verify(token), access_token=token)
        except TokenRejected:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token")
        except LocalVerificationUnavailable:
            pass  # fall through to asking Supabase

    user_id = _ask_supabase(token, settings)
    if user_id is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token")
    return CurrentUser(id=user_id, access_token=token)
