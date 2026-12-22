"""Sync logging (User Story 3.2.4, AB#402).

- AC 1: a successful sync writes one summary line with the exact time and the counts.
- AC 2: a database failure writes the full traceback, with the operation, the student's user id, the
  number of rows, the error type and code, and how long it took.
- AC 3: no title, description, email or token in those lines (the masking of US 1.3.4 still applies,
  also to the JSON fields).
- The level and the format come from LOG_LEVEL and LOG_FORMAT (logging_config.py).
"""
import io
import json
import logging
import re

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import ai_filter, main
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.logging_config import JSONFormatter, configure_logging

DEV_USER = "00000000-0000-0000-0000-000000000001"
TASKS = [
    {"moodle_id": "101", "title": "Homework 3 for student@g.jct.ac.il", "course_name": "Algorithms",
     "description": "My private answer is 42", "due_date": "2026-12-05T23:59:00+02:00"},
    {"moodle_id": "102", "title": "Midterm exam", "course_name": "Calculus", "due_date": "2026-12-01T09:00:00+02:00"},
    {"moodle_id": "103", "title": "Welcome to the forum", "course_name": "Calculus"},
]
# A made-up token. It is joined from its parts so the secret scanner (gitleaks) does not take it for a real one.
TOKEN = ".".join(["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJzdHVkZW50In0", "c2lnbmF0dXJl"])
CONTENT = ["Homework 3", "student@g.jct.ac.il", "private answer", "Midterm", "Welcome to the forum", TOKEN]


@pytest.fixture
def client(monkeypatch):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda tasks, settings: {})
    yield TestClient(main.app, headers={"Authorization": f"Bearer {TOKEN}"})
    main.app.dependency_overrides.clear()


@pytest.fixture
def output():
    """A handler on the root logger that writes like production does: our formatter and the privacy filter."""
    root = logging.getLogger()
    level = root.level
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    root.addHandler(handler)

    def configure(log_format="text", log_level="INFO"):
        configure_logging(log_level, log_format)
        return stream

    yield configure
    root.removeHandler(handler)
    root.setLevel(level)


def records(caplog, event):
    return [r for r in caplog.records if getattr(r, "event", None) == event]


class DatabaseDown(Exception):
    code = "PGRST000"


# --- AC 1: the summary of a successful sync --------------------------------------------------------

def test_a_successful_sync_logs_one_summary_line_with_the_counts(client, caplog):
    caplog.set_level(logging.INFO)
    assert client.post("/api/tasks/sync", json={"tasks": TASKS + [TASKS[0]]}).status_code == 200

    [line] = records(caplog, "sync_finished")
    assert line.levelname == "INFO" and line.name == "task-api"
    assert (line.user_id, line.received, line.unique) == (DEV_USER, 4, 3)  # the same task sent twice counts once
    assert (line.new, line.updated, line.unchanged) == (3, 0, 0)
    assert (line.filtered_out, line.ai_applied, line.rows_written) == (0, False, 3)
    assert isinstance(line.duration_ms, int) and line.duration_ms >= 0
    assert line.getMessage() == (
        f"Sync finished: user_id={DEV_USER} received=4 skipped=0 unique=3 new=3 updated=0 unchanged=0 "
        "filtered_out=0 ai_applied=False calendar_updated=0 calendar_failed=0 "
        f"rows_written=3 duration_ms={line.duration_ms}"
    )


def test_a_second_identical_sync_logs_unchanged_tasks_and_no_writes(client, caplog):
    client.post("/api/tasks/sync", json={"tasks": TASKS})
    caplog.clear()
    caplog.set_level(logging.INFO)
    client.post("/api/tasks/sync", json={"tasks": TASKS})

    [line] = records(caplog, "sync_finished")
    assert (line.new, line.updated, line.unchanged, line.rows_written) == (0, 0, 3, 0)


def test_the_summary_line_has_an_exact_utc_timestamp(client, output):
    stream = output("text")
    client.post("/api/tasks/sync", json={"tasks": TASKS})

    [line] = [ln for ln in stream.getvalue().splitlines() if "Sync finished" in ln]
    assert re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z INFO task-api: Sync finished: user_id=", line)


def test_a_failed_sync_writes_no_summary_line(client, caplog, monkeypatch):
    def boom(user_id, rows):
        raise DatabaseDown("connection refused")

    monkeypatch.setattr(main._memory_store, "upsert", boom)
    caplog.set_level(logging.INFO)
    assert client.post("/api/tasks/sync", json={"tasks": TASKS}).status_code == 502
    assert records(caplog, "sync_finished") == []


# --- AC 2: database failures -----------------------------------------------------------------------

