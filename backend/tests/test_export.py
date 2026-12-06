"""Bulk export of upcoming deadlines as ICS or CSV (User Story 3.4.2, AB#434)."""
import csv
import io
import time
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import ai_filter, export, main
from app.config import Settings, get_settings
from app.db import MemoryStore
from app.models import TaskOut

NOW = datetime(2026, 12, 3, 8, 0, tzinfo=timezone.utc)


def task(moodle_id, days, **extra):
    values = {"moodle_id": moodle_id, "title": f"Task {moodle_id}", "due_date": NOW + timedelta(days=days), **extra}
    return TaskOut(**values)


@pytest.fixture
def client(monkeypatch):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda tasks, settings: {})
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def sync(client, *tasks):
    r = client.post("/api/tasks/sync", json={"tasks": list(tasks)})
    assert r.status_code == 200


def future(days):
    return (datetime.now(timezone.utc) + timedelta(days=days)).isoformat()


# --- what is exported ---------------------------------------------------------------------


def test_only_upcoming_open_relevant_tasks_are_exported():
    tasks = [
        task("past", -1),
        task("soon", 1),
        task("done", 2, status="done"),
        task("filtered", 3, is_relevant=False),
        TaskOut(moodle_id="no-date", title="No deadline"),
        task("later", 30),
    ]
    assert [t.moodle_id for t in export.upcoming(tasks, now=NOW)] == ["soon", "later"]


# --- ICS ----------------------------------------------------------------------------------


def test_ics_has_one_event_per_task_with_a_stable_uid():
    text = "".join(export.ics_lines([task("971083", 2, course_name="Algorithms", ai_summary="Solve 1-4")], now=NOW))
    assert text.startswith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n")
    assert text.endswith("END:VCALENDAR\r\n")
    assert text.count("BEGIN:VEVENT") == 1
    assert "UID:971083@task-hub.se-2026\r\n" in text
    assert "DTSTART:20261205T080000Z\r\n" in text
    assert "SUMMARY:Task 971083 (Algorithms)\r\n" in text
    assert "TRIGGER:-PT24H" in text  # a reminder a day before


def test_ics_escapes_special_characters_and_folds_long_hebrew_lines():
    long_title = "תרגיל בית, חלק א; " * 10
    text = "".join(export.ics_lines([task("1", 2, title=long_title)], now=NOW))
    assert "\\," in text and "\\;" in text
    for line in text.split("\r\n"):
        assert len(line.encode("utf-8")) <= 75  # RFC 5545 line length
    unfolded = text.replace("\r\n ", "")
    assert long_title.replace(",", "\\,").replace(";", "\\;") in unfolded


# --- CSV ----------------------------------------------------------------------------------


def test_csv_has_a_header_and_one_row_per_task_and_opens_in_excel():
    text = "".join(export.csv_rows([task("1", 2, title="מבחן", course_name="חדו\"א", ai_priority=5)]))
    assert text.startswith("﻿")  # Excel reads Hebrew correctly with a BOM
    rows = list(csv.reader(io.StringIO(text.lstrip("﻿"))))
    assert rows[0] == export.CSV_COLUMNS
    assert rows[1][:2] == ["מבחן", 'חדו"א']
    assert rows[1][4] == "5"


def test_csv_dates_are_in_israel_time():
    """Excel shows the same hour as Moodle: 21:59 UTC is written as 23:59+02:00."""
    due = datetime(2026, 12, 5, 21, 59, tzinfo=timezone.utc)
    text = "".join(export.csv_rows([TaskOut(moodle_id="1", title="Homework", due_date=due)]))
    row = list(csv.reader(io.StringIO(text.lstrip("\ufeff"))))[1]
    assert row[2] == "2026-12-05T23:59:00+02:00"


def test_csv_neutralizes_spreadsheet_formulas():
    text = "".join(export.csv_rows([task("1", 2, title="=HYPERLINK(\"http://evil\")")]))
    assert "'=HYPERLINK" in text


# --- the endpoint -------------------------------------------------------------------------


def test_export_endpoint_streams_an_ics_attachment(client):
    sync(
        client,
        {"moodle_id": "1", "title": "Homework", "due_date": future(2)},
        {"moodle_id": "2", "title": "Old", "due_date": future(-2)},
    )
    r = client.get("/api/tasks/export", params={"format": "ics"})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/calendar")
    assert r.headers["content-disposition"] == 'attachment; filename="deadlines.ics"'
    assert r.text.count("BEGIN:VEVENT") == 1 and "SUMMARY:Homework" in r.text


def test_export_endpoint_csv_and_bad_format(client):
    sync(client, {"moodle_id": "1", "title": "Homework", "due_date": future(2)})
    r = client.get("/api/tasks/export", params={"format": "csv"})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    assert "Homework" in r.text

    assert client.get("/api/tasks/export", params={"format": "pdf"}).status_code == 422


def test_export_with_no_tasks_is_a_valid_empty_calendar(client):
    r = client.get("/api/tasks/export")
    assert r.status_code == 200
    assert "BEGIN:VCALENDAR" in r.text and "BEGIN:VEVENT" not in r.text


def test_export_requires_login_outside_dev_mode():
    main.app.dependency_overrides[get_settings] = lambda: Settings(
        _env_file=None, supabase_url="https://project.supabase.co", supabase_key="key", gemini_api_key=""
    )
    try:
        assert TestClient(main.app).get("/api/tasks/export").status_code == 401
    finally:
        main.app.dependency_overrides.clear()


# --- large datasets (task 3.4.2.4) --------------------------------------------------------


def test_a_large_export_is_streamed_in_chunks_and_finishes_quickly():
    tasks = [task(str(i), 1 + i % 120, course_name="Course", ai_summary="x" * 200) for i in range(20_000)]

    started = time.perf_counter()
    chunks = list(export.encode(export.ics_lines(export.upcoming(tasks, now=NOW), now=NOW)))
    elapsed = time.perf_counter() - started

    assert len(chunks) > 10  # sent piece by piece, not as one big string
    assert max(len(c) for c in chunks) < 200_000
    assert b"".join(chunks).count(b"BEGIN:VEVENT") == 20_000
    assert elapsed < 10, f"20,000 tasks took {elapsed:.1f}s"
