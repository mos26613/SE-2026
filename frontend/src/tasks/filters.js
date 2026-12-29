// Filter the dashboard by deadline range (User Story 4.2.2, AB#24, Task 64).
//
// The filter lives in the page's URL, so it survives a reload and can be shared or bookmarked:
//   /?due=today            due today
//   /?due=week             due in the next 7 days: from now until the same time a week later, like
//                          the "This week" widget and the assistant (Bug 602). Passed deadlines are out.
//   /?due=month            due in the next 30 days, from now, like the assistant's "This month" (Bug 602)
//   /?due=overdue         passed deadlines of tasks that are not done, like the "Overdue" widget
//   /?due=day             due in the next 24 hours, like the "Next 24 hours" widget. Both are offered in the
//                          phone and tablet layout (US 4.1.7), where the widgets and the filters are one row.
//   /?due=custom&from=2026-12-01&to=2026-12-15   from / to are days, both included; either may be left out
// No `due` (or an unknown value) means no filter.
//
// Days are calendar days in Israel time, like the date sections (sections.js), wherever the browser
// is. A deadline is compared by its Israel day ("2026-12-06"), so 23:59 on the last day is still in.
// With any filter, tasks without a deadline are left out: they have no day to be in.
//
// The filter combines with the search box: the search results are filtered by the same range.
import { TIME_ZONE, deadlineOf } from './sections'
import { t } from '../i18n'

export const RANGES = [
  { key: 'all', label: 'All' },
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'custom', label: 'Custom' },
]

// The two that the desktop's widgets count: buttons in the phone and tablet layout only (US 4.1.7).
export const WIDGET_RANGES = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'day', label: '24 hours' },
]
const [ALL, ...DATES] = RANGES

/** The buttons of the filter. The desktop shows a widget range only while it is on, from a link such as /?due=overdue. */
export const rangeButtons = (current, everyRange) =>
  [ALL, ...WIDGET_RANGES.filter((r) => everyRange || r.key === current), ...DATES]

const KEYS = new Set([...RANGES, ...WIDGET_RANGES].map((r) => r.key))
const DAY = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 24 * 60 * 60 * 1000
const WEEK_MS = 7 * DAY_MS
const MONTH_MS = 30 * DAY_MS
// "This week" and "This month" are time windows from now, not whole days (summary.py, quick_questions.py).
const WINDOWS = { day: DAY_MS, week: WEEK_MS, month: MONTH_MS }

export const NO_FILTER = Object.freeze({ range: 'all', from: '', to: '' })

const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** The Israel calendar day of `date`, as "YYYY-MM-DD". */
export function israelDay(date) {
  return dayFormat.format(date)
}

/** "YYYY-MM-DD" if `text` is a real calendar day (not 2026-02-30), else ''. */
export function validDay(text) {
  if (typeof text !== 'string' || !DAY.test(text)) return ''
  const [y, m, d] = text.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? text : ''
}

/** The filter as the URL says it: { range, from, to }. Anything unknown or malformed is ignored. */
export function readFilter(params) {
  const range = params.get('due')
  if (!KEYS.has(range) || range === 'all') return NO_FILTER
  if (range !== 'custom') return { range, from: '', to: '' }
  return { range, from: validDay(params.get('from')), to: validDay(params.get('to')) }
}

/**
 * `params` (URLSearchParams) with the filter written into it. Other parameters are kept.
 * Returns a new URLSearchParams.
 */
export function writeFilter(params, filter) {
  const next = new URLSearchParams(params)
  for (const key of ['due', 'from', 'to']) next.delete(key)
  if (!filter || !KEYS.has(filter.range) || filter.range === 'all') return next
  next.set('due', filter.range)
  if (filter.range === 'custom') {
    if (validDay(filter.from)) next.set('from', filter.from)
    if (validDay(filter.to)) next.set('to', filter.to)
  }
  return next
}

/**
 * The first and last Israel day of the filter at the moment `now`: { from, to }, '' for an open
 * end. null means no filter. A custom range typed the wrong way round is swapped.
 */
export function dayRange(filter, now = new Date()) {
  const today = israelDay(now)
  switch (filter?.range) {
    case 'today':
      return { from: today, to: today }
    case 'overdue':
      return { from: '', to: today } // matchesFilter() checks the exact time
    case 'day':
    case 'week':
    case 'month':
      // The days the window touches; matchesFilter() checks the exact times (see WINDOWS).
      return { from: today, to: israelDay(new Date(now.getTime() + WINDOWS[filter.range])) }
    case 'custom': {
      const from = validDay(filter.from)
      const to = validDay(filter.to)
      if (!from && !to) return null
      return from && to && from > to ? { from: to, to: from } : { from, to }
    }
    default:
      return null
  }
}

/** Whether the task's deadline is inside the filter at the moment `now`. */
export function matchesFilter(task, filter, now = new Date()) {
  const range = dayRange(filter, now)
  if (!range) return true
  const deadline = deadlineOf(task)
  if (!deadline) return false
  if (filter.range === 'overdue') return deadline < now && task.status !== 'done'
  // A time window: now <= deadline < now + 1, 7 or 30 days.
  if (WINDOWS[filter.range]) return deadline >= now && deadline.getTime() < now.getTime() + WINDOWS[filter.range]
  const day = israelDay(deadline)
  return (!range.from || day >= range.from) && (!range.to || day <= range.to)
}

/** The tasks inside the filter, in the order given. */
export function filterTasks(tasks, filter, now = new Date()) {
  if (!dayRange(filter, now)) return tasks
  return tasks.filter((task) => matchesFilter(task, filter, now))
}

/** Whether any filter is on (a custom range needs at least one valid day). */
export function isFiltering(filter, now = new Date()) {
  return dayRange(filter, now) !== null
}

function shortDay(day) {
  const [y, m, d] = day.split('-')
  return `${Number(d)}/${Number(m)}/${y}`
}

/** A short description for the summary line: "due this week", "due 1/12/2026 – 15/12/2026". */
export function describeFilter(filter, now = new Date()) {
  const range = dayRange(filter, now)
  if (!range) return ''
  if (filter.range === 'today') return t('due today')
  if (filter.range === 'overdue') return t('that are overdue')
  if (filter.range === 'day') return t('due in the next 24 hours')
  if (filter.range === 'week') return t('due in the next 7 days')
  if (filter.range === 'month') return t('due in the next 30 days')
  if (range.from && range.to) {
    return range.from === range.to
      ? t('due on {day}', { day: shortDay(range.from) })
      : t('due {from} – {to}', { from: shortDay(range.from), to: shortDay(range.to) })
  }
  return range.from ? t('due from {day}', { day: shortDay(range.from) }) : t('due until {day}', { day: shortDay(range.to) })
}
