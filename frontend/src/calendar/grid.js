// Dates for the semester calendar (User Story 4.3.3, AB#29). No calendar library: the views need
// only a month grid and a week row, and a library such as FullCalendar would add ~250 KB to the
// bundle and its own styling for two simple layouts (decision recorded in docs/ui/calendar.md).
//
// All days are calendar days in Israel time (Moodle deadlines are Israel time), wherever the browser
// is. A "day" is written as 'YYYY-MM-DD'. Weeks start on Sunday, as in Israel.

export const TIME_ZONE = 'Asia/Jerusalem'
const DAY_MS = 24 * 60 * 60 * 1000

const dayKeyFormat = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' })

/** 'YYYY-MM-DD' of an exact moment, in Israel. */
export function dayKey(date) {
  return dayKeyFormat.format(date)
}

/** HH:MM of an exact moment, in Israel. */
export function timeOfDay(date) {
  return timeFormat.format(date)
}

// Day keys are handled as UTC midnights, so adding days never meets a DST change.
function toUtc(key) {
  const [y, m, d] = key.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

function fromUtc(date) {
  return date.toISOString().slice(0, 10)
}

export function addDays(key, days) {
  return fromUtc(new Date(toUtc(key).getTime() + days * DAY_MS))
}

export function addMonths(key, months) {
  const date = toUtc(key)
  return fromUtc(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1)))
}

/** The Sunday on or before the day. */
export function startOfWeek(key) {
  return addDays(key, -toUtc(key).getUTCDay())
}

export function sameMonth(a, b) {
  return a.slice(0, 7) === b.slice(0, 7)
}

/** The 7 days of the week that contains `key`, Sunday first. */
export function weekDays(key) {
  const start = startOfWeek(key)
  return Array.from({ length: 7 }, (_, i) => addDays(start, i))
}

/** Full weeks (rows of 7 days) covering the month of `key`: 4 to 6 rows. */
export function monthWeeks(key) {
  const first = `${key.slice(0, 7)}-01`
  const weeks = []
  let day = startOfWeek(first)
  do {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(day, i)))
    day = addDays(day, 7)
  } while (sameMonth(day, first))
  return weeks
}

const titleFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' })
const shortFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' })

export function monthTitle(key) {
  return titleFormat.format(toUtc(key))
}

export function weekTitle(key) {
  const days = weekDays(key)
  return `${shortFormat.format(toUtc(days[0]))} – ${shortFormat.format(toUtc(days[6]))} ${days[6].slice(0, 4)}`
}

export function dayNumber(key) {
  return Number(key.slice(8, 10))
}

/** Tasks mapped to calendar events: { [dayKey]: [{ task, time }] }, each day sorted by time. */
export function eventsByDay(tasks) {
  const byDay = {}
  for (const task of tasks) {
    if (!task.due_date) continue
    const due = new Date(task.due_date)
    if (Number.isNaN(due.getTime())) continue
    const key = dayKey(due)
    ;(byDay[key] ||= []).push({ task, time: timeOfDay(due), at: due.getTime() })
  }
  for (const list of Object.values(byDay)) list.sort((a, b) => a.at - b.at)
  return byDay
}
