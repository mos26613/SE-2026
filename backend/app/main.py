"""Smart Student Task Hub API.

Flow for every sync:
  Chrome extension --POST /api/tasks/sync--> validate (models.py)
                                           -> compare with saved tasks (change_detection.py)
                                           -> Gemini filter (ai_filter.py)
                                           -> save new and changed tasks to Supabase (db.py)
  React dashboard  --GET /api/tasks------> read from Supabase
  React dashboard  --GET /api/tasks/search?q=...--> free-text search (search.py, US 4.3.1)
  React dashboard  --PATCH /api/tasks/{moodle_id}--> the student's notes, "I saw the new deadline"
  React dashboard  --POST /api/chat------> study assistant (chat.py -> Gemini)
  React dashboard  --POST /api/appeals/analyze--> grounds for an appeal (appeal.py -> Gemini)

Run locally:   python -m uvicorn app.main:app --reload
Then open:     http://localhost:8000/docs
"""
import json
import logging
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, HTTPException, Path, Query, Request, Response, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import StreamingResponse

from . import ai_filter, ai_gateway, export, supabase_http, sync_worker  # noqa: F401 (tests patch main.ai_filter)
from . import google_calendar
from . import courses
from .auth import CurrentUser, get_current_user
from .body_limit import BodySizeLimitMiddleware
from .change_detection import compare_with_stored, deadline_change_fields, needs_ai
from .config import Settings, get_settings
from .db_health import DatabaseStatus, check_database, log_startup_check
from .data_crypto import NOT_CONFIGURED_MESSAGE as NOTES_NOT_CONFIGURED_MESSAGE
from .data_crypto import EncryptingStore, EncryptionNotConfigured, NotesCipher
from .db import MemoryStore, SupabaseStore, TaskStore
from .db_retry import RetryingStore, RetryPolicy, describe
from .google_store import GoogleConnectionStore
from .logging_config import configure_logging
from .models import AIResult, CourseOut, SeenTasks, SyncRequest, SyncResponse, TaskIn, TaskOut, TaskUpdate
from .openapi_docs import document_security
from .rate_limit import RateLimitMiddleware, limit_per_student
from .search import MAX_QUERY_CHARS, MAX_RESULTS, search_terms
from .routers import auth as auth_router
from .routers import appeals as appeals_router
from .routers import google as google_router
from .routers import chat as chat_router
from .routers import semester as semester_router
from .routers import reminders as reminders_router
from .semester import SemesterStore
from .summary import CalendarStatus, DashboardData, TaskSummary, summarize
from .transport import CORS_METHODS, HttpsOnlyMiddleware, cors_options
from .trash import empty_before


def _configure_logging() -> None:
    # Level and format from LOG_LEVEL / LOG_FORMAT, a UTC timestamp on every line (US 3.2.4), and
    # emails, Authorization headers, tokens and ID numbers masked in every line (US 1.3.4).
    settings = get_settings()
    configure_logging(settings.log_level, settings.log_format)


_configure_logging()
log = logging.getLogger("task-api")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Again on startup: uvicorn sets up its own log handlers after this module is imported.
    _configure_logging()
    # Check the Supabase connection once on startup and log it (task 3.2.1.3, see db_health.py).
    app.state.database = log_startup_check(get_settings())
    # Reset and verification emails need FRONTEND_URL to link back to the dashboard.
    auth_router.warn_if_no_frontend_url(get_settings())
    yield
    # Close the shared HTTPS connections to Supabase (US 1.2.4, supabase_http.py).
    supabase_http.close_all()


app = FastAPI(
    lifespan=lifespan,
    title="Smart Student Task Hub API",
    description="Receives Moodle assignments from the Chrome extension, filters them with Gemini, "
    "stores them in Supabase and serves them to the dashboard.",
    version="0.1.0",
)


@app.exception_handler(RequestValidationError)
async def invalid_request(request: Request, exc: RequestValidationError) -> Response:
    """FastAPI's own 422 answer, but written as plain ASCII (Bug AB#648). It repeats the invalid value, and
    half an emoji ("\\ud800") can't be written as UTF-8: the answer itself failed with a 500."""
    content = json.dumps({"detail": jsonable_encoder(exc.errors())})
    return Response(content, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, media_type="application/json")


# The per-IP limits (see rate_limit.py): 100 requests per minute to the whole API (US 1.3.3), and lower
# ones for the sync endpoint (US 3.1.4) and sign-in. The per-student quota is the dependency
# limit_per_student on the endpoint. Added before CORS, so CORS wraps it: a 429 answer still
# carries the CORS headers and the browser or the extension can read it.
app.add_middleware(RateLimitMiddleware)

