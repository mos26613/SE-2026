"""Connecting a student's Google account (User Story 4.4.1, AB#31).

The flow (docs/security/google-oauth.md):

1. GET /api/google/connect (logged in): the backend builds Google's consent URL. Its `state` is
   encrypted and holds the student's id, an expiry and the PKCE code verifier.
2. Google sends the browser back to the dashboard (/google/callback?code=...&state=...).
3. The dashboard sends code and state to POST /api/google/callback with the student's login token.
   The backend checks that the state is valid, not expired and belongs to the same student,
   exchanges the code for tokens, and saves the refresh token encrypted.
4. POST /api/google/disconnect revokes the token at Google and deletes it.

Why the callback goes through the dashboard: the browser coming back from Google carries no login
token, so the backend could not act as the student, and Row Level Security would block the write.
This way every database call acts as the student, as everywhere else in the app.

Security notes:
- Scope: calendar.app.created only. The app can create its own calendar ("Moodle deadlines") and
  manage the events in it, and cannot read or change the student's other calendars.
- The refresh token is encrypted with GOOGLE_TOKEN_ENCRYPTION_KEY (Fernet: AES-128-CBC + HMAC-SHA256)
  before it reaches the database. The key lives only in the server's environment, never in the database.
- PKCE (S256): an intercepted code is useless without the verifier, which only the server can read.
- Codes, tokens and the state are never logged.
"""
from __future__ import annotations

import base64
import hashlib
import json
import logging
import secrets
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Protocol
from urllib.parse import urlencode

import httpx
import jwt
from cryptography.fernet import Fernet, InvalidToken

from .config import Settings

log = logging.getLogger("task-api")

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"

CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created"
SCOPES = ("openid", "email", CALENDAR_SCOPE)
STATE_TTL_SECONDS = 10 * 60  # the student has 10 minutes to finish at Google

# Messages the dashboard shows as they are.
NOT_CONFIGURED_MESSAGE = "Connecting a Google account is not available right now."
INVALID_STATE_MESSAGE = "This connection link is invalid or has expired. Please click Connect again."
CALENDAR_NOT_GRANTED_MESSAGE = (
    "Google Calendar access was not allowed. Please click Connect again and allow access to the calendar."
)
NO_REFRESH_TOKEN_MESSAGE = "Google did not grant lasting access. Please click Connect again."
GOOGLE_FAILED_MESSAGE = "Google could not complete the connection. Please try again."


class GoogleOAuthError(Exception):
    """A problem to show the student, with the HTTP status to answer with."""

    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def is_configured(settings: Settings) -> bool:
    return bool(settings.google_client_id and settings.google_client_secret and settings.google_token_encryption_key)


def _fernet(settings: Settings) -> Fernet:
    try:
        return Fernet(settings.google_token_encryption_key.encode())
    except (ValueError, TypeError) as e:
        # Never echo the key. A wrong key is a server setup problem, not the student's.
        raise GoogleOAuthError(NOT_CONFIGURED_MESSAGE, 503) from e


# --- encrypting the refresh token ----------------------------------------------------------------


def encrypt_token(token: str, settings: Settings) -> str:
    return _fernet(settings).encrypt(token.encode()).decode()


def decrypt_token(ciphertext: str, settings: Settings) -> str:
    """For the export stories (4.4.2-4.4.4) and for disconnecting."""
    try:
        return _fernet(settings).decrypt(ciphertext.encode()).decode()
    except InvalidToken as e:
        # The key was changed, or the value was not written by this server.
        raise GoogleOAuthError("The saved Google connection can no longer be read. Please connect again.", 409) from e


# --- state and PKCE ------------------------------------------------------------------------------


def _code_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def build_authorization_url(user_id: str, settings: Settings) -> str:
    """Google's consent URL for this student. Raises GoogleOAuthError(503) when not configured."""
    if not is_configured(settings):
        raise GoogleOAuthError(NOT_CONFIGURED_MESSAGE, 503)
    verifier = secrets.token_urlsafe(64)  # 86 characters, within PKCE's 43-128
    state = _fernet(settings).encrypt(
        json.dumps({"purpose": "google-connect", "uid": user_id, "v": verifier}).encode()
    ).decode()
    params = {
        "client_id": settings.google_client_id,
        "redirect_uri": settings.google_redirect_uri,
        "response_type": "code",
        "scope": " ".join(SCOPES),
        "state": state,
        "code_challenge": _code_challenge(verifier),
        "code_challenge_method": "S256",
        # A refresh token on every connect, also for a student who allowed access before.
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "false",
    }
    return f"{AUTH_URL}?{urlencode(params)}"


