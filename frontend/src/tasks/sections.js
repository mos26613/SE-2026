// Tasks in deadline order, grouped into date sections (User Story 4.2.1, AB#23).
//
// Sections follow calendar days in Israel time (Moodle deadlines are Israel time), wherever the
// browser is. "Today" is the rest of today, "Tomorrow" the next calendar day, "This week" the five
// days after tomorrow (so up to 7 calendar days ahead) and "Later" everything after that. Deadlines
// that already passed and tasks without a deadline get their own sections, first and last. Tasks the
// student marked done (Bug AB#597) leave the date sections and go to "Done", at the very end. Tasks in the trash
// (US 4.1.6) are in no section: they are on the Trash page.

export const TIME_ZONE = 'Asia/Jerusalem'

export const SECTIONS = [
  { key: 'past', label: 'Overdue' }, // highlighted in red (US 4.2.4)
  { key: 'today', label: 'Today' },
  { key: 'tomorrow', label: 'Tomorrow' },
  { key: 'week', label: 'This week' },
  { key: 'later', label: 'Later' },
  { key: 'none', label: 'No deadline' },
  { key: 'done', label: 'Done' },
]

const DAY_MS = 24 * 60 * 60 * 1000

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Did the student move the task to the trash (US 4.1.6)? Its status is 'dismissed'. */
export const inTrash = (task) => task?.status === 'dismissed'

/** A valid Date for the task's deadline, or null. */
export function deadlineOf(task) {
  if (!task?.due_date) return null
  const date = new Date(task.due_date)
  return Number.isNaN(date.getTime()) ? null : date
}

/** The calendar day of `date` in Israel, as a day number that can be subtracted. */
function israelDayNumber(date) {
  const [year, month, day] = dayFormat.format(date).split('-').map(Number)
  return Date.UTC(year, month - 1, day) / DAY_MS
}

/** Soonest deadline first; tasks without a deadline last. Ties keep their order (stable sort). */
export function sortByDeadline(tasks) {
  return [...tasks].sort((a, b) => {
    const da = deadlineOf(a)
    const db = deadlineOf(b)
    if (!da && !db) return 0
    if (!da) return 1
    if (!db) return -1
    return da - db
  })
}

/** Which section a task belongs to at the moment `now`. */
export function sectionKey(task, now = new Date()) {
  if (task?.status === 'done') return 'done'
  const deadline = deadlineOf(task)
  if (!deadline) return 'none'
  if (deadline < now) return 'past'
  const daysAhead = israelDayNumber(deadline) - israelDayNumber(now)
  if (daysAhead <= 0) return 'today'
  if (daysAhead === 1) return 'tomorrow'
  if (daysAhead <= 6) return 'week'
  return 'later'
}

/**
 * The tasks sorted by deadline and split into sections, in display order.
 * Empty sections and tasks in the trash are left out. Returns [{ key, label, tasks }].
 */
export function groupIntoSections(tasks, now = new Date()) {
  const buckets = new Map(SECTIONS.map((s) => [s.key, []]))
  for (const task of sortByDeadline(tasks.filter((t) => !inTrash(t)))) buckets.get(sectionKey(task, now)).push(task)
  return SECTIONS.filter((s) => buckets.get(s.key).length > 0).map((s) => ({ ...s, tasks: buckets.get(s.key) }))
}
