"""Saving and reading tasks.

Two stores with the same methods:
- SupabaseStore: the real database. Each request acts as the logged-in student,
  so Supabase's Row Level Security makes sure they only touch their own rows.
- MemoryStore: used in dev mode (no SUPABASE_URL) and in tests. Data disappears
  when the server restarts.

If the team's real tables use different column names, this is the only file to change.

Database layout (Epic 1): tasks.moodle_course_id links to courses(user_id, moodle_course_id),
and the course name lives in courses.name, not in tasks.
"""
from datetime import datetime
from typing import Protocol
from urllib.parse import quote

from .config import Settings
from .models import TaskOut
from .search import matches, title_rank

# The tasks columns we write. Must match the Supabase table.
COLUMNS = [
    "moodle_id", "title", "moodle_course_id", "description", "due_date", "moodle_url",
    "is_relevant", "ai_category", "ai_priority", "ai_summary", "is_modified", "synced_at", "unseen",
]

# What we read back to tell whether an incoming task changed (see change_detection.py).
# ai_category tells us whether the AI has already looked at the task. The course name comes
# from the courses table (added in existing_tasks), like in list_tasks.
# notes, previous_due_date and deadline_change_pending decide the deadline-change notice (US 3.3.3).
# They come from supabase/migrations/20261203180000_task_notes.sql: without it every sync fails.
# notes_encrypted (US 3.4.3, migration 20261208203049_encrypted_notes.sql) holds the notes now;
# data_crypto.EncryptingStore decrypts it. The plain notes column is only read for old rows.
# unseen (AB#661, migration 20261227160000_task_unseen.sql): a new task that changes before the student
# saw it stays 'new'. Without the migration every sync fails, like notes above.
COMPARE_COLUMNS = (
    "moodle_id,title,description,due_date,moodle_url,moodle_course_id,ai_category,"
    "is_relevant,notes,notes_encrypted,previous_due_date,deadline_change_pending,unseen"
)


# The ids of a query travel in its address, and a server refuses one that is too long (Bug AB#648).
MAX_IDS_LENGTH = 8000


def _fit_in_url(ids: list[str]) -> list[list[str]]:
    """The ids in groups that fit in one address. 200 ordinary Moodle ids are always one group."""
    groups: list[list[str]] = []
    room = 0
    for value in ids:
        length = len(quote(value, safe="")) + 7  # the quotes and the comma, encoded: %22...%22, and ","
        if length > room or not groups:
            groups.append([])
            room = MAX_IDS_LENGTH
        groups[-1].append(value)
        room -= length
    return groups


class TaskStore(Protocol):
    def existing_tasks(self, user_id: str, moodle_ids: list[str]) -> dict[str, dict]: ...
    def upsert(self, user_id: str, rows: list[dict]) -> None: ...
    def list_tasks(self, user_id: str, include_filtered: bool, due_from=None, due_to=None) -> list[TaskOut]: ...
    def update_task(self, user_id: str, moodle_id: str, changes: dict) -> TaskOut | None: ...
    def search_tasks(self, user_id: str, terms: list[str], include_filtered: bool, limit: int) -> list[TaskOut]: ...
    def empty_trash(self, user_id: str, before: datetime) -> None: ...
    def mark_seen(self, user_id: str, moodle_ids: list[str]) -> None: ...
    def last_synced_at(self, user_id: str) -> datetime | None: ...
    def set_last_synced_at(self, user_id: str, when: datetime) -> None: ...


def _sort_key(task: TaskOut):
    # Tasks with a due date first (soonest first), then tasks without one.
    return (task.due_date is None, task.due_date or datetime.max)


def _in_range(task: TaskOut, due_from: datetime | None, due_to: datetime | None) -> bool:
    """The deadline range of US 4.2.2: both ends included. With a range, a task without a deadline is left out."""
    if due_from is None and due_to is None:
        return True
    if task.due_date is None:
        return False
    return (due_from is None or task.due_date >= due_from) and (due_to is None or task.due_date <= due_to)


