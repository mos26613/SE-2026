"""Student registration (US 1.1.1, AB#183), sign-in (US 1.1.2, AB#188) and password reset (US 1.1.3, AB#189).

POST /api/auth/signup creates the student in Supabase Auth. Supabase then sends the
verification email (the "Confirm email" setting in the Supabase dashboard must be on).
The `users` profile row is created by the on_auth_user_created trigger in the database.

Password reset:
  POST /api/auth/reset-password-request  {email}  -> Supabase emails a link (valid 1 hour, set in the
      Supabase dashboard). The answer is the same whether or not the email is registered.
  The link opens the dashboard at /reset-password with a recovery token in the address.
  POST /api/auth/reset-password-confirm  {access_token, password}  -> sets the new password and signs
      the student out on every device. If the password was changed but the sign-out on the other devices
      failed, the answer is still 200, with signed_out_everywhere=false and a message that says so.

Sign-in, for clients that cannot use supabase-js (the Chrome extension):
  POST /api/auth/login    {email, password}   -> {access_token, refresh_token, expires_in, expires_at, ...}
  POST /api/auth/refresh  {refresh_token}     -> a new pair. A refresh token works once (Supabase rotates it).
  The access token goes in `Authorization: Bearer <access_token>` and is checked by app/auth.py (US 1.1.4).

In dev mode (no SUPABASE_URL) emails, passwords and tokens are kept in memory so the endpoints can be tried
from /docs and tested without a database or an email provider.
"""
import logging
import re
import secrets
import time
from typing import Callable, Literal, Protocol

from fastapi import APIRouter, Depends, HTTPException, Response, status
import httpx
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from ..auth import DEV_USER_ID
from ..config import Settings, get_settings

log = logging.getLogger("task-api")

router = APIRouter(prefix="/api/auth", tags=["auth"])

PASSWORD_RULES = "Password must be at least 8 characters and contain at least one uppercase letter and one digit"
DUPLICATE_EMAIL_MESSAGE = "An account with this email already exists. Try logging in instead."


def check_password_rules(value: str) -> str:
    if len(value) < 8 or not re.search(r"[A-Z]", value) or not re.search(r"\d", value):
        raise ValueError(PASSWORD_RULES)
    if len(value.encode()) > 72:
        raise ValueError("Password must be at most 72 bytes long")
    return value


class SignupRequest(BaseModel):
    email: EmailStr
    password: str  # at most 72 bytes: the longest password Supabase Auth accepts

    @field_validator("email")
    @classmethod
    def lowercase_email(cls, value: str) -> str:
        return value.lower()

    @field_validator("password")
    @classmethod
    def check_strength(cls, value: str) -> str:
        return check_password_rules(value)


class SignupResponse(BaseModel):
    message: str
    email: EmailStr


class EmailAlreadyRegistered(Exception):
    pass


class SignupRejected(Exception):
    """Supabase refused the signup for a reason the student can act on."""

    def __init__(self, message: str, status_code: int = status.HTTP_400_BAD_REQUEST) -> None:
        super().__init__(message)
        self.status_code = status_code


class Registrar(Protocol):
    def sign_up(self, email: str, password: str) -> None: ...


class MemoryRegistrar:
    """Dev mode and tests: remembers emails until the server restarts."""

    def __init__(self) -> None:
        self.emails: set[str] = set()
        # Dev mode only, so that POST /api/auth/login works after a dev signup. Never used with Supabase.
        self.passwords: dict[str, str] = {}

    def sign_up(self, email: str, password: str) -> None:
        if email in self.emails:
            raise EmailAlreadyRegistered(email)
        self.emails.add(email)
        self.passwords[email] = password


