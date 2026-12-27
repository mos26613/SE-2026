"""Retries for database calls that fail for a passing reason (User Story 3.2.3, AB#397).

A short network drop, a timeout or a busy Supabase should not fail a sync. RetryingStore wraps a
TaskStore and tries a failed call again, up to `db_max_attempts` times in total, waiting longer
before each new try (exponential backoff: 0.5 s, 1 s, 2 s, ... up to `db_retry_max_delay_seconds`,
plus a little random jitter so that many requests failing together do not all retry together).

Only transient errors are retried. A mistake in the request, a refused permission (RLS) or an
expired login fails at once, because trying again cannot help. Every retry is logged as a warning,
and the final failure as an error, with the operation, the attempt and the error code, never the data.

When the tries run out, the last error is raised as before, so the endpoints keep answering with
their existing message (for example 502 "Could not read saved tasks from the database").

Retrying is safe for every TaskStore method: reads change nothing, upsert writes the same rows
with on_conflict, and update_task sets the same values, so running it twice gives the same result
as running it once.
"""
from __future__ import annotations

import logging
import random
import time
from datetime import datetime
from typing import Callable, TypeVar

import httpx

from .config import Settings
from .models import TaskOut

log = logging.getLogger("task-api")

T = TypeVar("T")

# PostgREST and Postgres error codes that mean "the database is unreachable or busy right now".
# https://docs.postgrest.org/en/stable/references/errors.html
# https://www.postgresql.org/docs/current/errcodes-appendix.html
TRANSIENT_CODES = {
    "PGRST000",  # could not connect to the database
    "PGRST001",  # database client error (connection dropped)
    "PGRST002",  # could not connect while building the schema cache
    "PGRST003",  # timed out waiting for a free connection in the pool
    "53300",  # too many connections
    "57P01",  # the server is shutting down (admin_shutdown)
    "57P02",  # crash_shutdown
    "57P03",  # cannot connect now (the server is starting)
    "40001",  # serialization failure: try the transaction again
    "40P01",  # deadlock detected: try the transaction again
}
# Answers from the gateway in front of PostgREST, when it could not get an answer itself.
# postgrest-py puts the HTTP status in `code` when the body is not PostgREST JSON.
TRANSIENT_HTTP_STATUSES = {"502", "503", "504", "520", "522", "524"}


def is_transient(error: BaseException) -> bool:
    """True if trying the same call again later may work."""
    if isinstance(error, (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError)):
        return True
    code = str(getattr(error, "code", "") or "")
    if not code:
        return False
    # Class 08: connection exceptions (connection lost, refused, failure).
    return code in TRANSIENT_CODES or code in TRANSIENT_HTTP_STATUSES or code.startswith("08")


def describe(error: BaseException) -> str:
    """A short, safe description for the log: the error type and code, never the request data."""
    code = getattr(error, "code", None)
    message = getattr(error, "message", None) or str(error)
    text = f"{type(error).__name__}"
    if code:
        text += f" [{code}]"
    return f"{text}: {message[:200]}"


class RetryPolicy:
    def __init__(
        self,
        max_attempts: int = 3,
        base_delay: float = 0.5,
        max_delay: float = 4.0,
        sleep: Callable[[float], None] = time.sleep,
        jitter: Callable[[], float] = random.random,
    ) -> None:
        self.max_attempts = max(1, max_attempts)
        self.base_delay = base_delay
        self.max_delay = max_delay
        self._sleep = sleep
        self._jitter = jitter

    @classmethod
    def from_settings(cls, settings: Settings) -> "RetryPolicy":
        return cls(
            max_attempts=settings.db_max_attempts,
            base_delay=settings.db_retry_base_delay_seconds,
            max_delay=settings.db_retry_max_delay_seconds,
        )

    def delay(self, retry_number: int) -> float:
        """Seconds to wait before retry number 1, 2, ...: base, 2 x base, 4 x base, capped, plus up to 10%."""
        backoff = min(self.base_delay * 2 ** (retry_number - 1), self.max_delay)
        return backoff * (1 + 0.1 * self._jitter())

    def run(self, operation: str, call: Callable[[], T]) -> T:
        for attempt in range(1, self.max_attempts + 1):
            try:
                return call()
            except Exception as error:
                if not is_transient(error):
                    raise
                if attempt == self.max_attempts:
                    log.error(
                        "Database %s failed after %d attempts, giving up: %s",
                        operation, attempt, describe(error),
                    )
                    raise
                wait = self.delay(attempt)
                log.warning(
                    "Database %s failed (attempt %d of %d), retrying in %.1f s: %s",
                    operation, attempt, self.max_attempts, wait, describe(error),
                )
                self._sleep(wait)
        raise AssertionError("unreachable")  # the loop always returns or raises


class RetryingStore:
    """A TaskStore that retries the calls of another TaskStore on transient errors."""

    def __init__(self, store, policy: RetryPolicy) -> None:
        self._store = store
        self._policy = policy

    def existing_tasks(self, user_id: str, moodle_ids: list[str]) -> dict[str, dict]:
        return self._policy.run("read of saved tasks", lambda: self._store.existing_tasks(user_id, moodle_ids))

    def upsert(self, user_id: str, rows: list[dict]) -> None:
        return self._policy.run("save of tasks", lambda: self._store.upsert(user_id, rows))

    def list_tasks(self, user_id: str, include_filtered: bool, due_from=None, due_to=None) -> list[TaskOut]:
        return self._policy.run(
            "list of tasks",
            lambda: self._store.list_tasks(user_id, include_filtered, due_from=due_from, due_to=due_to),
        )

    def update_task(self, user_id: str, moodle_id: str, changes: dict) -> TaskOut | None:
        # Safe to retry: it sets the same values again.
        return self._policy.run("update of a task", lambda: self._store.update_task(user_id, moodle_id, changes))

    def empty_trash(self, user_id: str, before) -> None:
        return self._policy.run("emptying of the trash", lambda: self._store.empty_trash(user_id, before))

    def mark_seen(self, user_id: str, moodle_ids: list[str]) -> None:
        # Safe to retry: it sets the same value again.
        return self._policy.run("marking of seen tasks", lambda: self._store.mark_seen(user_id, moodle_ids))

    def search_tasks(self, user_id: str, terms: list[str], include_filtered: bool, limit: int) -> list[TaskOut]:
        # A read: safe to retry (US 4.3.1).
        return self._policy.run(
            "search of tasks", lambda: self._store.search_tasks(user_id, terms, include_filtered, limit)
        )

    def last_synced_at(self, user_id: str) -> datetime | None:
        return self._policy.run("read of the last sync time", lambda: self._store.last_synced_at(user_id))

    def set_last_synced_at(self, user_id: str, when: datetime) -> None:
        return self._policy.run("save of the last sync time", lambda: self._store.set_last_synced_at(user_id, when))
