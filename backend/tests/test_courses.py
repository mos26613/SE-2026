"""The student's courses for the course filter (User Story 4.3.2, AB#28, tasks AB#79 and AB#82)."""
import pytest
from fastapi.testclient import TestClient

from app import ai_filter, main
from app.config import Settings, get_settings
from app.courses import course_key, list_courses
from app.db import MemoryStore
from app.models import TaskOut


@pytest.fixture
def client(monkeypatch):
    main.app.dependency_overrides[get_settings] = lambda: Settings(_env_file=None, supabase_url="", gemini_api_key="")
    monkeypatch.setattr(main, "_memory_store", MemoryStore())
    monkeypatch.setattr(ai_filter, "classify_tasks", lambda tasks, settings: {})
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def task(moodle_id, course_name=None, course_id=None):
    return TaskOut(moodle_id=moodle_id, title=f"Task {moodle_id}", course_name=course_name, moodle_course_id=course_id)


def test_the_course_key_prefers_the_moodle_id_then_the_name():
    assert course_key(task("1", "Algorithms", 101)) == "id:101"
    assert course_key(task("2", "Algorithms")) == "name:Algorithms"
    assert course_key(task("3", "  ")) == "none"
    assert course_key(task("4")) == "none"


def test_courses_are_counted_sorted_by_name_and_no_course_comes_last():
    courses = list_courses([
        task("1", "Physics", 7),
        task("2", "algorithms", 3),
        task("3", "Physics", 7),
        task("4"),
        task("5", "חדו\"א"),
    ])
    assert [(c.key, c.name, c.task_count) for c in courses] == [
        ("id:3", "algorithms", 1),
        ("id:7", "Physics", 2),
        ('name:חדו"א', 'חדו"א', 1),
        ("none", "No course", 1),
    ]


def test_a_course_takes_its_name_from_any_of_its_tasks():
    courses = list_courses([task("1", None, 9), task("2", "Databases", 9)])
    assert [(c.key, c.name, c.task_count) for c in courses] == [("id:9", "Databases", 2)]


def test_the_endpoint_lists_the_students_courses(client):
    client.post("/api/tasks/sync", json={"tasks": [
        {"moodle_id": "1", "title": "HW 1", "course_name": "Algorithms", "moodle_course_id": 101},
        {"moodle_id": "2", "title": "HW 2", "course_name": "Algorithms", "moodle_course_id": 101},
        {"moodle_id": "3", "title": "Lab", "course_name": "Physics", "moodle_course_id": 202},
    ]})
    r = client.get("/api/courses")
    assert r.status_code == 200
    assert r.json() == [
        {"key": "id:101", "name": "Algorithms", "moodle_course_id": 101, "task_count": 2},
        {"key": "id:202", "name": "Physics", "moodle_course_id": 202, "task_count": 1},
    ]


def test_no_tasks_means_no_courses(client):
    assert client.get("/api/courses").json() == []


def test_the_endpoint_needs_a_login_outside_dev_mode():
    main.app.dependency_overrides[get_settings] = lambda: Settings(
        _env_file=None, supabase_url="https://project.supabase.co", supabase_key="key", gemini_api_key=""
    )
    try:
        assert TestClient(main.app).get("/api/courses").status_code == 401
    finally:
        main.app.dependency_overrides.clear()