def _best_first(tasks: list[TaskOut], rank) -> list[TaskOut]:
    """Search results (US 4.3.1): the highest rank first, then the soonest deadline."""
    return sorted(tasks, key=lambda t: (-rank(t), *_sort_key(t)))


class MemoryStore:
    def __init__(self) -> None:
        self._data: dict[str, dict[str, dict]] = {}  # user_id -> moodle_id -> row
        self._last_synced: dict[str, datetime] = {}  # user_id -> the last sync, changes or not

    def existing_tasks(self, user_id: str, moodle_ids: list[str]) -> dict[str, dict]:
        mine = self._data.get(user_id, {})
        return {m: dict(mine[m]) for m in moodle_ids if m in mine}

    def upsert(self, user_id: str, rows: list[dict]) -> None:
        mine = self._data.setdefault(user_id, {})
        for row in rows:
            old = mine.get(row["moodle_id"], {})
            mine[row["moodle_id"]] = {**old, **row, "status": old.get("status", "open")}

    def list_tasks(
        self, user_id: str, include_filtered: bool,
        due_from: datetime | None = None, due_to: datetime | None = None,
    ) -> list[TaskOut]:
        # hidden: deleted from the trash (US 4.1.6), never shown again.
        tasks = [TaskOut(**row) for row in self._data.get(user_id, {}).values() if not row.get("hidden")]
        if not include_filtered:
            tasks = [t for t in tasks if t.is_relevant]
        tasks = [t for t in tasks if _in_range(t, due_from, due_to)]
        return sorted(tasks, key=_sort_key)

    def update_task(self, user_id: str, moodle_id: str, changes: dict) -> TaskOut | None:
        row = self._data.get(user_id, {}).get(moodle_id)
        if row is None or (row.get("hidden") and not changes.get("hidden")):
            return None
        if changes.get("hidden") and row.get("status") != "dismissed":
            return None  # only a task in the trash can be deleted from it
        row.update(changes)
        return TaskOut(**row)

    def empty_trash(self, user_id: str, before: datetime) -> None:
        for row in self._data.get(user_id, {}).values():
            if row.get("status") == "dismissed" and datetime.fromisoformat(row["trashed_at"]) < before:
                row["hidden"] = True

    def mark_seen(self, user_id: str, moodle_ids: list[str]) -> None:
        mine = self._data.get(user_id, {})
        for moodle_id in moodle_ids:
            if moodle_id in mine:
                mine[moodle_id]["unseen"] = None

    def search_tasks(self, user_id: str, terms: list[str], include_filtered: bool, limit: int) -> list[TaskOut]:
        """The same rules as search_tasks() in Postgres, without its full-text rank (see search.py)."""
        found = [
            t for t in self.list_tasks(user_id, include_filtered)
            if t.status != "dismissed" and matches(terms, t.title, t.description, t.course_name)
        ]
        return _best_first(found, lambda t: title_rank(terms, t.title))[:limit]

    def last_synced_at(self, user_id: str) -> datetime | None:
        return self._last_synced.get(user_id)

    def set_last_synced_at(self, user_id: str, when: datetime) -> None:
        self._last_synced[user_id] = when