class SupabaseRegistrar:
    def __init__(self, settings: Settings) -> None:
        from supabase import create_client

        # The anon key is enough: Supabase Auth sends the verification email itself.
        self._client = create_client(settings.supabase_url, settings.supabase_key)
        # Where the link in the verification email sends the student. Empty = the "Site URL" set in
        # the Supabase dashboard. Supabase only accepts addresses listed under Redirect URLs there.
        self._redirect_to = settings.frontend_url

    def sign_up(self, email: str, password: str) -> None:
        credentials = {"email": email, "password": password}
        if self._redirect_to:
            credentials["options"] = {"email_redirect_to": self._redirect_to}
        try:
            result = self._client.auth.sign_up(credentials)
        except Exception as exc:  # the Supabase client raises its own error types
            code = getattr(exc, "code", None)
            http_status = getattr(exc, "status", None)
            if code in ("user_already_exists", "email_exists"):
                raise EmailAlreadyRegistered(email) from exc
            if code == "weak_password":
                raise SignupRejected(PASSWORD_RULES) from exc
            if http_status == 429 or code in ("over_email_send_rate_limit", "over_request_rate_limit"):
                raise SignupRejected("Too many attempts. Please wait a minute and try again.", 429) from exc
            raise

        # When "Confirm email" is on, Supabase hides duplicates: it returns a user with no
        # identities instead of an error, so an existing account is detected here.
        user = result.user if result else None
        if user is not None and user.identities is not None and len(user.identities) == 0:
            raise EmailAlreadyRegistered(email)


# One shared in-memory registrar for dev mode.
_memory_registrar = MemoryRegistrar()


def get_registrar(settings: Settings = Depends(get_settings)) -> Registrar:
    if settings.dev_mode:
        return _memory_registrar
    return SupabaseRegistrar(settings)


@router.post("/signup", response_model=SignupResponse, status_code=status.HTTP_201_CREATED)
def signup(body: SignupRequest, registrar: Registrar = Depends(get_registrar)):
    """Register a new student. A verification link is sent to the email address."""
    try:
        registrar.sign_up(body.email, body.password)
    except EmailAlreadyRegistered:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, DUPLICATE_EMAIL_MESSAGE)
    except SignupRejected as exc:
        raise HTTPException(exc.status_code, str(exc))
    except Exception:
        log.exception("Signup failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not create the account. Please try again later.")

    return SignupResponse(
        message="Account created. Check your email and click the verification link to finish.",
        email=body.email,
    )


# --- Password reset (US 1.1.3, AB#189) ---------------------------------------

RESET_REQUEST_MESSAGE = (
    "If an account exists for this email, a password reset link has been sent. The link is valid for 1 hour."
)
INVALID_RESET_LINK_MESSAGE = "This reset link is invalid or has expired. Please request a new one."
SAME_PASSWORD_MESSAGE = "The new password must be different from your current password."
RESET_DONE_MESSAGE = "Password changed. Please sign in with your new password."
RESET_DONE_NOT_SIGNED_OUT_MESSAGE = (
    "Password changed, but we could not sign you out on your other devices. They stay signed in until their "
    "session expires (up to 1 hour). Sign in with your new password."
)
RESET_LINK_LIFETIME_SECONDS = 3600  # documentation for the dev-mode resetter; Supabase decides in production


class ResetRequest(BaseModel):
    email: EmailStr

    @field_validator("email")
    @classmethod
    def lowercase_email(cls, value: str) -> str:
        return value.lower()


class ResetRequestResponse(BaseModel):
    message: str


class ResetConfirm(BaseModel):
    access_token: str  # the recovery token from the link in the email
    password: str

    @field_validator("password")
    @classmethod
    def check_strength(cls, value: str) -> str:
        return check_password_rules(value)


class ResetConfirmResponse(BaseModel):
    message: str
    # False when the password was changed but the other devices could not be signed out (they stay signed
    # in until their session expires, at most one hour).
    signed_out_everywhere: bool = True


class InvalidResetToken(Exception):
    """The recovery token is wrong, already used, or older than its lifetime."""


class SamePassword(Exception):
    pass


class PasswordResetter(Protocol):
    def request_reset(self, email: str) -> None: ...

    def confirm_reset(self, token: str, password: str) -> bool:
        """Change the password. True if every other session was signed out too, False if that step failed."""
        ...