def read_state(state: str, user_id: str, settings: Settings) -> str:
    """The PKCE verifier from a state made for this student in the last 10 minutes."""
    try:
        data = json.loads(_fernet(settings).decrypt(state.encode(), ttl=STATE_TTL_SECONDS))
    except (InvalidToken, ValueError, TypeError) as e:
        raise GoogleOAuthError(INVALID_STATE_MESSAGE) from e
    if data.get("purpose") != "google-connect" or data.get("uid") != user_id or not data.get("v"):
        # Made for another student: someone tried to finish a connection that is not theirs.
        raise GoogleOAuthError(INVALID_STATE_MESSAGE)
    return data["v"]


# --- talking to Google -----------------------------------------------------------------------------


class GoogleClient(Protocol):
    def exchange_code(self, code: str, verifier: str) -> dict: ...

    def revoke(self, token: str) -> None: ...


class HttpGoogleClient:
    """Google's OAuth endpoints over HTTPS. Tests pass a fake instead."""

    def __init__(self, settings: Settings, http: httpx.Client | None = None) -> None:
        self._settings = settings
        self._http = http  # tests pass a client with a mock transport; otherwise one per call, closed after it

    def _post(self, url: str, data: dict) -> httpx.Response:
        if self._http is not None:
            return self._http.post(url, data=data)
        with httpx.Client(timeout=httpx.Timeout(10.0, connect=5.0)) as http:
            return http.post(url, data=data)

    def exchange_code(self, code: str, verifier: str) -> dict:
        try:
            response = self._post(
                TOKEN_URL,
                {
                    "code": code,
                    "client_id": self._settings.google_client_id,
                    "client_secret": self._settings.google_client_secret,
                    "redirect_uri": self._settings.google_redirect_uri,
                    "grant_type": "authorization_code",
                    "code_verifier": verifier,
                },
            )
        except httpx.HTTPError as e:
            log.warning("Google token exchange failed: %s", type(e).__name__)
            raise GoogleOAuthError(GOOGLE_FAILED_MESSAGE, 502) from None
        if response.status_code == 400:
            # invalid_grant: the code was used already, expired, or does not match the verifier.
            log.info("Google refused the authorization code (%s)", _error_code(response))
            raise GoogleOAuthError(INVALID_STATE_MESSAGE)
        if response.status_code != 200:
            log.warning("Google token exchange answered HTTP %s", response.status_code)
            raise GoogleOAuthError(GOOGLE_FAILED_MESSAGE, 502)
        return response.json()

    def revoke(self, token: str) -> None:
        try:
            response = self._post(REVOKE_URL, {"token": token})
        except httpx.HTTPError as e:
            log.warning("Google token revoke failed: %s", type(e).__name__)
            return
        if response.status_code not in (200, 400):  # 400: the token was already revoked or expired
            log.warning("Google token revoke answered HTTP %s", response.status_code)


def _error_code(response: httpx.Response) -> str:
    try:
        return str(response.json().get("error", "unknown"))[:40]
    except ValueError:
        return "unknown"


# --- the connection -------------------------------------------------------------------------------


@dataclass(frozen=True)
class Connection:
    google_email: str | None
    refresh_token_encrypted: str
    scopes: str
    connected_at: datetime
    # The app's own "Moodle deadlines" calendar in this account, once created (US 3.4.1, google_calendar.py).
    calendar_id: str | None = None
    # US 4.4.4 (AB#459): Google refused the saved token (the access was removed or expired). The sync
    # stops calling Google until the student connects again; a new connection starts with False.
    reconnect_needed: bool = False
    # When the sync last found the calendar up to date with Moodle (the status panel's "last sync").
    calendar_checked_at: datetime | None = None
    # When the student last dismissed the "updated because Moodle changed" notice.
    notices_seen_at: datetime | None = None


def connection_from_tokens(tokens: dict, settings: Settings) -> Connection:
    """Check what Google granted and build the row to save (refresh token encrypted)."""
    granted = set(str(tokens.get("scope", "")).split())
    if CALENDAR_SCOPE not in granted:
        # Google's consent screen lets the student untick the calendar permission.
        raise GoogleOAuthError(CALENDAR_NOT_GRANTED_MESSAGE)
    refresh_token = tokens.get("refresh_token")
    if not refresh_token:
        raise GoogleOAuthError(NO_REFRESH_TOKEN_MESSAGE)
    return Connection(
        google_email=_email_from_id_token(tokens.get("id_token")),
        refresh_token_encrypted=encrypt_token(refresh_token, settings),
        scopes=" ".join(sorted(granted)),
        connected_at=datetime.now(timezone.utc),
    )


def _email_from_id_token(id_token: str | None) -> str | None:
    # The id_token came straight from Google's token endpoint over HTTPS, so (as OpenID Connect allows)
    # its signature is not checked again. It is only used to show which account is connected.
    if not id_token:
        return None
    try:
        claims = jwt.decode(id_token, options={"verify_signature": False})
    except jwt.PyJWTError:
        return None
    email = claims.get("email")
    return email if isinstance(email, str) and claims.get("email_verified", True) else None
