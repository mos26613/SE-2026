// Filter the dashboard by course (User Story 4.3.2, AB#28).
//
// A course is identified the same way as by the backend (backend/app/courses.py):
//   "id:<moodle_course_id>"  when the task has Moodle's course id
//   "name:<course name>"     otherwise (older syncs)
//   "none"                   for tasks without a course
// ALL_COURSES ("") means no course filter.
//
// The chosen course is remembered in this browser between sessions (task AB#81): it is kept in
// localStorage, so it is still selected after closing the tab, a reload or signing in again. If that
// course has no tasks any more, the dashboard shows all courses instead of an empty list.

export const ALL_COURSES = ''
export const NO_COURSE_KEY = 'none'
const STORAGE_KEY = 'taskhub.courseFilter'

export function courseKey(task) {
  if (task?.moodle_course_id !== null && task?.moodle_course_id !== undefined) return `id:${task.moodle_course_id}`
  const name = (task?.course_name ?? '').trim()
  return name ? `name:${name}` : NO_COURSE_KEY
}

/** The tasks of one course, or all of them when `key` is ALL_COURSES. */
export function filterByCourse(tasks, key) {
  if (!key) return tasks
  return tasks.filter((t) => courseKey(t) === key)
}

/**
 * The course list built from the tasks, the same list as GET /api/courses: [{ key, name, task_count }],
 * sorted by name, "No course" last. The dashboard builds it from the tasks it already has, so it
 * still loads with one request (US 4.1.2) and the list also works with the saved tasks offline.
 */
export function coursesFromTasks(tasks) {
  const byKey = new Map()
  for (const task of tasks) {
    const key = courseKey(task)
    const name = (task.course_name ?? '').trim()
    const course = byKey.get(key) ?? { key, name: name || 'No course', moodle_course_id: task.moodle_course_id ?? null, task_count: 0 }
    if (course.name === 'No course' && name) course.name = name
    course.task_count += 1
    byKey.set(key, course)
  }
  return [...byKey.values()].sort((a, b) =>
    a.key === NO_COURSE_KEY ? 1 : b.key === NO_COURSE_KEY ? -1 : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  )
}

/** The remembered course, or ALL_COURSES. Storage can be blocked (private mode): then nothing is remembered. */
export function readSavedCourse() {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? ALL_COURSES
  } catch {
    return ALL_COURSES
  }
}

export function saveCourse(key) {
  try {
    if (key) window.localStorage.setItem(STORAGE_KEY, key)
    else window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Storage blocked: the filter still works for this visit.
  }
}