class MemoryResetter:
    """Dev mode and tests: reset tokens live in memory and expire after `lifetime` seconds."""

    def __init__(
        self,
        known_emails: Callable[[], set[str]] = lambda: set(),
        lifetime: float = RESET_LINK_LIFETIME_SECONDS,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._known_emails = known_emails
        self._lifetime = lifetime
        self._clock = clock
        self._tokens: dict[str, tuple[str, float]] = {}  # token -> (email, expires_at)
        self.passwords: dict[str, str] = {}  # email -> latest password set through a reset
        self.signed_out: list[str] = []  # emails signed out on all devices

    def request_reset(self, email: str) -> None:
        if email not in self._known_emails():
            return  # same outward behaviour as for a registered email
        token = secrets.token_urlsafe(32)
        self._tokens[token] = (email, self._clock() + self._lifetime)
        log.info("DEV MODE reset token for %s: %s (no email is sent)", email, token)

    def confirm_reset(self, token: str, password: str) -> bool:
        entry = self._tokens.get(token)
        if entry is None or self._clock() >= entry[1]:
            self._tokens.pop(token, None)
            raise InvalidResetToken()
        email, _ = entry
        if self.passwords.get(email) == password:
            raise SamePassword()
        del self._tokens[token]  # a reset link works once
        self.passwords[email] = password
        self.signed_out.append(email)
        return True

    def latest_token(self, email: str) -> str | None:
        """The newest unused, unexpired reset token for `email`: what the email would carry (dev mode only)."""
        now = self._clock()
        found = [(expires, token) for token, (e, expires) in self._tokens.items() if e == email and expires > now]
        return max(found)[1] if found else None


NO_FRONTEND_URL_WARNING = (
    "FRONTEND_URL is not set: the password reset and verification emails will link to the Supabase "
    "'Site URL' (the home page), not to /reset-password. Set FRONTEND_URL to the dashboard's address "
    "(http://localhost:3000 with docker compose) and list it under Redirect URLs in Supabase."
)


def warn_if_no_frontend_url(settings: Settings) -> bool:
    """Log a warning on startup when emails would not link back to the dashboard. True if it warned."""
    if settings.dev_mode or settings.frontend_url.strip():
        return False
    log.warning(NO_FRONTEND_URL_WARNING)
    return True


class SupabaseResetter:
    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None) -> None:
        from supabase import ClientOptions, create_client

        self._transport = transport  # tests pass a fake network here

        # The implicit flow: the link in the email carries the token itself
        # (/reset-password#access_token=...&type=recovery), which the reset page reads and sends back to
        # confirm_reset. The library's default, PKCE, sends ?code=pkce_... instead, which can only be
        # exchanged by the program that made the request, with a secret it kept: the reset page, in the
        # student's browser, cannot do that, so the reset could never finish.
        self._client = create_client(
            settings.supabase_url, settings.supabase_key, options=ClientOptions(flow_type="implicit")
        )
        self._auth_url = settings.supabase_url.rstrip("/") + "/auth/v1"
        self._key = settings.supabase_key
        # The page that asks for the new password. It must be listed under
        # Authentication -> URL Configuration -> Redirect URLs in Supabase.
        base = settings.frontend_url.rstrip("/")
        self._redirect_to = f"{base}/reset-password" if base else ""

    def request_reset(self, email: str) -> None:
        # Without FRONTEND_URL, Supabase sends the student to its "Site URL", the home page, and not to
        # the reset page (warn_if_no_frontend_url logs this on startup).
        options = {"redirect_to": self._redirect_to} if self._redirect_to else {}
        try:
            self._client.auth.reset_password_for_email(email, options)
        except Exception as exc:
            http_status = getattr(exc, "status", None)
            code = getattr(exc, "code", None)
            if http_status == 429 or code in ("over_email_send_rate_limit", "over_request_rate_limit"):
                raise SignupRejected("Too many attempts. Please wait a minute and try again.", 429) from exc
            raise

    def confirm_reset(self, token: str, password: str) -> bool:
        headers = {"apikey": self._key, "Authorization": f"Bearer {token}"}
        with httpx.Client(timeout=15, transport=self._transport) as http:
            response = http.put(f"{self._auth_url}/user", headers=headers, json={"password": password})
            if response.status_code == 422 and _error_code(response) == "same_password":
                raise SamePassword()
            if response.status_code in (400, 401, 403):
                raise InvalidResetToken()  # expired, malformed or already revoked token
            response.raise_for_status()
            # Every other device must log in again with the new password: revoke all refresh tokens.
            # (An access token that was already issued stays valid until it expires, at most 1 hour.)
            # The password is already changed here, so a failure of this step is reported, not raised:
            # an error answer would make the student retry a reset that already worked.
            try:
                logout = http.post(f"{self._auth_url}/logout", params={"scope": "global"}, headers=headers)
            except httpx.HTTPError:
                log.exception("Password changed but signing out other sessions failed")
                return False
            if logout.status_code >= 400:
                log.error("Password changed but signing out other sessions failed (HTTP %s)", logout.status_code)
                return False
            return True


