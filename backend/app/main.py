"""Smart Student Task Hub API.

Flow for every sync:
  Chrome extension --POST /api/tasks/sync--> validate (models.py)
                                           -> compare with saved tasks (change_detection.py)
                                           -> Gemini filter (ai_filter.py)
                                           -> save new and changed tasks to Supabase (db.py)
  React dashboard  --GET /api/tasks------> read from Supabase
  React dashboard  --PATCH /api/tasks/{moodle_id}--> the student's notes, "I saw the new deadline"
  React dashboard  --POST /api/chat------> study assistant (chat.py -> Gemini)
  React dashboard  --POST /api/appeals/analyze--> grounds for an appeal (appeal.py -> Gemini)

Run locally:   python -m uvicorn app.main:app --reload
Then open:     http://localhost:8000/docs
"""
import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Path, Query, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import StreamingResponse

from . import ai_filter, export, log_privacy, sync_worker  # noqa: F401 (ai_filter: tests patch main.ai_filter)
from .auth import CurrentUser, get_current_user
from .change_detection import compare_with_stored, deadline_change_fields
from .config import Settings, get_settings
from .db_health import DatabaseStatus, check_database, log_startup_check
from .db import MemoryStore, SupabaseStore, TaskStore
from .db_retry import RetryingStore, RetryPolicy
from .models import AIResult, SyncRequest, SyncResponse, TaskIn, TaskOut, TaskUpdate
from .rate_limit import RateLimitMiddleware, limit_per_student
from .routers import auth as auth_router
from .routers import appeals as appeals_router
from .routers import chat as chat_router
from .summary import DashboardData, TaskSummary, summarize

logging.basicConfig(level=logging.INFO)
# Emails, Authorization headers, tokens and ID numbers are masked in every log line (US 1.3.4).
log_privacy.install()
log = logging.getLogger("task-api")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Again on startup: uvicorn sets up its own log handlers after this module is imported.
    log_privacy.install()
    # Check the Supabase connection once on startup and log it (task 3.2.1.3, see db_health.py).
    app.state.database = log_startup_check(get_settings())
    yield


app = FastAPI(
    lifespan=lifespan,
    title="Smart Student Task Hub API",
    description="Receives Moodle assignments from the Chrome extension, filters them with Gemini, "
    "stores them in Supabase and serves them to the dashboard.",
    version="0.1.0",
)

