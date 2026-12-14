"""Connect and disconnect a Google account (User Story 4.4.1, AB#31).

GET  /api/google/status      is a Google account connected? (and which one)
GET  /api/google/connect     Google's consent URL; the dashboard sends the browser there
POST /api/google/callback    {code, state} from Google's redirect: finish the connection
POST /api/google/disconnect  revoke the access at Google and forget the token

All four need the student's login. The flow and its safeguards: app/google_oauth.py and
docs/security/google-oauth.md. Nothing here logs a code, a token or the state.
"""
import logging
from dataclasses import replace
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field

from .. import google_oauth
from ..auth import CurrentUser, get_current_user
from ..config import Settings, get_settings
from ..google_oauth import Connection, GoogleClient, GoogleOAuthError, HttpGoogleClient
from ..google_store import GoogleConnectionStore, MemoryGoogleStore, SupabaseGoogleStore

log = logging.getLogger("task-api")

router = APIRouter(prefix="/api/google", tags=["google"])

DATABASE_FAILED_MESSAGE = "Could not reach the database. Please try again."

_memory_store = MemoryGoogleStore()  # dev mode only


def get_google_store(
    user: CurrentUser = Depends(get_current_user), settings: Settings = Depends(get_settings)
) -> GoogleConnectionStore:
    if settings.dev_mode:
        return _memory_store
    return SupabaseGoogleStore(settings, user.access_token)


def get_google_client(settings: Settings = Depends(get_settings)) -> GoogleClient:
    return HttpGoogleClient(settings)


class GoogleStatus(BaseModel):
    connected: bool
    google_email: str | None = None
    connected_at: datetime | None = None
    available: bool = Field(True, description="False when the server has no Google OAuth settings")
    # The status panel (US 4.4.4, AB#459):
    reconnect_needed: bool = Field(
        False, description="Google refused the saved access (removed or expired): the student must connect again"
    )
    has_calendar: bool = Field(
        False, description='The app\'s "Moodle deadlines" calendar exists; false until the first export'
    )
    calendar_checked_at: datetime | None = Field(
        None, description="When a sync last found the calendar up to date with Moodle"
    )


class AuthorizationUrl(BaseModel):
    authorization_url: str


class CallbackRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=2048)
    state: str = Field(..., min_length=1, max_length=4096)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


def _fail(e: GoogleOAuthError) -> HTTPException:
    return HTTPException(e.status_code, e.message)


