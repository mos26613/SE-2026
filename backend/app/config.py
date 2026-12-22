"""App settings, read from environment variables or a .env file.

Nothing secret lives in the code. Copy .env.example (at the repo root) to .env and fill it in.
Docker Compose passes the root .env to the container; when you run the backend directly
from the backend/ folder, the root .env is read too (backend/.env also works).
"""
from functools import lru_cache
from typing import Literal

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=("../.env", ".env"), env_file_encoding="utf-8", extra="ignore")

    # Supabase. If SUPABASE_URL is empty (or still the placeholder from .env.example),
    # the app runs in "dev mode": tasks are kept in memory and every request belongs
    # to a single test user, so you can try everything from /docs without a database.
    supabase_url: str = ""
    # The anon/public key. Never the service_role key: requests act as the student so RLS applies.
    supabase_key: str = Field("", validation_alias=AliasChoices("SUPABASE_KEY", "SUPABASE_ANON_KEY"))
    tasks_table: str = "tasks"
    courses_table: str = "courses"

    # Database timeouts and retries (US 3.2.3, see db_retry.py). Without a timeout of our own a request
    # to Supabase could hang for 120 seconds (the postgrest default). A failed call is tried again only
    # for transient errors (network drop, timeout, Supabase busy), with exponential backoff:
    # base delay, then twice that, up to the max delay. db_max_attempts counts the first try too.
    db_connect_timeout_seconds: float = 5.0
    db_timeout_seconds: float = 10.0  # reading the answer, sending the request, waiting for a pooled connection
    db_max_attempts: int = 3
    db_retry_base_delay_seconds: float = 0.5
    db_retry_max_delay_seconds: float = 4.0

    # Gemini. If GEMINI_API_KEY is empty, tasks are saved without AI fields.
    gemini_api_key: str = ""
    # flash-lite answers quickly and is enough for classifying assignments;
    # bigger models (gemini-3.8-flash) kept timing out on the free tier.
    gemini_model: str = "gemini-3.5-flash-lite"
    # One Gemini call gives up after gemini_timeout_seconds. A timeout or a busy server is retried
    # (US 5.1.3) up to gemini_max_attempts calls in all, but only while another attempt still fits
    # in gemini_total_seconds, so the student gets an answer or a clear message within that time.
    gemini_timeout_seconds: float = 20.0  # 20 + backoff + 20 fits in 45: a timed-out call gets one retry
    gemini_max_attempts: int = Field(3, ge=1, le=5)
    gemini_total_seconds: float = 45.0
    # How much the model "thinks" before answering: minimal / low / medium / high.
    # Sorting assignments is simple, so "minimal" keeps it fast. Empty = model default.
    gemini_thinking_level: str = "minimal"
    # Versioned system prompts (US 5.1.4, see app/prompts.py): try another version of a prompt
    # without changing code, e.g. "chat:v2,appeal-analysis:v1". Empty = the versions in prompts.ACTIVE.
    prompt_versions: str = ""
    # The AI step of a sync runs in batches on a shared worker pool (US 3.3.4, see sync_worker.py).
    # 25 tasks keep each prompt small; 4 workers classify a full 200-task sync in 2 rounds while
    # staying well inside Gemini's per-minute limits when several students sync at once.
    ai_batch_size: int = Field(25, ge=1, le=200)
    ai_batch_workers: int = Field(4, ge=1, le=16)
    # How long a sync waits for the AI (Bug AB#657). Then the tasks are saved without the AI fields that are
    # missing, and the next sync asks for them again. The extension waits 28 s (SYNC_TIMEOUT_MS in
    # extension/api.js) and Chrome itself stops it at 30, so this leaves 8 s for the database.
    sync_ai_seconds: float = Field(20.0, gt=0, le=25)

    # Checking the login token without a network call (US 1.1.4, see auth.py). Turn the first one off to
    # ask Supabase about every token instead: slower, but a revoked session stops working at once.
    jwks_local_verify: bool = True
    jwks_cache_seconds: int = 3600  # how long the downloaded signing keys are kept
    jwt_audience: str = "authenticated"  # the `aud` claim of Supabase access tokens

    # Which websites may call the API from a browser (the dashboard, the extension).
    # Comma-separated exact origins, e.g. "http://localhost:5173,https://hub.example.com". "*" and other
    # wildcards, "null" and addresses with a path are refused at startup (US 1.3.3, see transport.py).
    cors_origins: str = "http://localhost:5173,http://localhost:3000"
    # The Chrome extension IDs that may call the API (US 2.4.4, see transport.py). Comma-separated,
    # either the bare ID or "chrome-extension://<id>". Empty in dev mode = any extension (Load unpacked
    # gives a new ID on every computer); empty in production = no extension.
    extension_origins: str = ""

    # HTTPS only (US 2.4.4, see transport.py). Turn on in production, behind the proxy that holds the
    # TLS certificate: plain HTTP is refused with 403 and answers carry Strict-Transport-Security.
    # Requests to localhost (the Docker health check, local development) are never refused.
    enforce_https: bool = False
    hsts_max_age_seconds: int = Field(31_536_000, ge=0)  # one year

    # The dashboard's address. The verification email links to it, and the password reset email to
    # FRONTEND_URL/reset-password. Empty = the "Site URL" from the Supabase dashboard, the home page, so the
    # reset link would not open the reset page (a warning is logged on startup). docker compose sets it to
    # http://localhost:3000. Also add it under Authentication -> URL Configuration -> Redirect URLs in Supabase.
    frontend_url: str = ""

    # Safety limit on how many tasks one sync request may send.
    max_tasks_per_sync: int = 200

    # The largest request body, in bytes, before the API reads it (US 1.4.3, see body_limit.py). A sync of
    # 200 tasks with full Hebrew descriptions is about 4.4 MB. The appeal with exam pages has its own,
    # larger limit, from the 40 MB of pages it may carry.
    max_request_bytes: int = 8 * 1024 * 1024

    # Requests per minute from one IP address, to the whole API together (US 1.3.3, see rate_limit.py).
    api_rate_limit_per_minute: int = Field(100, ge=1)
    # Rate limiting of the sync endpoint (US 3.1.4, see rate_limit.py). The extension syncs at most once
    # every 15 minutes by itself, so 10 per minute leaves room for the "sync now" button and retries.
    rate_limit_enabled: bool = True
    sync_rate_limit_per_minute: int = 10  # per student
    rate_limit_ip_per_minute: int = 60  # per IP address, all students behind it together
    # Sign-in attempts per minute from one IP address (task 1.1.2.5, AB#577). Lower than the others:
    # Supabase allows 30 sign-ins and sign-ups per 5 minutes per IP, and it sees one IP, this server's,
    # for all students. 5 per minute is plenty for a student who mistyped the password a few times.
    login_rate_limit_ip_per_minute: int = 5
    # Sign-ups per minute from one IP address (US 1.1.5, AB#580). Each one makes Supabase send an email,
    # and Supabase's own email limit is small and shared by every student, so a script must not be able
    # to use it up. A student signs up once; 3 leaves room for a typo in the email.
    signup_rate_limit_ip_per_minute: int = 3
    # How many worker processes serve the API (the Docker image runs 4, US 1.2.4). uvicorn reads the same
    # WEB_CONCURRENCY variable. The in-memory rate limits are divided by it, see rate_limit.per_worker().
    web_concurrency: int = Field(1, ge=1, le=64)
    # The chat's quick-question buttons (US 5.3.5): no AI behind them, so only a generous ceiling.
    quick_question_rate_limit_per_minute: int = 30  # per student

    # The daily AI quota per student (US 5.1.2, see ai_quota.py): the chat and the appeal pages.
    # Resets at midnight Israel time. Quick questions and the sync's task filter don't count.
    ai_quota_enabled: bool = True
    ai_daily_request_limit: int = 30
    ai_daily_token_limit: int = 200_000  # a backstop: long chat histories cost more per request
    ai_rate_limit_per_minute: int = 6  # per student, on each AI endpoint
    # Adding a deadline to Google Calendar (US 3.4.1): each one is a few calls to Google.
    calendar_export_rate_limit_per_minute: int = 60  # per student

    # Connecting a Google account (US 4.4.1, see google_oauth.py and docs/security/google-oauth.md).
    # From the OAuth client in Google Cloud (Web application). All three empty = the feature is off.
    google_client_id: str = ""
    google_client_secret: str = ""
    # Where Google sends the browser back: the dashboard's /google/callback page. Must match one of the
    # client's "Authorized redirect URIs" in Google Cloud exactly.
    google_redirect_uri: str = "http://localhost:5173/google/callback"
    # Encrypts the saved refresh tokens and the OAuth state. Make one with:
    # python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
    # Changing it makes the saved connections unreadable: every student must connect again.
    google_token_encryption_key: str = ""

    # Encrypts the student's notes in the database (US 3.4.3, see data_crypto.py and
    # docs/security/data-at-rest.md). Comma-separated Fernet keys: the first encrypts, all decrypt,
    # so a new key goes first and the old one stays after it until no note uses it. Make one with:
    # python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
    # Losing every key makes the saved notes unreadable. Keep it out of the database and of git.
    data_encryption_keys: str = ""

    # Server logs (US 3.2.4, see logging_config.py). text is easy to read in `docker compose logs`;
    # json writes one object per line, for a log service. Either way every line has a UTC timestamp.
    log_level: Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] = "INFO"
    log_format: Literal["text", "json"] = "text"

    @field_validator("log_level", "log_format", mode="before")
    @classmethod
    def _normalize_case(cls, value, info):
        if not isinstance(value, str):
            return value
        value = value.strip()
        return value.upper() if info.field_name == "log_level" else value.lower()

    @property
    def data_encryption_key_list(self) -> list[str]:
        return [k.strip() for k in self.data_encryption_keys.split(",") if k.strip()]

    @property
    def dev_mode(self) -> bool:
        return not self.supabase_url.startswith("http")

    @property
    def cors_origin_list(self) -> list[str]:
        from .transport import trusted_origin

        return [trusted_origin(o) for o in self.cors_origins.split(",") if o.strip()]

    @property
    def extension_origin_list(self) -> list[str]:
        from .transport import extension_origin

        return [extension_origin(o) for o in self.extension_origins.split(",") if o.strip()]

    @field_validator("cors_origins")
    @classmethod
    def _check_cors_origins(cls, value: str) -> str:
        # "*" would open the API to every website, and an address with a path would never match.
        from .transport import trusted_origin

        for item in value.split(","):
            if item.strip():
                trusted_origin(item)
        return value

    @field_validator("extension_origins")
    @classmethod
    def _check_extension_ids(cls, value: str) -> str:
        # A typo in an ID would quietly lock the extension out: fail at startup instead.
        from .transport import extension_origin

        for item in value.split(","):
            if item.strip():
                extension_origin(item)
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