# HTTPS only in production (US 2.4.4, see transport.py). Inside CORS too, so the extension and the
# dashboard can read the 403 "HTTPS is required" answer.
app.add_middleware(HttpsOnlyMiddleware, settings_provider=get_settings)

# A size limit on request bodies, checked before the body is read (US 1.4.3, see body_limit.py): 413 for
# a body over MAX_REQUEST_BYTES (the appeal with pages has its own). Inside CORS, so the answer is readable.
app.add_middleware(BodySizeLimitMiddleware, settings_provider=get_settings)

app.add_middleware(
    CORSMiddleware,
    # The dashboard's origins and only our own extension's ID (US 2.4.4, see transport.cors_options).
    **cors_options(get_settings()),
    allow_methods=CORS_METHODS,
    allow_headers=["Authorization", "Content-Type"],
    expose_headers=[
        "Content-Disposition", "Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset",
        "X-AI-Requests-Remaining",  # the daily AI quota (US 5.1.2)
    ],
    # The browser asks first (a preflight) before every API call that sends the login token. It may keep
    # the answer this long, so a dashboard opened again within 2 hours skips that round trip (US 4.1.2).
    # 7200 s is Chrome's own upper limit.
    max_age=7200,
)

# Compress the bigger answers (US 4.1.2): 200 tasks are about 90 KB of JSON, a few KB gzipped, which
# matters on a slow phone connection. Only when the client accepts gzip; small answers stay as they are.
app.add_middleware(GZipMiddleware, minimum_size=1000)

app.include_router(auth_router.router)
app.include_router(chat_router.router)
app.include_router(appeals_router.router)
app.include_router(google_router.router)
app.include_router(semester_router.router)
app.include_router(reminders_router.router)

# The security policies and the 429 / 401 answers in /docs (US 1.3.3, see openapi_docs.py).
document_security(app, get_settings())

# One shared in-memory store for dev mode.
_memory_store = MemoryStore()


def get_store(
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
) -> TaskStore:
    # The notes are encrypted before they reach either store (US 3.4.3, data_crypto.py).
    try:
        cipher = NotesCipher.from_settings(settings)
    except EncryptionNotConfigured:  # a broken key: the tasks still load, saving notes is refused
        log.error("DATA_ENCRYPTION_KEYS is not a valid Fernet key list (US 3.4.3)")
        cipher = None
    if settings.dev_mode:
        return EncryptingStore(_memory_store, cipher) if cipher else _memory_store
    # Transient database errors are retried with backoff before the request fails (US 3.2.3).
    inner = RetryingStore(SupabaseStore(settings, user.access_token), RetryPolicy.from_settings(settings))
    return EncryptingStore(inner, cipher)


# Fields that only some pages of Moodle give us. When missing, the saved value is kept.
OPTIONAL_FIELDS = ("course_name", "moodle_course_id", "description", "moodle_url")


def _to_row(task: TaskIn) -> dict:
    row = {
        "moodle_id": task.moodle_id,
        "title": task.title,
        "course_name": task.course_name,
        "moodle_course_id": task.moodle_course_id,
        "description": task.description,
        "due_date": task.due_date.isoformat() if task.due_date else None,
        "moodle_url": str(task.moodle_url) if task.moodle_url else None,
    }
    # A value the extension did not send is "unknown", not "erase it": leave it out of the row, so a
    # sync from the calendar page (no description, no link) never wipes what the assignment page gave us.
    for name in OPTIONAL_FIELDS:
        if row[name] is None or row[name] == "":
            del row[name]
    return row


def _ai_fields(ai: AIResult | None) -> dict:
    """The columns of Gemini's verdict. Empty when there is none, so an earlier verdict is kept."""
    if ai is None:
        return {}
    return {
        "is_relevant": ai.is_relevant,
        "ai_category": ai.category,
        "ai_priority": ai.priority,
        "ai_summary": ai.summary,
    }


@app.get("/", tags=["system"])
def read_root():
    return {
        "message": "Welcome to Smart Student Task Hub API",
        "status": "online",
    }


