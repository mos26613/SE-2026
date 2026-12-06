"""Is Supabase reachable? (User Story 3.2.1, AB#387, task 3.2.1.3)

The backend checks once when it starts and logs the answer, so a wrong SUPABASE_URL, a wrong key
or a blocked network (for example a filter that breaks SSL) shows up in the first lines of the log,
not only at the first sync. GET /health shows the result of that check, and GET /health/db checks
again right now.

The check calls Supabase's Auth health endpoint (/auth/v1/health) with our anon key. It needs no
student login and reads no table, so it never depends on RLS. The key must be accepted too:
a wrong key gets 401, which we report as "rejected", not as "connected".

A missing SUPABASE_URL is logged as info, not as an error, on purpose: it means dev mode (in-memory
storage, no login), which is how teammates and the tests run the backend without a database.
A URL without a key, a refused key, or no connection is logged as an error.

The server starts even when the check fails: dev mode, the welcome page and /health keep working
(Docker's health check calls /health, see backend/Dockerfile), and syncs fail with a clear error
until Supabase is reachable.
"""
import logging
from dataclasses import asdict, dataclass
from typing import Optional

import httpx

from .config import Settings

log = logging.getLogger("task-api")

TIMEOUT_SECONDS = 5.0


@dataclass
class DatabaseStatus:
    # "not configured" (dev mode), "connected", "rejected" (wrong key or URL), or "unreachable".
    status: str
    detail: str = ""
    http_status: Optional[int] = None

    @property
    def ok(self) -> bool:
        return self.status in ("connected", "not configured")

    def as_dict(self) -> dict:
        return {k: v for k, v in asdict(self).items() if v not in ("", None)}


def check_database(settings: Settings, client: Optional[httpx.Client] = None) -> DatabaseStatus:
    """Ask Supabase whether it answers with our URL and key. Never raises."""
    if settings.dev_mode:
        return DatabaseStatus("not configured", "No SUPABASE_URL: running in dev mode with in-memory storage")
    if not settings.supabase_key:
        return DatabaseStatus("rejected", "SUPABASE_URL is set but SUPABASE_KEY is empty")

    url = settings.supabase_url.rstrip("/") + "/auth/v1/health"
    headers = {"apikey": settings.supabase_key}
    try:
        if client is None:
            with httpx.Client(timeout=TIMEOUT_SECONDS) as own_client:
                response = own_client.get(url, headers=headers)
        else:
            response = client.get(url, headers=headers)
    except httpx.TimeoutException:
        return DatabaseStatus("unreachable", f"No answer from Supabase within {TIMEOUT_SECONDS:g} seconds")
    except httpx.HTTPError as exc:
        # Wrong host name, no network, SSL certificate problems...
        return DatabaseStatus("unreachable", f"{type(exc).__name__}: {exc}")

    if response.status_code == 200:
        return DatabaseStatus("connected", http_status=200)
    if response.status_code in (401, 403):
        return DatabaseStatus(
            "rejected", "Supabase refused SUPABASE_KEY (use the anon public key)", response.status_code
        )
    if response.status_code == 404:
        return DatabaseStatus("rejected", "Not a Supabase project URL (check SUPABASE_URL)", response.status_code)
    return DatabaseStatus("unreachable", f"Supabase answered HTTP {response.status_code}", response.status_code)


def log_startup_check(settings: Settings) -> DatabaseStatus:
    result = check_database(settings)
    if result.status == "connected":
        log.info("Supabase connection OK (%s)", settings.supabase_url)
    elif result.status == "not configured":
        log.info("Supabase not configured: %s", result.detail)
    else:
        log.error("Supabase connection FAILED on startup (%s): %s", result.status, result.detail)
    return result