def _error_code(response: httpx.Response) -> str | None:
    try:
        return response.json().get("error_code")
    except ValueError:
        return None


# One shared in-memory resetter for dev mode. It knows the emails registered in dev mode.
_memory_resetter = MemoryResetter(known_emails=lambda: _memory_registrar.emails)


def get_resetter(settings: Settings = Depends(get_settings)) -> PasswordResetter:
    if settings.dev_mode:
        return _memory_resetter
    return SupabaseResetter(settings)


@router.post("/reset-password-request", response_model=ResetRequestResponse)
def reset_password_request(body: ResetRequest, resetter: PasswordResetter = Depends(get_resetter)):
    """Send a password reset link. The answer never says whether the email is registered."""
    try:
        resetter.request_reset(body.email)
    except SignupRejected as exc:
        raise HTTPException(exc.status_code, str(exc))
    except Exception:
        # Logged, but the caller still gets the generic answer: an error here must not reveal anything.
        log.exception("Password reset request failed")
    return ResetRequestResponse(message=RESET_REQUEST_MESSAGE)


@router.get("/dev/reset-link", include_in_schema=False)
def dev_reset_link(email: EmailStr, settings: Settings = Depends(get_settings)):
    """Dev mode only: the reset token that the email would have carried, since dev mode sends no email.

    The system tests (frontend/e2e/password-reset.e2e.js) open the reset page with it, like the link in
    the email. With SUPABASE_URL set (staging, production) this does not exist: 404, like any unknown path.
    """
    if not settings.dev_mode:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not Found")
    token = _memory_resetter.latest_token(email.lower())
    if token is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No reset link was requested for this email")
    return {"access_token": token}


@router.post("/reset-password-confirm", response_model=ResetConfirmResponse)
def reset_password_confirm(body: ResetConfirm, resetter: PasswordResetter = Depends(get_resetter)):
    """Set the new password with the token from the email link, and sign the student out everywhere."""
    try:
        signed_out_everywhere = resetter.confirm_reset(body.access_token, body.password)
    except InvalidResetToken:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, INVALID_RESET_LINK_MESSAGE)
    except SamePassword:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, SAME_PASSWORD_MESSAGE)
    except Exception:
        log.exception("Password reset failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not change the password. Please try again later.")
    return ResetConfirmResponse(
        message=RESET_DONE_MESSAGE if signed_out_everywhere else RESET_DONE_NOT_SIGNED_OUT_MESSAGE,
        signed_out_everywhere=signed_out_everywhere,
    )


# --- Sign-in and token refresh (US 1.1.2, AB#188) ------------------------------

INVALID_CREDENTIALS_MESSAGE = "Incorrect email or password."
EMAIL_NOT_CONFIRMED_MESSAGE = "Please verify your email first: click the link we sent you when you signed up."
SESSION_EXPIRED_MESSAGE = "Your session has expired. Please sign in again."
TOO_MANY_ATTEMPTS_MESSAGE = "Too many attempts. Please wait a minute and try again."
LOGIN_FAILED_MESSAGE = "Could not sign in right now. Please try again later."
REFRESH_FAILED_MESSAGE = "Could not refresh the session right now. Please try again later."
DEV_TOKEN_LIFETIME_SECONDS = 3600  # Supabase's default access token lifetime; Supabase decides in production

# Token answers must never be stored by a browser or a proxy (RFC 6749, section 5.1).
NO_STORE_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache"}


class LoginRequest(BaseModel):
    model_config = ConfigDict(
        json_schema_extra={"example": {"email": "student@example.com", "password": "Secret123"}}
    )

    email: EmailStr
    password: str = Field(..., min_length=1, max_length=200)  # the rules are checked at signup, not here

    @field_validator("email")
    @classmethod
    def lowercase_email(cls, value: str) -> str:
        return value.lower()