@app.get("/health", tags=["system"])
def health(settings: Settings = Depends(get_settings)):
    """Always answers 200 while the server runs (Docker's health check uses it).

    `database` is the result of the Supabase check made on startup; GET /health/db checks again now.
    `ai_errors` counts the failed AI calls since the server started, by kind (timeout, busy, quota,
    auth, other), with the time of the last one, for monitoring (US 5.1.3, AB#37).
    """
    startup: DatabaseStatus | None = getattr(app.state, "database", None)
    return {
        "status": "ok",
        "mode": "dev (in-memory)" if settings.dev_mode else "supabase",
        "database": startup.status if startup else "not checked yet",
        "ai": "on" if settings.gemini_api_key else "off (no GEMINI_API_KEY)",
        # Failed Gemini calls since the server started, by kind (US 5.1.3): counts only, never content.
        "ai_errors": ai_gateway.error_counts(),
    }


@app.get("/health/db", tags=["system"])
def health_db(settings: Settings = Depends(get_settings)):
    """Check the Supabase connection right now. 200 if it works (or dev mode), 503 if not.

    Anyone can call this, so it only says `status`. The reason (wrong key, SSL error, host name...)
    goes to the server log, not to the caller.
    """
    result = check_database(settings)
    app.state.database = result
    if not result.ok:
        log.error("Supabase connection check FAILED (%s): %s", result.status, result.detail)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, {"status": result.status})
    return {"status": result.status}


# The same function as google_calendar.get_calendar_client (the reminders router uses it too, US 4.4.5).
get_calendar_client = google_calendar.get_calendar_client


def _sync_message(count: int) -> str:
    """The success message the extension shows after a sync (US 3.1.1)."""
    return f"Synced {count} task" + ("" if count == 1 else "s")


def _save_last_synced(store: TaskStore, user_id: str, when: datetime) -> None:
    """Record when the student last synced. The tasks are already saved, so a failure is only logged."""
    try:
        store.set_last_synced_at(user_id, when)
    except Exception as e:
        log.error("Saving the last sync time failed: %s", describe(e))


def _last_synced(store: TaskStore, user_id: str) -> datetime | None:
    """When the student last synced. None if it cannot be read: the dashboard uses the tasks' synced_at."""
    try:
        return store.last_synced_at(user_id)
    except Exception as e:
        log.error("Reading the last sync time failed: %s", describe(e))
        return None


def _tasks_with_reminders(reminder_store, user_id: str, stored: dict, rows: list[dict], modified_ids: set) -> set:
    """The tasks whose deadline moved in this sync and that have an upcoming reminder the student set from
    the task (US 4.4.5): they get the "deadline changed" notice, which offers to move the reminder too.

    Asked only when a deadline moved, so most syncs read nothing more. A failure only logs: the sync never
    fails because of a reminder, and the task keeps the usual "Recently Modified" badge.
    """
    moved = {
        row["moodle_id"] for row in rows
        if row["moodle_id"] in modified_ids and stored[row["moodle_id"]].get("due_date") != row.get("due_date")
    }
    if not moved:
        return set()
    try:
        now = datetime.now(timezone.utc)

        def upcoming(r):
            return (r.starts_at if r.starts_at.tzinfo else r.starts_at.replace(tzinfo=timezone.utc)) > now

        return {r.moodle_id for r in reminder_store.list(user_id) if r.moodle_id in moved and upcoming(r)}
    except Exception as e:
        log.warning("Reading reminders for the deadline notice failed (%s)", type(e).__name__)
        return set()


