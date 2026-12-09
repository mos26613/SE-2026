"""The student's courses, for the course filter on the dashboard (User Story 4.3.2, AB#28, task AB#79).

The list is built from the student's own tasks (the ones the dashboard shows: not filtered out by the
AI), so it contains exactly the courses the filter can match, with how many tasks each has. A course
is identified by its Moodle course id when the task has one, otherwise by its name, which is what
older syncs saved. Tasks without any course are grouped as "No course".
"""
from __future__ import annotations

from collections.abc import Iterable

from .models import CourseOut, TaskOut

NO_COURSE_KEY = "none"
NO_COURSE_NAME = "No course"


def course_key(task: TaskOut) -> str:
    """The same key the dashboard uses (frontend/src/tasks/courseFilter.js)."""
    if task.moodle_course_id is not None:
        return f"id:{task.moodle_course_id}"
    name = (task.course_name or "").strip()
    return f"name:{name}" if name else NO_COURSE_KEY


def list_courses(tasks: Iterable[TaskOut]) -> list[CourseOut]:
    """One entry per course, sorted by name (Hebrew and English alike), "No course" last."""
    courses: dict[str, CourseOut] = {}
    for task in tasks:
        key = course_key(task)
        course = courses.get(key)
        if course is None:
            name = (task.course_name or "").strip() or NO_COURSE_NAME
            course = courses[key] = CourseOut(key=key, name=name, moodle_course_id=task.moodle_course_id, task_count=0)
        elif course.name == NO_COURSE_NAME and (task.course_name or "").strip():
            course.name = task.course_name.strip()  # a later task of the same course has its name
        course.task_count += 1
    return sorted(courses.values(), key=lambda c: (c.key == NO_COURSE_KEY, c.name.casefold(), c.key))