# The per-IP ceiling on the sync endpoint (US 3.1.4, see rate_limit.py); the per-student quota is the
# dependency limit_per_student on the endpoint. Added before CORS, so CORS wraps it: a 429 answer still
# carries the CORS headers and the browser or the extension can read it.
app.add_middleware(RateLimitMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_settings().cors_origin_list,
    allow_origin_regex=r"chrome-extension://.*",
    allow_methods=["GET", "POST", "PATCH"],  # PATCH: the student's notes on a task (US 3.3.3)
    allow_headers=["Authorization", "Content-Type"],
    expose_headers=[
        "Content-Disposition", "Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining", "X-RateLimit-Reset",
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

# One shared in-memory store for dev mode.
_memory_store = MemoryStore()


def get_store(
    user: CurrentUser = Depends(get_current_user),
    settings: Settings = Depends(get_settings),
) -> TaskStore:
    if settings.dev_mode:
        return _memory_store
    # Transient database errors are retried with backoff before the request fails (US 3.2.3).
    return RetryingStore(SupabaseStore(settings, user.access_token), RetryPolicy.from_settings(settings))


# Fields that only some pages of Moodle give us. When missing, the saved value is kept.
OPTIONAL_FIELDS = ("course_name", "moodle_course_id", "description", "moodle_url")


def _to_row(task: TaskIn, ai: AIResult | None) -> dict:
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
    if ai is not None:
        row.update(
            is_relevant=ai.is_relevant,
            ai_category=ai.category,
            ai_priority=ai.priority,
            ai_summary=ai.summary,
        )
    return row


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
    """
    startup: DatabaseStatus | None = getattr(app.state, "database", None)
    return {
        "status": "ok",
        "mode": "dev (in-memory)" if settings.dev_mode else "supabase",
        "database": startup.status if startup else "not checked yet",
        "ai": "on" if settings.gemini_api_key else "off (no GEMINI_API_KEY)",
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


def _sync_message(count: int) -> str:
    """The success message the extension shows after a sync (US 3.1.1)."""
    return f"Synced {count} task" + ("" if count == 1 else "s")


@app.post("/api/tasks/sync", response_model=SyncResponse, tags=["tasks"], dependencies=[Depends(limit_per_student)])
def sync_tasks(
    body: SyncRequest,
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
    settings: Settings = Depends(get_settings),
):
    """Called by the Chrome extension with every assignment it found on Moodle."""
    if len(body.tasks) > settings.max_tasks_per_sync:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            f"Too many tasks in one sync (max {settings.max_tasks_per_sync})",
        )

    # The same assignment twice in one batch: keep the last copy.
    unique = list({t.moodle_id: t for t in body.tasks}.values())

    # What we already have for these tasks: one query for the whole batch.
    try:
        stored = store.existing_tasks(user.id, [t.moodle_id for t in unique])
    except Exception:
        log.exception("Reading saved tasks failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read saved tasks from the database")

    # Gemini runs in concurrent batches on a shared worker pool; a failed batch only loses its own AI fields (US 3.3.4).
    ai_results = sync_worker.classify_in_batches(unique, settings)
    rows = [_to_row(t, ai_results.get(t.moodle_id)) for t in unique]

    # Which tasks are new, which changed on Moodle, and which came back identical (US 3.3.1).
    diff = compare_with_stored(stored, rows)
    new_ids, modified_ids, refresh_ids = set(diff.new), set(diff.modified), set(diff.refresh)

    to_save = []
    for row in rows:
        moodle_id = row["moodle_id"]
        if moodle_id in modified_ids:
            # The "Recently Modified" flag. Moodle's title, description and deadline are saved as they are
            # (the official deadline wins); a moved deadline on a task with notes also gets the notice (US 3.3.3).
            to_save.append({**row, "is_modified": True, **deadline_change_fields(stored[moodle_id], row)})
        elif moodle_id in new_ids:
            to_save.append(row)
        elif moodle_id in refresh_ids:
            # Identical on Moodle, but a link, the course or a first description has to be saved.
            # Not flagged: nothing changed that the student needs to be told about.
            to_save.append(row)
        elif "ai_category" in row and stored[moodle_id].get("ai_category") is None:
            # Identical on Moodle, but the AI has not looked at it before: save only to add its verdict.
            to_save.append(row)
        # Otherwise the task is identical to what we have: no database write.

    try:
        store.upsert(user.id, to_save)
    except Exception:
        log.exception("Saving tasks failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not save tasks to the database")

    return SyncResponse(
        message=_sync_message(len(body.tasks)),
        received=len(body.tasks),
        created=len(diff.new),
        updated=len(diff.modified),
        unchanged=len(diff.unchanged),
        filtered_out=sum(1 for r in ai_results.values() if not r.is_relevant),
        ai_applied=bool(ai_results),
    )


@app.get("/api/tasks", response_model=list[TaskOut], tags=["tasks"])
def list_tasks(
    include_filtered: bool = Query(False, description="Also return items Gemini marked as not relevant"),
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
):
    """Called by the dashboard. Returns the student's tasks, soonest deadline first."""
    try:
        return store.list_tasks(user.id, include_filtered)
    except Exception:
        log.exception("Reading tasks failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read tasks from the database")


@app.patch("/api/tasks/{moodle_id}", response_model=TaskOut, tags=["tasks"])
def update_task(
    body: TaskUpdate,
    moodle_id: str = Path(..., min_length=1, max_length=100),
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
):
    """Called by the dashboard (US 3.3.3): save the student's notes, or hide the "deadline changed" notice.

    Only `notes` and `acknowledge_deadline_change` are accepted. The title, the description and the
    deadline belong to Moodle, and the sync keeps them up to date without touching the notes.
    Returns the task as it is now saved.
    """
    try:
        task = store.update_task(user.id, moodle_id, body.changes())
    except Exception:
        log.exception("Updating a task failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not save the task to the database")
    if task is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Task not found")
    return task


EXPORT_FORMATS = {
    "ics": ("text/calendar; charset=utf-8", "deadlines.ics"),
    "csv": ("text/csv; charset=utf-8", "deadlines.csv"),
}


@app.get("/api/tasks/export", tags=["tasks"], response_class=StreamingResponse)
def export_tasks(
    format: str = Query("ics", pattern="^(ics|csv)$", description="ics for calendar apps, csv for spreadsheets"),
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
):
    """Download all upcoming deadlines at once (US 3.4.2): an ICS calendar or a CSV file.

    Only tasks whose deadline is still ahead, that are not done and not filtered out by the AI.
    The file is streamed piece by piece, so a large schedule does not build up in memory.
    """
    try:
        tasks = store.list_tasks(user.id, include_filtered=False)
    except Exception:
        log.exception("Reading tasks for the export failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read tasks from the database")
    upcoming = export.upcoming(tasks)
    pieces = export.ics_lines(upcoming) if format == "ics" else export.csv_rows(upcoming)
    media_type, filename = EXPORT_FORMATS[format]
    return StreamingResponse(
        export.encode(pieces),
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"},
    )


@app.get("/api/dashboard", response_model=DashboardData, tags=["tasks"])
def dashboard(
    user: CurrentUser = Depends(get_current_user),
    store: TaskStore = Depends(get_store),
):
    """Called by the dashboard when it opens (US 4.1.2): the task list and the widget counts together.

    One request and one database query, instead of GET /api/tasks plus GET /api/tasks/summary, which
    read the same tasks twice. The two endpoints stay for the other clients.
    """
    try:
        tasks = store.list_tasks(user.id, include_filtered=False)
    except Exception:
        log.exception("Reading tasks for the dashboard failed")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Could not read tasks from the database")
    return DashboardData(tasks=tasks, summary=summarize(tasks))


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