@app.post("/api/tasks/sync", response_model=SyncResponse, tags=["tasks"], dependencies=[Depends(limit_per_student)])
def sync_tasks(
    body: SyncRequest,
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
    google_store: GoogleConnectionStore = Depends(google_router.get_google_store),
    calendar_client: google_calendar.CalendarClient = Depends(get_calendar_client),
    semester_store: SemesterStore = Depends(semester_router.get_semester_store),
    reminder_store: reminders_router.ReminderStore = Depends(reminders_router.get_reminder_store),
):
    """Called by the Chrome extension with every assignment it found on Moodle.

    After saving, the Google Calendar events of exported tasks that changed are updated (US 3.3.2);
    a failure there never fails the sync, see google_calendar.refresh_exported().
    """
    if len(body.tasks) + len(body.skipped) > settings.max_tasks_per_sync:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            f"Too many tasks in one sync (max {settings.max_tasks_per_sync})",
        )

    if body.skipped:
        # Which fields and why, never their values.
        log.warning("Sync: %d invalid tasks left out: %s", len(body.skipped), body.skipped[:10])

    started = time.perf_counter()
    # The same assignment twice in one batch: keep the last copy.
    unique = list({t.moodle_id: t for t in body.tasks}.values())

    # What we already have for these tasks: one query for the whole batch.
    try:
        stored = store.existing_tasks(user.id, [t.moodle_id for t in unique])
    except Exception as e:
        _log_db_failure("Reading saved tasks failed", "existing_tasks", user, len(unique), e, started)
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read saved tasks from the database")

    rows = [_to_row(t) for t in unique]
    # No due date from the extension means "Moodle showed none", which can also be a page we could not
    # read. Like an empty description, it never erases a deadline we already have: only a new date
    # replaces one. The exception is no_due_date (Bug AB#638): the lecturer removed the deadline.
    removed = {t.moodle_id for t in unique if t.no_due_date and t.due_date is None}
    for row in rows:
        if row["moodle_id"] in removed:
            continue
        saved = stored.get(row["moodle_id"])
        if row["due_date"] is None and saved and saved.get("due_date"):
            row["due_date"] = saved["due_date"]

    # Which tasks are new, which changed on Moodle, and which came back identical (US 3.3.1).
    diff = compare_with_stored(stored, rows)

    # Only the tasks the AI has something new to say about are sent to Gemini (Bug AB#644), in concurrent
    # batches on a shared worker pool; a failed batch only loses its own AI fields (US 3.3.4).
    for_ai = set(needs_ai(diff, stored, rows))
    ai_results = sync_worker.classify_in_batches([t for t in unique if t.moodle_id in for_ai], settings)
    for row in rows:
        row.update(_ai_fields(ai_results.get(row["moodle_id"])))
        # Gemini can hide a task only when it is first saved (Bug AB#655). One that is on the dashboard, or
        # that the student restored from the trash, does not disappear: not because it changed on Moodle, and
        # not because Gemini was unavailable when it was first saved and only answers now.
        saved = stored.get(row["moodle_id"])
        if "is_relevant" in row and saved is not None and saved.get("is_relevant", True):
            row["is_relevant"] = True
    new_ids, modified_ids, refresh_ids = set(diff.new), set(diff.modified), set(diff.refresh)
    # AB#661: the student's first sync fills an empty dashboard, so its tasks are not "new from Moodle"
    # (it could be dozens). First = nothing saved for these tasks and no sync recorded before.
    first_sync = not stored and _last_synced(store, user.id) is None
    new_mark = {} if first_sync else {"unseen": "new"}

    reminded = _tasks_with_reminders(reminder_store, user.id, stored, rows, modified_ids)
    to_save = []
    for row in rows:
        moodle_id = row["moodle_id"]
        if moodle_id in modified_ids:
            # The "Recently Modified" flag. Moodle's title, description and deadline are saved as they are
            # (the official deadline wins); a moved deadline on a task with notes (US 3.3.3) or with a reminder
            # (US 4.4.5) also gets the notice.
            # AB#661: changed since the student last looked, unless it is still new to them.
            unseen = "new" if stored[moodle_id].get("unseen") == "new" else "changed"
            to_save.append(
                {
                    **row, "is_modified": True, "unseen": unseen,
                    **deadline_change_fields(stored[moodle_id], row, has_reminder=moodle_id in reminded),
                }
            )
        elif moodle_id in new_ids:
            to_save.append({**row, **new_mark})  # AB#661: shown under "New from Moodle" until seen
        elif moodle_id in refresh_ids:
            # Identical on Moodle, but a link, the course or a first description has to be saved.
            # Not flagged: nothing changed that the student needs to be told about.
            to_save.append(row)
        elif "ai_category" in row and stored[moodle_id].get("ai_category") is None:
            # Identical on Moodle, but the AI has not looked at it before: save only to add its verdict.
            to_save.append(row)
        # Otherwise the task is identical to what we have: no database write.

    # When Moodle's details were last saved (US 3.3.2): shown on the dashboard, and an exported task
    # whose event was written before this is updated in Google Calendar below.
    now = datetime.now(timezone.utc)
    to_save = [{**row, "synced_at": now.isoformat()} for row in to_save]

    try:
        store.upsert(user.id, to_save)
    except Exception as e:
        _log_db_failure("Saving tasks failed", "upsert", user, len(to_save), e, started)
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not save tasks to the database")

    _empty_old_trash(user, store, semester_store)

    # Every sync that read tasks moves "Last update from Moodle", even when nothing changed (Bug AB#637).
    # An empty list does not: it can also be a page the extension could not read.
    if unique:
        _save_last_synced(store, user.id, now)

    # The tasks are saved: now bring the student's Google Calendar up to date (never raises).
    calendar = google_calendar.refresh_exported(
        user.id, lambda: store.list_tasks(user.id, include_filtered=True), google_store, calendar_client, settings
    )

    response = SyncResponse(
        message=_sync_message(len(body.tasks)),
        received=len(body.tasks) + len(body.skipped),
        created=len(diff.new),
        updated=len(diff.modified),
        skipped=len(body.skipped),
        unchanged=len(diff.unchanged),
        # Counts the tasks that were not sent to Gemini this time too, by their saved verdict (Bug AB#644).
        filtered_out=sum(
            1 for row in rows
            if row.get("is_relevant", stored.get(row["moodle_id"], {}).get("is_relevant")) is False
        ),
        ai_applied=bool(ai_results) or (bool(unique) and not for_ai),
        calendar_updated=calendar.updated,
        calendar_failed=calendar.failed,
    )
    _log_sync_finished(user, response, len(unique), len(to_save), started)
    return response


