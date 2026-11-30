"""Database health check utilities."""
from dataclasses import dataclass
import logging

from .config import Settings

log = logging.getLogger(__name__)


@dataclass
class DatabaseStatus:
    ok: bool
    status: str
    detail: str = ""


def check_database(settings: Settings) -> DatabaseStatus:
    if settings.dev_mode:
        return DatabaseStatus(ok=True, status="dev (in-memory)", detail="Dev mode active")
    if not settings.supabase_url or not settings.supabase_key:
        return DatabaseStatus(ok=False, status="misconfigured", detail="Missing Supabase URL or key")
    return DatabaseStatus(ok=True, status="configured", detail="Supabase settings present")


def log_startup_check(settings: Settings) -> DatabaseStatus:
    result = check_database(settings)
    if result.ok:
        log.info("Database check on startup: %s", result.status)
    else:
        log.warning("Database check on startup: %s (%s)", result.status, result.detail)
    return result