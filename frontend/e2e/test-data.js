// The test data of the system tests: one student's synced Moodle assignments, sent to the real
// backend through POST /api/tasks/sync (the extension's own endpoint) before the tests start.
// Deadlines are relative to the moment of the run, so the "this week" / "overdue" answers never go stale.

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function isoIn(ms, now) {
  return new Date(now + ms).toISOString()
}

export const TASK = {
  linearHomework: { moodle_id: 'e2e-101', title: 'Linear Algebra - Homework 3', course_name: 'Linear Algebra', moodle_course_id: 9201, in: 1 * DAY, description: 'Eigenvalues and eigenvectors, questions 1-6.' },
  heapExercise: { moodle_id: 'e2e-102', title: 'Data Structures - Exercise 5', course_name: 'Data Structures', moodle_course_id: 9202, in: 3 * DAY, description: 'Implement a binary heap with decrease-key.' },
  hebrewExercise: { moodle_id: 'e2e-105', title: 'תרגיל בית 4', course_name: 'מבני נתונים', moodle_course_id: 9205, in: 5 * DAY, description: 'עצי חיפוש בינאריים' },
  physicsReport: { moodle_id: 'e2e-103', title: 'Physics lab report', course_name: 'Physics 1', moodle_course_id: 9203, in: 20 * DAY, description: 'Pendulum experiment.' },
  probabilityHomework: { moodle_id: 'e2e-106', title: 'Probability homework 1', course_name: 'Probability', moodle_course_id: 9206, in: 45 * DAY, description: 'Conditional probability.' },
  calculusQuiz: { moodle_id: 'e2e-104', title: 'Calculus quiz 2', course_name: 'Calculus', moodle_course_id: 9204, in: -2 * DAY - 2 * HOUR, description: 'Limits and derivatives.' },
  readingNoDeadline: { moodle_id: 'e2e-107', title: 'Reading: chapter 2', course_name: 'Linear Algebra', moodle_course_id: 9201, in: null, description: 'Vector spaces.' },
}

export const ALL_TASKS = Object.values(TASK)
export const COURSE_COUNT = new Set(ALL_TASKS.map((t) => t.course_name)).size

/** The body of POST /api/tasks/sync, as the extension sends it. */
export function syncBody(now = Date.now()) {
  return {
    tasks: ALL_TASKS.map(({ in: offset, ...task }) => ({
      ...task,
      due_date: offset === null ? null : isoIn(offset, now),
      moodle_url: `https://moodle.jct.ac.il/mod/assign/view.php?id=${task.moodle_id.slice(4)}`,
    })),
  }
}