def _empty_old_trash(user: CurrentUser, store: TaskStore, semester_store: SemesterStore) -> None:
    """Empty the trash once a semester (US 4.1.6, see trash.py). A failure only waits for the next sync."""
    try:
        store.empty_trash(user.id, empty_before(semester_store.get(user.id), datetime.now(timezone.utc)))
    except Exception:
        log.exception("Emptying the trash failed")


# --- Sync logs (US 3.2.4) ------------------------------------------------------------------------
# Counts, the student's user id (a UUID, never the email) and how long it took: never a title, a
# description, a link or a token (docs/security/logging-privacy.md). The timestamp is on every line
# (logging_config.py). The fields are also passed with `extra=`, so LOG_FORMAT=json has them as keys.


def _elapsed_ms(started: float) -> int:
    return round((time.perf_counter() - started) * 1000)


def _log_sync_finished(user: CurrentUser, response: SyncResponse, unique: int, written: int, started: float) -> None:
    counts = {
        "user_id": user.id,
        "received": response.received,
        "skipped": response.skipped,
        "unique": unique,
        "new": response.created,  # not "created": that name is taken on a LogRecord (its timestamp)
        "updated": response.updated,
        "unchanged": response.unchanged,
        "filtered_out": response.filtered_out,
        "ai_applied": response.ai_applied,
        "calendar_updated": response.calendar_updated,
        "calendar_failed": response.calendar_failed,
        "rows_written": written,
        "duration_ms": _elapsed_ms(started),
    }
    # "Sync finished: user_id=... received=12 unique=12 new=2 updated=1 ... duration_ms=840"
    log.info(
        "Sync finished: " + " ".join(f"{key}=%s" for key in counts),
        *counts.values(),
        extra={"event": "sync_finished", **counts},
    )


def _log_db_failure(what: str, operation: str, user: CurrentUser, rows: int, error: Exception, started: float) -> None:
    """The full traceback, with what was being done when the database failed."""
    fields = {
        "event": "sync_db_error",
        "operation": operation,
        "user_id": user.id,
        "rows": rows,
        "error_type": type(error).__name__,
        "error_code": str(getattr(error, "code", "") or ""),
        "duration_ms": _elapsed_ms(started),
    }
    log.exception(
        "%s: operation=%s user=%s rows=%d error=%s duration_ms=%d",
        what, operation, user.id, rows, describe(error), fields["duration_ms"],
        extra=fields,
    )


def _aware(name: str, value: datetime | None) -> datetime | None:
    """A range end must say which time zone it is in: 2026-12-06T00:00:00+02:00, or ...Z."""
    if value is not None and value.tzinfo is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"{name} must include a time zone offset, e.g. 2026-12-06T00:00:00+02:00",
        )
    return value


@app.get("/api/tasks", response_model=list[TaskOut], tags=["tasks"])
def list_tasks(
    include_filtered: bool = Query(False, description="Also return items Gemini marked as not relevant"),
    due_from: datetime | None = Query(
        None, description="Only tasks due at or after this moment (ISO 8601 with offset: 2026-12-06T00:00:00+02:00)",
    ),
    due_to: datetime | None = Query(
        None, description="Only tasks due at or before this moment (ISO 8601 with offset)"
    ),
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
):
    """Called by the dashboard. Returns the student's tasks, soonest deadline first.

    `due_from` / `due_to` (US 4.2.2, AB#24) keep only the tasks whose deadline is in that range,
    both ends included; either end can be left out. With a range, tasks without a deadline are left
    out. A range that ends before it starts, or an end without a time zone, is refused with 422.
    """
    due_from = _aware("due_from", due_from)
    due_to = _aware("due_to", due_to)
    if due_from is not None and due_to is not None and due_from > due_to:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "due_from must not be after due_to")
    try:
        return store.list_tasks(user.id, include_filtered, due_from=due_from, due_to=due_to)
    except Exception:
        log.exception("Reading tasks failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read tasks from the database")