def _status(store: GoogleConnectionStore, user_id: str, settings: Settings) -> GoogleStatus:
    try:
        connection = store.get(user_id)
    except Exception:
        log.exception("Reading the Google connection failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, DATABASE_FAILED_MESSAGE)
    available = google_oauth.is_configured(settings)
    if connection is None:
        return GoogleStatus(connected=False, available=available)
    return _connected(connection, available)


def _connected(connection: Connection, available: bool) -> GoogleStatus:
    return GoogleStatus(
        connected=True,
        google_email=connection.google_email,
        connected_at=connection.connected_at,
        available=available,
        reconnect_needed=connection.reconnect_needed,
        has_calendar=connection.calendar_id is not None,
        calendar_checked_at=connection.calendar_checked_at,
    )


@router.get("/status", response_model=GoogleStatus)
def connection_status(
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    store: GoogleConnectionStore = Depends(get_google_store),
) -> GoogleStatus:
    _no_store(response)
    return _status(store, user.id, settings)


@router.get("/connect", response_model=AuthorizationUrl)
def connect(
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
) -> AuthorizationUrl:
    _no_store(response)
    try:
        return AuthorizationUrl(authorization_url=google_oauth.build_authorization_url(user.id, settings))
    except GoogleOAuthError as e:
        raise _fail(e)


@router.post("/callback", response_model=GoogleStatus)
def callback(
    payload: CallbackRequest,
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    store: GoogleConnectionStore = Depends(get_google_store),
    google: GoogleClient = Depends(get_google_client),
) -> GoogleStatus:
    _no_store(response)
    if not google_oauth.is_configured(settings):
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, google_oauth.NOT_CONFIGURED_MESSAGE)
    try:
        verifier = google_oauth.read_state(payload.state, user.id, settings)
        tokens = google.exchange_code(payload.code, verifier)
        connection = google_oauth.connection_from_tokens(tokens, settings)
    except GoogleOAuthError as e:
        raise _fail(e)

    previous = None
    try:
        previous = store.get(user.id)
        if _same_account(previous, connection):
            # The same account again: keep its "Moodle deadlines" calendar (US 3.4.1), so no second one is made.
            # Its last sync time and the notices already seen are kept too (US 4.4.4); reconnect_needed is
            # not: the new token works.
            connection = replace(
                connection,
                calendar_id=previous.calendar_id,
                calendar_checked_at=previous.calendar_checked_at,
                notices_seen_at=previous.notices_seen_at,
            )
        store.save(user.id, connection)
    except Exception:
        log.exception("Saving the Google connection failed")
        # The new token is not saved anywhere: take it back at Google, so no access is left behind. Not when
        # the saved connection is the same Google account: Google's revoke ends the app's whole access to that
        # account, so it would also kill the token that is still saved.
        if not _same_account(previous, connection):
            google.revoke(tokens["refresh_token"])
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, DATABASE_FAILED_MESSAGE)

    if not _same_account(previous, connection):
        # A new or another account: the deadlines added to an old calendar are not in this one (US 3.4.1).
        # Not fatal: the connection is saved, and a stale row only means a deadline shows as added.
        try:
            store.clear_exported(user.id)
        except Exception:
            log.exception("Clearing the list of exported deadlines failed")

    if previous is not None and _different_account(previous, connection):
        # Connecting a different Google account replaces the old one: take back the old account's access.
        # Connecting the same account again must not revoke anything, for the same reason as above.
        _revoke_saved(previous.refresh_token_encrypted, google, settings)
    log.info("Google account connected")
    return _connected(connection, True)


@router.post("/disconnect", response_model=GoogleStatus)
def disconnect(
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    store: GoogleConnectionStore = Depends(get_google_store),
    google: GoogleClient = Depends(get_google_client),
) -> GoogleStatus:
    _no_store(response)
    try:
        connection = store.get(user.id)
        if connection is not None:
            store.delete(user.id)
    except Exception:
        log.exception("Removing the Google connection failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, DATABASE_FAILED_MESSAGE)
    if connection is not None:
        try:
            store.clear_exported(user.id)  # US 3.4.1; not fatal, the connection itself is already gone
        except Exception:
            log.exception("Clearing the list of exported deadlines failed")
        _revoke_saved(connection.refresh_token_encrypted, google, settings)
        log.info("Google account disconnected")
    return GoogleStatus(connected=False, available=google_oauth.is_configured(settings))


def _same_account(previous: Connection | None, connection: Connection) -> bool:
    if previous is None or previous.google_email is None or connection.google_email is None:
        return False
    return previous.google_email.lower() == connection.google_email.lower()


def _different_account(previous: Connection, connection: Connection) -> bool:
    # Only when both e-mails are known: if one is missing we cannot tell, and revoking the same account
    # by mistake would break the new connection. An old access left behind is still listed in the
    # student's Google account (Security, Third-party connections), where they can remove it.
    if previous.google_email is None or connection.google_email is None:
        return False
    return previous.google_email.lower() != connection.google_email.lower()


def _revoke_saved(ciphertext: str, google: GoogleClient, settings: Settings) -> None:
    """Best effort: the row is gone either way, and the student can also remove access in their Google account."""
    try:
        google.revoke(google_oauth.decrypt_token(ciphertext, settings))
    except GoogleOAuthError:
        log.warning("Could not read the old Google token to revoke it")