class RefreshRequest(BaseModel):
    refresh_token: str = Field(
        ..., min_length=1, max_length=2000, description="From the last /login or /refresh answer"
    )


class TokenResponse(BaseModel):
    """What /login and /refresh return. Send `access_token` as `Authorization: Bearer <access_token>`."""

    access_token: str = Field(..., description="A JWT signed by Supabase; its `sub` claim is the student's user id")
    refresh_token: str = Field(..., description="Exchange it at /api/auth/refresh for a new pair. Works once")
    token_type: Literal["bearer"] = "bearer"
    expires_in: int = Field(..., description="Seconds until the access token expires")
    expires_at: int = Field(..., description="When the access token expires, as a Unix timestamp")
    user_id: str = Field(..., description="The student's user id (the token's `sub` claim)")
    email: str | None = None


class InvalidCredentials(Exception):
    pass


class EmailNotConfirmed(Exception):
    pass


class InvalidRefreshToken(Exception):
    """Unknown, already used, or revoked (for example by a password reset)."""


class Authenticator(Protocol):
    def sign_in(self, email: str, password: str) -> TokenResponse: ...

    def refresh(self, refresh_token: str) -> TokenResponse: ...


class SupabaseAuthenticator:
    """Calls Supabase Auth's token endpoint directly.

    Supabase limits token requests per IP address. All students reach Supabase through this server,
    so that limit is shared by everyone; when it is hit the answer is 429.
    """

    def __init__(
        self,
        settings: Settings,
        transport: httpx.BaseTransport | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._transport = transport  # tests pass a fake network here
        self._clock = clock
        self._token_url = settings.supabase_url.rstrip("/") + "/auth/v1/token"
        self._key = settings.supabase_key

    def sign_in(self, email: str, password: str) -> TokenResponse:
        response = self._post("password", {"email": email, "password": password})
        if response.status_code in (400, 401, 403):
            if _is_email_not_confirmed(response):
                raise EmailNotConfirmed()
            raise InvalidCredentials()
        return self._session(response)

    def refresh(self, refresh_token: str) -> TokenResponse:
        response = self._post("refresh_token", {"refresh_token": refresh_token})
        if response.status_code in (400, 401, 403):
            raise InvalidRefreshToken()
        return self._session(response)

    def _post(self, grant_type: str, body: dict) -> httpx.Response:
        with httpx.Client(timeout=15, transport=self._transport) as http:
            response = http.post(
                self._token_url,
                params={"grant_type": grant_type},
                headers={"apikey": self._key},
                json=body,
            )
        if response.status_code == 429:
            raise SignupRejected(TOO_MANY_ATTEMPTS_MESSAGE, status.HTTP_429_TOO_MANY_REQUESTS)
        return response

    def _session(self, response: httpx.Response) -> TokenResponse:
        response.raise_for_status()
        data = response.json()
        user = data.get("user") or {}
        expires_in = int(data["expires_in"])
        return TokenResponse(
            access_token=data["access_token"],
            refresh_token=data["refresh_token"],
            expires_in=expires_in,
            expires_at=int(data.get("expires_at") or self._clock() + expires_in),
            user_id=user["id"],
            email=user.get("email"),
        )


def _is_email_not_confirmed(response: httpx.Response) -> bool:
    # Newer Supabase versions send {"error_code": "email_not_confirmed"}, older ones only a message.
    if _error_code(response) == "email_not_confirmed":
        return True
    try:
        data = response.json()
    except ValueError:
        return False
    text = " ".join(str(data.get(k, "")) for k in ("msg", "message", "error_description"))
    return "not confirmed" in text.lower()


class MemoryAuthenticator:
    """Dev mode and tests: signs in students registered in dev mode, with tokens kept in memory.

    Every dev student gets DEV_USER_ID, like every request in dev mode (see app/auth.py).
    """

    def __init__(
        self,
        password_of: Callable[[str], str | None],
        lifetime: int = DEV_TOKEN_LIFETIME_SECONDS,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._password_of = password_of
        self._lifetime = lifetime
        self._clock = clock
        self._refresh_tokens: dict[str, str] = {}  # refresh token -> email

    def sign_in(self, email: str, password: str) -> TokenResponse:
        expected = self._password_of(email)
        if expected is None or not secrets.compare_digest(expected.encode(), password.encode()):
            raise InvalidCredentials()
        return self._issue(email)

    def refresh(self, refresh_token: str) -> TokenResponse:
        email = self._refresh_tokens.pop(refresh_token, None)  # a refresh token works once
        if email is None:
            raise InvalidRefreshToken()
        return self._issue(email)

    def _issue(self, email: str) -> TokenResponse:
        refresh_token = "dev-refresh-" + secrets.token_urlsafe(24)
        self._refresh_tokens[refresh_token] = email
        return TokenResponse(
            access_token="dev-access-" + secrets.token_urlsafe(24),
            refresh_token=refresh_token,
            expires_in=self._lifetime,
            expires_at=int(self._clock()) + self._lifetime,
            user_id=DEV_USER_ID,
            email=email,
        )


# One shared in-memory authenticator for dev mode: a password set through a dev reset wins over the signup one.
_memory_authenticator = MemoryAuthenticator(
    password_of=lambda email: _memory_resetter.passwords.get(email) or _memory_registrar.passwords.get(email)
)


def get_authenticator(settings: Settings = Depends(get_settings)) -> Authenticator:
    if settings.dev_mode:
        return _memory_authenticator
    return SupabaseAuthenticator(settings)


def _error(description: str, detail: str) -> dict:
    return {"description": description, "content": {"application/json": {"example": {"detail": detail}}}}


@router.post(
    "/login",
    response_model=TokenResponse,
    responses={
        401: _error("Wrong email or password (the answer does not say which)", INVALID_CREDENTIALS_MESSAGE),
        403: _error("The email address was not verified yet", EMAIL_NOT_CONFIRMED_MESSAGE),
        429: _error("Too many sign-in attempts", TOO_MANY_ATTEMPTS_MESSAGE),
        502: _error("Supabase Auth could not be reached", LOGIN_FAILED_MESSAGE),
    },
)
def login(body: LoginRequest, response: Response, authenticator: Authenticator = Depends(get_authenticator)):
    """Sign in with email and password.

    Returns an access token (a JWT, about one hour) for `Authorization: Bearer <access_token>` on every
    other `/api` request, and a refresh token for `POST /api/auth/refresh`. The dashboard signs in with
    supabase-js directly; this endpoint is for clients that cannot, such as the Chrome extension.
    """
    try:
        session = authenticator.sign_in(body.email, body.password)
    except InvalidCredentials:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, INVALID_CREDENTIALS_MESSAGE)
    except EmailNotConfirmed:
        raise HTTPException(status.HTTP_403_FORBIDDEN, EMAIL_NOT_CONFIRMED_MESSAGE)
    except SignupRejected as exc:
        raise HTTPException(exc.status_code, str(exc))
    except Exception:
        log.exception("Sign-in failed")  # never logs the password: it is not in the exception
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, LOGIN_FAILED_MESSAGE)
    response.headers.update(NO_STORE_HEADERS)
    return session


@router.post(
    "/refresh",
    response_model=TokenResponse,
    responses={
        401: _error("The refresh token is unknown, already used or revoked: sign in again", SESSION_EXPIRED_MESSAGE),
        429: _error("Too many refresh attempts", TOO_MANY_ATTEMPTS_MESSAGE),
        502: _error("Supabase Auth could not be reached", REFRESH_FAILED_MESSAGE),
    },
)
def refresh(body: RefreshRequest, response: Response, authenticator: Authenticator = Depends(get_authenticator)):
    """Exchange a refresh token for a new access token and a new refresh token.

    Call it shortly before `expires_at`. The old refresh token stops working, so always keep the new one.
    """
    try:
        session = authenticator.refresh(body.refresh_token)
    except InvalidRefreshToken:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, SESSION_EXPIRED_MESSAGE)
    except SignupRejected as exc:
        raise HTTPException(exc.status_code, str(exc))
    except Exception:
        log.exception("Token refresh failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, REFRESH_FAILED_MESSAGE)
    response.headers.update(NO_STORE_HEADERS)
    return session