@app.get("/api/tasks/search", response_model=list[TaskOut], tags=["tasks"])
def search_tasks(
    q: str = Query(
        "", max_length=MAX_QUERY_CHARS,
        description="Any text: words or parts of words from the title, the description or the course name",
    ),
    include_filtered: bool = Query(False, description="Also search items Gemini marked as not relevant"),
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
):
    """Called by the dashboard's search box as the student types (US 4.3.1, AB#27).

    Returns up to 50 of the student's tasks that contain every word of `q` (also inside a word),
    best match first. Only letters and digits are searched for (search.py), so an empty text or
    only punctuation returns [] without asking the database. The text itself is never logged.
    """
    terms = search_terms(q)
    if not terms:
        return []
    try:
        return store.search_tasks(user.id, terms, include_filtered, MAX_RESULTS)
    except Exception:
        log.exception("Searching tasks failed (%d words)", len(terms))
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not search tasks in the database")


# :path, because an id may contain "/" (Bug AB#646). The dashboard sends it as %2F, which the server decodes
# before it looks for the route.
@app.patch("/api/tasks/{moodle_id:path}", response_model=TaskOut, tags=["tasks"])
def update_task(
    body: TaskUpdate,
    moodle_id: str = Path(..., min_length=1, max_length=100),
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
    google_store: GoogleConnectionStore = Depends(google_router.get_google_store),
    calendar_client: google_calendar.CalendarClient = Depends(get_calendar_client),
):
    """Called by the dashboard (US 3.3.3): save the student's notes, hide the "deadline changed" notice,
    mark the task done / open again (Bug AB#597), move it to the trash or delete it from there (US 4.1.6).

    Only `notes`, `acknowledge_deadline_change`, `status` and `hidden` are accepted. The title, the description and the
    deadline belong to Moodle, and the sync keeps them up to date without touching the notes.
    Returns the task as it is now saved.

    A task moved to the trash (or deleted from it) leaves the student's Google Calendar too (US 4.4.5),
    so no alert comes for a task the student removed. Restoring it does not add it back.
    """
    try:
        task = store.update_task(user.id, moodle_id, body.changes())
    except EncryptionNotConfigured:
        log.error("Notes not saved: DATA_ENCRYPTION_KEYS is not set (US 3.4.3)")
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, NOTES_NOT_CONFIGURED_MESSAGE)
    except Exception:
        log.exception("Updating a task failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not save the task to the database")
    if task is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found")
    if body.status == "dismissed" or body.hidden:
        google_calendar.remove_task_event(moodle_id, user.id, google_store, calendar_client, settings)
    return task


EXPORT_FORMATS = {
    "ics": ("text/calendar; charset=utf-8", "deadlines.ics"),
    "csv": ("text/csv; charset=utf-8", "deadlines.csv"),
}


@app.get("/api/tasks/export", tags=["tasks"], response_class=StreamingResponse)
def export_tasks(
    format: str = Query("ics", pattern="^(ics|csv)$", description="ics for calendar apps, csv for spreadsheets"),
    moodle_id: str | None = Query(
        None, min_length=1, max_length=100,
        description="Only this task, as one calendar event (US 3.4.1), for a student without Google connected",
    ),
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
    reminder_store: reminders_router.ReminderStore = Depends(reminders_router.get_reminder_store),
):
    """Download all upcoming deadlines at once (US 3.4.2): an ICS calendar or a CSV file.

    Only tasks whose deadline is still ahead, that are not done and not filtered out by the AI.
    The file is streamed piece by piece, so a large schedule does not build up in memory.

    With `moodle_id` (US 3.4.1): only that task, whatever its state, as long as it has a deadline.
    The whole ICS file also holds the student's upcoming reminders, with an alert at their time
    (US 4.4.5). If they cannot be read, the deadlines are still exported.
    """
    try:
        tasks = store.list_tasks(user.id, include_filtered=moodle_id is not None)
    except Exception:
        log.exception("Reading tasks for the export failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read tasks from the database")
    if moodle_id is None:
        chosen = export.upcoming(tasks)
        media_type, filename = EXPORT_FORMATS[format]
    else:
        chosen = [t for t in tasks if t.moodle_id == moodle_id and t.due_date is not None]
        if not chosen:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found, or it has no deadline")
        media_type, filename = EXPORT_FORMATS[format][0], f"deadline.{format}"
    reminders = []
    if format == "ics" and moodle_id is None:
        try:
            reminders = list(export.upcoming_reminders(reminder_store.list(user.id)))
        except Exception:
            log.exception("Reading reminders for the export failed; exporting the deadlines only")
    pieces = export.ics_lines(chosen, reminders=reminders) if format == "ics" else export.csv_rows(chosen)
    return StreamingResponse(
        export.encode(pieces),
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"},
    )


