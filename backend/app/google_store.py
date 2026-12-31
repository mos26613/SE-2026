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

    def save_exported(
        self, user_id: str, moodle_id: str, event_id: str, exported_at: datetime, by_sync: bool = False
    ) -> None: ...

    def clear_exported(self, user_id: str) -> None: ...

    def remove_exported(self, user_id: str, moodle_id: str) -> None: ...

    # US 4.4.4 (AB#459): the status panel.
    def sync_updates(self, user_id: str) -> dict[str, datetime]: ...

    def mark_reconnect_needed(self, user_id: str) -> None: ...

    def set_calendar_checked(self, user_id: str, checked_at: datetime) -> None: ...

    def set_notices_seen(self, user_id: str, seen_at: datetime) -> None: ...


class MemoryGoogleStore:
    def __init__(self) -> None:
        self._rows: dict[str, Connection] = {}
        self._events: dict[str, dict[str, datetime]] = {}
        self._sync_updates: dict[str, dict[str, datetime]] = {}  # moodle_id -> when the sync updated it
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

    def save_exported(
        self, user_id: str, moodle_id: str, event_id: str, exported_at: datetime, by_sync: bool = False
    ) -> None:
        with self._lock:
            self._events.setdefault(user_id, {})[moodle_id] = exported_at
            updates = self._sync_updates.setdefault(user_id, {})
            if by_sync:
                updates[moodle_id] = exported_at
            else:
                updates.pop(moodle_id, None)  # the student exported it again: nothing to tell

    def clear_exported(self, user_id: str) -> None:
        with self._lock:
            self._events.pop(user_id, None)
            self._sync_updates.pop(user_id, None)

    def remove_exported(self, user_id: str, moodle_id: str) -> None:
        with self._lock:
            self._events.get(user_id, {}).pop(moodle_id, None)
            self._sync_updates.get(user_id, {}).pop(moodle_id, None)

    def sync_updates(self, user_id: str) -> dict[str, datetime]:
        with self._lock:
            return dict(self._sync_updates.get(user_id, {}))

    def _update(self, user_id: str, **fields) -> None:
        with self._lock:
            if user_id in self._rows:
                self._rows[user_id] = replace(self._rows[user_id], **fields)

    def mark_reconnect_needed(self, user_id: str) -> None:
        self._update(user_id, reconnect_needed=True)

    def set_calendar_checked(self, user_id: str, checked_at: datetime) -> None:
        self._update(user_id, calendar_checked_at=checked_at)

    def set_notices_seen(self, user_id: str, seen_at: datetime) -> None:
        self._update(user_id, notices_seen_at=seen_at)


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
            .select(
                "google_email,refresh_token_encrypted,scopes,connected_at,calendar_id,"
                "reconnect_needed,calendar_checked_at,notices_seen_at"
            )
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
            reconnect_needed=bool(row.get("reconnect_needed")),
            calendar_checked_at=_time(row.get("calendar_checked_at")),
            notices_seen_at=_time(row.get("notices_seen_at")),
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
                "reconnect_needed": connection.reconnect_needed,
                "calendar_checked_at": _iso(connection.calendar_checked_at),
                "notices_seen_at": _iso(connection.notices_seen_at),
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

    def save_exported(
        self, user_id: str, moodle_id: str, event_id: str, exported_at: datetime, by_sync: bool = False
    ) -> None:
        self._client.table(EVENTS_TABLE).upsert(
            {
                "user_id": user_id,
                "moodle_id": moodle_id,
                "event_id": event_id,
                "exported_at": exported_at.isoformat(),
                # US 4.4.4: set when the sync updated the event, cleared when the student exports it again.
                "sync_updated_at": exported_at.isoformat() if by_sync else None,
            },
            on_conflict="user_id,moodle_id",
        ).execute()

    def clear_exported(self, user_id: str) -> None:
        self._client.table(EVENTS_TABLE).delete().eq("user_id", user_id).execute()

    def remove_exported(self, user_id: str, moodle_id: str) -> None:
        """US 4.4.5: the task went to the trash and its event was deleted from the calendar."""
        self._client.table(EVENTS_TABLE).delete().eq("user_id", user_id).eq("moodle_id", moodle_id).execute()

    def sync_updates(self, user_id: str) -> dict[str, datetime]:
        res = (
            self._client.table(EVENTS_TABLE)
            .select("moodle_id,sync_updated_at")
            .eq("user_id", user_id)
            .not_.is_("sync_updated_at", "null")
            .execute()
        )
        return {row["moodle_id"]: datetime.fromisoformat(row["sync_updated_at"]) for row in res.data or []}

    def _update(self, user_id: str, fields: dict) -> None:
        self._client.table(TABLE).update(fields).eq("user_id", user_id).execute()

    def mark_reconnect_needed(self, user_id: str) -> None:
        self._update(user_id, {"reconnect_needed": True})

    def set_calendar_checked(self, user_id: str, checked_at: datetime) -> None:
        self._update(user_id, {"calendar_checked_at": checked_at.isoformat()})

    def set_notices_seen(self, user_id: str, seen_at: datetime) -> None:
        self._update(user_id, {"notices_seen_at": seen_at.isoformat()})


def _time(value: str | None) -> datetime | None:
    return datetime.fromisoformat(value) if value else None


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None
