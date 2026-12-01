"""Student registration (User Story 1.1.1, AB#183) and password reset (User Story 1.1.3, AB#189).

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

In dev mode (no SUPABASE_URL) emails and reset tokens are kept in memory so the endpoints can be tried
from /docs and tested without a database or an email provider.
"""
import logging
import re
import secrets
import time
from typing import Callable, Protocol

from fastapi import APIRouter, Depends, HTTPException, status
import httpx
from pydantic import BaseModel, EmailStr, field_validator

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

    def sign_up(self, email: str, password: str) -> None:
        if email in self.emails:
            raise EmailAlreadyRegistered(email)
        self.emails.add(email)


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

RESET_REQUEST_MESSAGE = "If an account exists for this email, a password reset link has been sent. The link is valid for 1 hour."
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


class SupabaseResetter:
    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None) -> None:
        from supabase import create_client

        self._transport = transport  # tests pass a fake network here

        self._client = create_client(settings.supabase_url, settings.supabase_key)
        self._auth_url = settings.supabase_url.rstrip("/") + "/auth/v1"
        self._key = settings.supabase_key
        # The page that asks for the new password. It must be listed under
        # Authentication -> URL Configuration -> Redirect URLs in Supabase.
        base = settings.frontend_url.rstrip("/")
        self._redirect_to = f"{base}/reset-password" if base else ""

    def request_reset(self, email: str) -> None:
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