@app.get("/api/courses", response_model=list[CourseOut], tags=["tasks"])
def list_student_courses(
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
):
    """The student's courses, for the course filter on the dashboard (US 4.3.2, AB#28).

    Built from the same tasks the dashboard shows, sorted by name, each with its number of tasks.
    """
    try:
        tasks = store.list_tasks(user.id, include_filtered=False)
    except Exception:
        log.exception("Reading tasks for the course list failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read your courses from the database")
    return courses.list_courses(tasks)


@app.post(
    "/api/tasks/calendar",
    response_model=google_calendar.ExportResult,
    tags=["tasks"],
    dependencies=[Depends(limit_per_student)],
)
def add_to_google_calendar(
    body: google_calendar.ExportRequest,
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
    store: TaskStore = Depends(get_store),
    google_store: GoogleConnectionStore = Depends(google_router.get_google_store),
    client: google_calendar.CalendarClient = Depends(get_calendar_client),
):
    """Add one deadline to the student's Google Calendar, or update it if it is already there (US 3.4.1).

    The event goes to the app's own "Moodle deadlines" calendar (made the first time). 409 when no Google
    account is connected or its access has expired (the message says to connect again; a student
    without Google can download the deadline with GET /api/tasks/export?moodle_id=...), 404 for an
    unknown task, 422 for a task without a deadline, 503 when Google is busy, 502 for other failures.
    """
    try:
        tasks = store.list_tasks(user.id, include_filtered=True)
    except Exception:
        log.exception("Reading the task for the calendar export failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read tasks from the database")
    task = next((t for t in tasks if t.moodle_id == body.moodle_id), None)
    if task is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found")
    try:
        result = google_calendar.export_task(task, user.id, google_store, client, settings)
    except google_calendar.CalendarError as e:
        raise HTTPException(e.status_code, e.message)
    except Exception:
        log.exception("Saving the calendar export failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, google_router.DATABASE_FAILED_MESSAGE)
    return google_calendar.ExportResult(moodle_id=task.moodle_id, status=result)


@app.get("/api/tasks/calendar", response_model=list[google_calendar.ExportedTask], tags=["tasks"])
def tasks_in_google_calendar(
    user: CurrentUser = Depends(get_current_user),
    google_store: GoogleConnectionStore = Depends(google_router.get_google_store),
):
    """The tasks already added to Google Calendar, with when (for the "In calendar" badge, US 4.4.2)."""
    try:
        exported = google_store.exported(user.id)
    except Exception:
        log.exception("Reading the exported deadlines failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, google_router.DATABASE_FAILED_MESSAGE)
    return [google_calendar.ExportedTask(moodle_id=m, exported_at=at) for m, at in sorted(exported.items())]


@app.get("/api/tasks/calendar/updates", response_model=list[google_calendar.CalendarUpdate], tags=["tasks"])
def calendar_updates(
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
    google_store: GoogleConnectionStore = Depends(google_router.get_google_store),
):
    """The events the sync updated because Moodle changed, since the student last dismissed the notice
    (US 4.4.4, AB#459: the status panel). Newest first; empty when not connected."""
    response.headers["Cache-Control"] = "no-store"
    try:
        connection = google_store.get(user.id)
        if connection is None:
            return []
        updates = google_store.sync_updates(user.id)
        if not updates:
            return []
        tasks = store.list_tasks(user.id, include_filtered=True)
    except Exception:
        log.exception("Reading the calendar updates failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, google_router.DATABASE_FAILED_MESSAGE)
    return google_calendar.unseen_updates(updates, connection.notices_seen_at, tasks)


@app.post("/api/tasks/seen", status_code=status.HTTP_204_NO_CONTENT, tags=["tasks"])
def tasks_seen(
    body: SeenTasks,
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
):
    """The student looked at these new and changed tasks (User Story AB#661), or closed the notice.

    Only the tasks the dashboard showed: one that a sync added meanwhile stays new. Their own tasks only.
    """
    try:
        store.mark_seen(user.id, body.moodle_ids)
    except Exception:
        log.exception("Saving that the new tasks were seen failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not save. Please try again.")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@app.post("/api/tasks/calendar/updates/seen", status_code=status.HTTP_204_NO_CONTENT, tags=["tasks"])
def calendar_updates_seen(
    user: CurrentUser = Depends(get_current_user),
    google_store: GoogleConnectionStore = Depends(google_router.get_google_store),
):
    """The student dismissed the notice ("Got it", US 4.4.4): the updates so far are not shown again."""
    try:
        google_store.set_notices_seen(user.id, datetime.now(timezone.utc))
    except Exception:
        log.exception("Saving that the calendar updates were seen failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, google_router.DATABASE_FAILED_MESSAGE)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _calendar_status(google_store: GoogleConnectionStore, user_id: str) -> CalendarStatus | None:
    """Is Google connected, and which tasks are in the calendar (US 4.4.2). None if it cannot be read."""
    try:
        if google_store.get(user_id) is None:
            return CalendarStatus(connected=False)
        return CalendarStatus(connected=True, in_calendar=google_store.exported(user_id))
    except Exception:
        log.exception("Reading the Google Calendar state for the dashboard failed")
        return None


@app.get("/api/dashboard", response_model=DashboardData, tags=["tasks"])
def dashboard(
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
    google_store: GoogleConnectionStore = Depends(google_router.get_google_store),
    reminder_store: reminders_router.ReminderStore = Depends(reminders_router.get_reminder_store),
):
    """Called by the dashboard when it opens (US 4.1.2): the task list and the widget counts together.

    One request and one query for the tasks, instead of GET /api/tasks plus GET /api/tasks/summary, which
    read the same tasks twice. The two endpoints stay for the other clients. `calendar` (US 4.4.2) says
    whether Google is connected and which tasks are already in the calendar. `task_reminders` (US 4.4.5)
    are the upcoming reminders set from tasks, for the cards.
    """
    try:
        everything = store.list_tasks(user.id, include_filtered=True)
    except Exception:
        log.exception("Reading tasks for the dashboard failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read tasks from the database")
    tasks = [t for t in everything if t.is_relevant]
    hidden_by_ai = sum(1 for t in everything if not t.is_relevant)
    # AB#661: the new tasks the AI hid, for "New from Moodle" (the others come with `tasks`).
    unseen_hidden = [t.moodle_id for t in everything if not t.is_relevant and t.unseen and t.status != "dismissed"]
    # US 4.4.2: the Google Calendar state comes with the tasks, so the dashboard still loads with one
    # request. If it cannot be read, the tasks still load and the "Add to calendar" button is hidden.
    return DashboardData(
        tasks=tasks, summary=summarize(tasks), calendar=_calendar_status(google_store, user.id),
        last_synced_at=_last_synced(store, user.id), hidden_by_ai=hidden_by_ai, unseen_hidden=unseen_hidden,
        task_reminders=_task_reminders(reminder_store, user.id),
    )


def _task_reminders(reminder_store, user_id: str) -> list:
    """The upcoming reminders set from tasks (US 4.4.5). A failure only logs: the dashboard still loads."""
    try:
        now = datetime.now(timezone.utc)
        return [
            r for r in reminder_store.list(user_id)
            if r.moodle_id and (r.starts_at if r.starts_at.tzinfo else r.starts_at.replace(tzinfo=timezone.utc)) > now
        ]
    except Exception as e:
        log.warning("Reading reminders for the dashboard failed (%s)", type(e).__name__)
        return []


@app.get("/api/tasks/summary", response_model=TaskSummary, tags=["tasks"])
def tasks_summary(
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
):
    """Called by the dashboard's summary widgets: how many tasks are overdue, due today, due this week.

    Counted from the same tasks as GET /api/tasks (filtered-out items are not counted),
    so the widgets always agree with the list.
    """
    try:
        tasks = store.list_tasks(user.id, include_filtered=False)
    except Exception:
        log.exception("Reading tasks for the summary failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read tasks from the database")
    return summarize(tasks)
