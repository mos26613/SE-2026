"""Where a student's Google connection is kept (User Story 4.4.1, AB#31).

One row per student in `google_connections` (supabase/migrations/20261203170000_google_connections.sql),
with the id of the app's own calendar once it exists (US 3.4.1). The deadlines already added to that
calendar are in `google_calendar_events`, one row per task (supabase/migrations/20261208140000_google_calendar.sql).
Like the tasks, every call acts as the logged-in student, so Row Level Security lets a student
reach only their own rows. The refresh token arrives here already encrypted (google_oauth.py).

Two stores with the same methods: SupabaseGoogleStore for the real database, MemoryGoogleStore for
dev mode (no SUPABASE_URL) and the tests.
"""
from __future__ import annotations

import threading
from dataclasses import replace
from datetime import datetime
from typing import Protocol

from .config import Settings
from .google_oauth import Connection

TABLE = "google_connections"
EVENTS_TABLE = "google_calendar_events"


class GoogleConnectionStore(Protocol):
    def get(self, user_id: str) -> Connection | None: ...

    def save(self, user_id: str, connection: Connection) -> None: ...

    def delete(self, user_id: str) -> None: ...

    # US 3.4.1: the app's calendar and the deadlines already added to it.
    def set_calendar_id(self, user_id: str, calendar_id: str | None) -> None: ...

    def exported(self, user_id: str) -> dict[str, datetime]: ...

    def save_exported(self, user_id: str, moodle_id: str, event_id: str, exported_at: datetime) -> None: ...

    def clear_exported(self, user_id: str) -> None: ...


class MemoryGoogleStore:
    def __init__(self) -> None:
        self._rows: dict[str, Connection] = {}
        self._events: dict[str, dict[str, datetime]] = {}
        self._lock = threading.Lock()

    def get(self, user_id: str) -> Connection | None:
        with self._lock:
            return self._rows.get(user_id)

    def save(self, user_id: str, connection: Connection) -> None:
        with self._lock:
            self._rows[user_id] = connection

    def delete(self, user_id: str) -> None:
        with self._lock:
            self._rows.pop(user_id, None)

    def set_calendar_id(self, user_id: str, calendar_id: str | None) -> None:
        with self._lock:
            if user_id in self._rows:
                self._rows[user_id] = replace(self._rows[user_id], calendar_id=calendar_id)

    def exported(self, user_id: str) -> dict[str, datetime]:
        with self._lock:
            return dict(self._events.get(user_id, {}))

    def save_exported(self, user_id: str, moodle_id: str, event_id: str, exported_at: datetime) -> None:
        with self._lock:
            self._events.setdefault(user_id, {})[moodle_id] = exported_at

    def clear_exported(self, user_id: str) -> None:
        with self._lock:
            self._events.pop(user_id, None)


class SupabaseGoogleStore:
    def __init__(self, settings: Settings, access_token: str) -> None:
        import httpx
        from supabase import ClientOptions, create_client

        options = ClientOptions(
            postgrest_client_timeout=httpx.Timeout(
                settings.db_timeout_seconds, connect=settings.db_connect_timeout_seconds
            ),
        )
        self._client = create_client(settings.supabase_url, settings.supabase_key, options=options)
        # Act as the student, not as an admin, so Row Level Security applies.
        self._client.postgrest.auth(access_token)

    def get(self, user_id: str) -> Connection | None:
        res = (
            self._client.table(TABLE)
            .select("google_email,refresh_token_encrypted,scopes,connected_at,calendar_id")
            .eq("user_id", user_id)
            .limit(1)
            .execute()
        )
        if not res.data:
            return None
        row = res.data[0]
        return Connection(
            google_email=row.get("google_email"),
            refresh_token_encrypted=row["refresh_token_encrypted"],
            scopes=row.get("scopes") or "",
            connected_at=datetime.fromisoformat(row["connected_at"]),
            calendar_id=row.get("calendar_id"),
        )

    def save(self, user_id: str, connection: Connection) -> None:
        self._client.table(TABLE).upsert(
            {
                "user_id": user_id,
                "google_email": connection.google_email,
                "refresh_token_encrypted": connection.refresh_token_encrypted,
                "scopes": connection.scopes,
                "connected_at": connection.connected_at.isoformat(),
                "calendar_id": connection.calendar_id,
            },
            on_conflict="user_id",
        ).execute()

    def delete(self, user_id: str) -> None:
        self._client.table(TABLE).delete().eq("user_id", user_id).execute()

    def set_calendar_id(self, user_id: str, calendar_id: str | None) -> None:
        self._client.table(TABLE).update({"calendar_id": calendar_id}).eq("user_id", user_id).execute()

    def exported(self, user_id: str) -> dict[str, datetime]:
        res = self._client.table(EVENTS_TABLE).select("moodle_id,exported_at").eq("user_id", user_id).execute()
        return {row["moodle_id"]: datetime.fromisoformat(row["exported_at"]) for row in res.data or []}

    def save_exported(self, user_id: str, moodle_id: str, event_id: str, exported_at: datetime) -> None:
        self._client.table(EVENTS_TABLE).upsert(
            {"user_id": user_id, "moodle_id": moodle_id, "event_id": event_id, "exported_at": exported_at.isoformat()},
            on_conflict="user_id,moodle_id",
        ).execute()

    def clear_exported(self, user_id: str) -> None:
        self._client.table(EVENTS_TABLE).delete().eq("user_id", user_id).execute()