@pytest.mark.parametrize(
    "operation, message, answer",
    [
        ("existing_tasks", "Reading saved tasks failed", "Could not read saved tasks from the database"),
        ("upsert", "Saving tasks failed", "Could not save tasks to the database"),
    ],
)
def test_a_database_failure_logs_the_traceback_and_details(client, caplog, monkeypatch, operation, message, answer):
    def boom(*args):
        raise DatabaseDown("could not connect to the database")

    rows = 3  # the three tasks of the sync: looked up, or to be saved
    monkeypatch.setattr(main._memory_store, operation, boom)
    caplog.set_level(logging.INFO)
    r = client.post("/api/tasks/sync", json={"tasks": TASKS})
    assert r.status_code == 502 and r.json() == {"detail": answer}  # the student sees the same answer as before

    [line] = records(caplog, "sync_db_error")
    assert line.levelname == "ERROR"
    # The full stack trace (the privacy filter keeps it as masked text in exc_text).
    assert "Traceback" in line.exc_text and "DatabaseDown: could not connect" in line.exc_text
    assert (line.operation, line.user_id, line.rows) == (operation, DEV_USER, rows)
    assert (line.error_type, line.error_code) == ("DatabaseDown", "PGRST000")
    assert isinstance(line.duration_ms, int)
    expected = f"{message}: operation={operation} user={DEV_USER} rows={rows} error=DatabaseDown [PGRST000]"
    assert line.getMessage().startswith(expected)
    assert "in boom" in caplog.text and "Traceback" in caplog.text


def test_an_error_without_a_code_logs_an_empty_code(client, caplog, monkeypatch):
    def boom(*args):
        raise RuntimeError("db write failure")

    monkeypatch.setattr(main._memory_store, "upsert", boom)
    caplog.set_level(logging.INFO)
    client.post("/api/tasks/sync", json={"tasks": TASKS})
    [line] = records(caplog, "sync_db_error")
    assert (line.error_type, line.error_code) == ("RuntimeError", "")


# --- AC 3: nothing sensitive in the sync logs ------------------------------------------------------

@pytest.mark.parametrize("log_format", ["text", "json"])
def test_the_sync_logs_hold_no_task_content_and_no_token(client, output, log_format):
    stream = output(log_format)
    client.post("/api/tasks/sync", json={"tasks": TASKS})
    written = stream.getvalue()
    assert "Sync finished" in written
    for text in CONTENT:
        assert text not in written


def test_an_email_in_a_database_error_is_masked_in_the_traceback(client, output, monkeypatch):
    def boom(*args):
        raise DatabaseDown("row for student@g.jct.ac.il was rejected")

    monkeypatch.setattr(main._memory_store, "upsert", boom)
    stream = output("json")
    client.post("/api/tasks/sync", json={"tasks": TASKS})

    [entry] = [json.loads(ln) for ln in stream.getvalue().splitlines() if '"sync_db_error"' in ln]
    assert "s***@g.jct.ac.il" in entry["message"] and "s***@g.jct.ac.il" in entry["traceback"]
    assert "student@g.jct.ac.il" not in json.dumps(entry)


def test_the_json_formatter_masks_extra_fields():
    record = logging.LogRecord("task-api", logging.INFO, __file__, 1, "x", None, None)
    record.note = "contact student@g.jct.ac.il with Bearer abc.def"
    record.count = 3
    record.color_message = "\x1b[36mx\x1b[0m"  # added by uvicorn: not a field of ours
    entry = json.loads(JSONFormatter().format(record))
    assert entry["note"] == "contact s***@g.jct.ac.il with Bearer [REDACTED]"
    assert entry["count"] == 3
    assert "color_message" not in entry


# --- Task 403: level and format --------------------------------------------------------------------

def test_json_lines_parse_and_carry_the_fields(client, output):
    stream = output("json")
    client.post("/api/tasks/sync", json={"tasks": TASKS})

    entries = [json.loads(ln) for ln in stream.getvalue().splitlines()]  # every line is valid JSON
    [summary] = [e for e in entries if e.get("event") == "sync_finished"]
    assert re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$", summary["time"])
    assert (summary["level"], summary["logger"]) == ("INFO", "task-api")
    assert (summary["user_id"], summary["received"], summary["new"], summary["rows_written"]) == (DEV_USER, 3, 3, 3)
    assert summary["ai_applied"] is False


def test_log_level_hides_the_summary_line_below_it(client, output):
    stream = output("text", "WARNING")
    assert logging.getLogger().level == logging.WARNING
    client.post("/api/tasks/sync", json={"tasks": TASKS})
    assert "Sync finished" not in stream.getvalue()


def test_the_settings_accept_any_case_and_reject_unknown_values():
    settings = Settings(_env_file=None, log_level=" debug ", log_format="JSON")
    assert (settings.log_level, settings.log_format) == ("DEBUG", "json")
    assert (Settings(_env_file=None).log_level, Settings(_env_file=None).log_format) == ("INFO", "text")
    with pytest.raises(ValidationError):
        Settings(_env_file=None, log_level="LOUD")
    with pytest.raises(ValidationError):
        Settings(_env_file=None, log_format="xml")


def test_configure_logging_is_safe_to_call_twice(output):
    stream = output("text")
    configure_logging("INFO", "text")
    logging.getLogger("task-api").info("once")
    assert stream.getvalue().count("once") == 1
    handler = next(h for h in logging.getLogger().handlers if getattr(h, "stream", None) is stream)
    assert len(handler.filters) == 1  # the privacy filter, added only once
