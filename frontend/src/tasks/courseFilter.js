// Filter the dashboard by course (User Story 4.3.2, AB#28).
//
// A course is identified the same way as by the backend (backend/app/courses.py):
//   "id:<moodle_course_id>"  when the task has Moodle's course id
//   "name:<course name>"     otherwise (older syncs)
//   "none"                   for tasks without a course
// ALL_COURSES ("") means no course filter.
//
// The chosen course is remembered between sessions (task AB#81): it is kept in localStorage under a
// key of its own for each student (`taskhub.courseFilter.<user id>`), so it is still selected after
// closing the tab, a reload or signing in again, and another student signing in on the same browser
// does not get it. If that course has no tasks any more, the dashboard shows all courses instead.

export const ALL_COURSES = ''
export const NO_COURSE_KEY = 'none'
const STORAGE_PREFIX = 'taskhub.courseFilter'

/** The student's id (`sub`) from their Supabase access token, or '' when it cannot be read. */
export function userIdFromToken(token) {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const sub = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '='))).sub
    return typeof sub === 'string' ? sub : ''
  } catch {
    return ''
  }
}

const storageKey = (userId) => `${STORAGE_PREFIX}.${userId}`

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
 * The course list built from the tasks, the same list in the same order as GET /api/courses:
 * [{ key, name, task_count }], sorted by name ignoring case, by character code like the server's
 * casefold() sort (not by locale, which could order mixed Hebrew and English names differently),
 * "No course" last. The dashboard builds it from the tasks it already has, so it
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
  const order = (c) => [c.key === NO_COURSE_KEY ? 1 : 0, c.name.toLowerCase(), c.key]
  return [...byKey.values()].sort((a, b) => {
    const [x, y] = [order(a), order(b)]
    for (let i = 0; i < x.length; i += 1) {
      if (x[i] < y[i]) return -1
      if (x[i] > y[i]) return 1
    }
    return 0
  })
}

/**
 * The course this student chose last, or ALL_COURSES. Nothing is remembered without a student id, or
 * when storage is blocked (private mode).
 */
export function readSavedCourse(userId) {
  if (!userId) return ALL_COURSES
  try {
    return window.localStorage.getItem(storageKey(userId)) ?? ALL_COURSES
  } catch {
    return ALL_COURSES
  }
}

export function saveCourse(userId, key) {
  if (!userId) return
  try {
    if (key) window.localStorage.setItem(storageKey(userId), key)
    else window.localStorage.removeItem(storageKey(userId))
  } catch {
    // Storage blocked: the filter still works for this visit.
  }
}