class SupabaseStore:
    def __init__(self, settings: Settings, access_token: str, http_client=None) -> None:
        from postgrest import SyncPostgrestClient

        from .supabase_http import shared_client

        # The HTTPS connections are shared by every request of this process (US 1.2.4, see
        # supabase_http.py): no new TLS handshake per request. The timeouts of US 3.2.3 live on that
        # shared client. Tests pass `http_client` to simulate network failures.
        #
        # The PostgREST client itself is created here, per request, and it alone holds the student's
        # token: auth() sets `Authorization` on this client's own headers, which it sends with each
        # request. The shared client never gets the token.
        #
        # postgrest-py's own retry is off, because RetryingStore (db_retry.py) retries instead: it also
        # covers writes and timeouts, and two layers of retries would multiply the waiting time.
        self._client = SyncPostgrestClient(
            f"{settings.supabase_url.rstrip('/')}/rest/v1",
            headers={"apikey": settings.supabase_key},
            schema="public",
            http_client=http_client or shared_client(settings),
            retry_enabled=False,
        )
        # postgrest-py marks a session it was given as its own; then closing this client (a `with`
        # block, aclose()) would close the pool for every request of the process. It is not ours to close.
        self._client._owns_session = False
        # Act as the student, not as an admin, so Row Level Security applies.
        self._client.auth(access_token)
        self._table = settings.tasks_table
        self._courses = settings.courses_table

    def existing_tasks(self, user_id: str, moodle_ids: list[str]) -> dict[str, dict]:
        """The stored version of the given tasks, keyed by moodle_id. ONE query, unless the ids are very long."""
        found = {}
        for ids in _fit_in_url(moodle_ids):
            res = (
                self._client.table(self._table)
                .select(f"{COMPARE_COLUMNS},{self._courses}(name)")
                .eq("user_id", user_id)
                .in_("moodle_id", ids)
                .execute()
            )
            for row in res.data:
                course = row.pop(self._courses, None) or {}
                found[row["moodle_id"]] = {**row, "course_name": course.get("name")}
        return found

    def _save_courses(self, user_id: str, rows: list[dict]) -> None:
        """Make sure every course a task points to exists, so the tasks -> courses foreign key holds."""
        named: dict[int, str] = {}
        unnamed: set[int] = set()
        for r in rows:
            course_id = r.get("moodle_course_id")
            if course_id is None:
                continue
            if r.get("course_name"):
                named[course_id] = r["course_name"]
            else:
                unnamed.add(course_id)
        unnamed -= set(named)

        if named:
            # Insert new courses and refresh the names of existing ones.
            self._client.table(self._courses).upsert(
                [{"user_id": user_id, "moodle_course_id": cid, "name": name} for cid, name in named.items()],
                on_conflict="user_id,moodle_course_id",
            ).execute()
        if unnamed:
            # No name was sent: create a placeholder only if the course doesn't exist yet.
            self._client.table(self._courses).upsert(
                [{"user_id": user_id, "moodle_course_id": cid, "name": f"Course {cid}"} for cid in unnamed],
                on_conflict="user_id,moodle_course_id",
                ignore_duplicates=True,
            ).execute()

    def upsert(self, user_id: str, rows: list[dict]) -> None:
        if not rows:
            return
        self._save_courses(user_id, rows)

        # Rows with AI fields and rows without them are sent separately, so a sync where
        # Gemini was unavailable never wipes the AI fields saved by an earlier sync.
        groups: dict[tuple, list[dict]] = {}
        for r in rows:
            task = {k: v for k, v in r.items() if k != "course_name"}  # the name lives in courses
            groups.setdefault(tuple(sorted(task)), []).append({**task, "user_id": user_id})
        for payload in groups.values():
            # One row per (student, Moodle assignment): a re-sync updates instead of duplicating.
            self._client.table(self._table).upsert(
                payload, on_conflict="user_id,moodle_id", default_to_null=False
            ).execute()

    def list_tasks(
        self, user_id: str, include_filtered: bool,
        due_from: datetime | None = None, due_to: datetime | None = None,
    ) -> list[TaskOut]:
        # courses(name) pulls the course name through the tasks -> courses foreign key.
        # hidden: deleted from the trash (US 4.1.6, migration 20261222090000_task_trash.sql), never shown again.
        query = (
            self._client.table(self._table)
            .select(f"*, {self._courses}(name)")
            .eq("user_id", user_id)
            .eq("hidden", False)
        )
        if not include_filtered:
            query = query.eq("is_relevant", True)
        # The deadline range (US 4.2.2), in the database. due_date is timestamptz, and both ends are
        # sent with their offset, so the comparison is between instants. NULL deadlines never match.
        if due_from is not None:
            query = query.gte("due_date", due_from.isoformat())
        if due_to is not None:
            query = query.lte("due_date", due_to.isoformat())
        res = query.order("due_date", desc=False, nullsfirst=False).execute()
        tasks = []
        for row in res.data:
            course = row.pop(self._courses, None) or {}
            tasks.append(TaskOut(**row, course_name=course.get("name")))
        return tasks

    def update_task(self, user_id: str, moodle_id: str, changes: dict) -> TaskOut | None:
        """Change the student's own fields of one task (US 3.3.3). None if they have no such task.

        A task deleted from the trash (US 4.1.6) can't be changed any more. Deleting it again is allowed,
        so that a retry after a lost answer (RetryingStore) does not look like "no such task".
        """
        query = self._client.table(self._table).update(changes).eq("user_id", user_id).eq("moodle_id", moodle_id)
        if changes.get("hidden"):
            query = query.eq("status", "dismissed")  # only a task in the trash can be deleted from it
        else:
            query = query.eq("hidden", False)
        updated = query.execute()
        if not updated.data:
            return None
        # Read it back with the course name, like list_tasks.
        res = (
            self._client.table(self._table)
            .select(f"*, {self._courses}(name)")
            .eq("user_id", user_id)
            .eq("moodle_id", moodle_id)
            .execute()
        )
        if not res.data:
            return None
        row = res.data[0]
        course = row.pop(self._courses, None) or {}
        return TaskOut(**row, course_name=course.get("name"))

    def mark_seen(self, user_id: str, moodle_ids: list[str]) -> None:
        """The student looked at these new and changed tasks (AB#661): they are not "unseen" any more."""
        for ids in _fit_in_url(moodle_ids):
            (
                self._client.table(self._table)
                .update({"unseen": None})
                .eq("user_id", user_id)
                .in_("moodle_id", ids)
                .execute()
            )

    def empty_trash(self, user_id: str, before: datetime) -> None:
        """Hide every task that was moved to the trash before `before` (US 4.1.6, see trash.py)."""
        (
            self._client.table(self._table)
            .update({"hidden": True})
            .eq("user_id", user_id)
            .eq("status", "dismissed")
            .eq("hidden", False)
            .lt("trashed_at", before.isoformat())
            .execute()
        )

    def search_tasks(self, user_id: str, terms: list[str], include_filtered: bool, limit: int) -> list[TaskOut]:
        """Free-text search (US 4.3.1), in two queries.

        1. search_tasks() in Postgres (migration 20261206120000_task_search.sql) finds the matching
           tasks and ranks them, and returns only (moodle_id, rank). The words go as a parameter,
           never inside the SQL text.
        2. The tasks themselves are read like in list_tasks, with the course name, and put in rank order.
           The function leaves out the trash and what was deleted from it (US 4.1.6, Bug AB#656); `hidden`
           is checked here too, for a database that does not have that migration yet.
        """
        ranked = self._client.rpc(
            "search_tasks", {"p_terms": terms, "p_include_filtered": include_filtered, "p_limit": limit}
        ).execute()
        ranks = {row["moodle_id"]: row["rank"] or 0 for row in ranked.data or []}
        if not ranks:
            return []
        res = (
            self._client.table(self._table)
            .select(f"*, {self._courses}(name)")
            .eq("user_id", user_id)
            .eq("hidden", False)
            .in_("moodle_id", list(ranks))
            .execute()
        )
        tasks = []
        for row in res.data:
            course = row.pop(self._courses, None) or {}
            tasks.append(TaskOut(**row, course_name=course.get("name")))
        return _best_first(tasks, lambda t: ranks.get(t.moodle_id, 0))

    def last_synced_at(self, user_id: str) -> datetime | None:
        """When the student last synced, even if nothing had changed on Moodle. None if never recorded."""
        res = self._client.table("users").select("last_synced_at").eq("id", user_id).limit(1).execute()
        value = res.data[0]["last_synced_at"] if res.data else None
        return datetime.fromisoformat(value) if value else None

    def set_last_synced_at(self, user_id: str, when: datetime) -> None:
        self._client.table("users").update({"last_synced_at": when.isoformat()}).eq("id", user_id).execute()
