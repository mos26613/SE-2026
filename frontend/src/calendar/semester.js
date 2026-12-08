// The student's semester dates (User Story 4.3.4, AB#30): the calendar shows only the days from
// `start` to `end`, both included. Days are 'YYYY-MM-DD' calendar days, as in grid.js.
// The rules match backend/app/semester.py, so the form can explain a mistake before sending it.
import { addDays, startOfWeek } from './grid'

export const MAX_SEMESTER_DAYS = 366
const MIN_YEAR = 2000
const MAX_YEAR = 2100
const DAY_MS = 24 * 60 * 60 * 1000
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export const MISSING_DATES = 'Choose both the first and the last day of the semester.'
export const END_BEFORE_START = 'The semester must end on or after the day it starts.'
export const TOO_LONG = `A semester can be at most ${MAX_SEMESTER_DAYS} days long. Check the years.`
export const OUT_OF_RANGE = `Choose dates between ${MIN_YEAR} and ${MAX_YEAR}.`

function isDay(value) {
  if (typeof value !== 'string' || !DAY_PATTERN.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function daysBetween(start, end) {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS)
}

/** The message to show when the dates break a rule, or '' when they are fine. */
export function semesterError(start, end) {
  if (!isDay(start) || !isDay(end)) return MISSING_DATES
  const year = (day) => Number(day.slice(0, 4))
  if ([year(start), year(end)].some((y) => y < MIN_YEAR || y > MAX_YEAR)) return OUT_OF_RANGE
  if (end < start) return END_BEFORE_START
  if (daysBetween(start, end) > MAX_SEMESTER_DAYS) return TOO_LONG
  return ''
}

/** The API's answer as { start, end }, or null when no (valid) dates are saved. */
export function parseSemester(data) {
  if (!data || typeof data !== 'object') return null
  const { start_date: start, end_date: end } = data
  return semesterError(start, end) ? null : { start, end }
}

export function inSemester(key, semester) {
  return !semester || (key >= semester.start && key <= semester.end)
}

/** The nearest day inside the semester (the day itself when there is no semester). */
export function clampDay(key, semester) {
  if (!semester) return key
  if (key < semester.start) return semester.start
  if (key > semester.end) return semester.end
  return key
}

/** Does the month or the week that contains `key` have any day of the semester? */
export function periodInSemester(view, key, semester) {
  if (!semester) return true
  if (view === 'month') {
    const month = key.slice(0, 7)
    return month >= semester.start.slice(0, 7) && month <= semester.end.slice(0, 7)
  }
  const first = startOfWeek(key)
  return first <= semester.end && addDays(first, 6) >= semester.start
}
