// User Story 4.2.2 (AB#24, Tasks 64 and 66): the deadline ranges, in Israel time, and their URL form.
import { describe, expect, it } from 'vitest'
import {
  NO_FILTER, dayRange, describeFilter, filterTasks, isFiltering, israelDay, matchesFilter, readFilter, validDay, writeFilter,
} from '../tasks/filters'

// Wednesday 9 December 2026, 10:00 in Israel (UTC+2 in winter).
const NOW = new Date('2026-12-09T10:00:00+02:00')
const due = (iso, id = iso) => ({ moodle_id: id, title: id, due_date: iso })
const params = (text) => new URLSearchParams(text)

describe('israelDay', () => {
  it('is the calendar day in Israel, not in the browser or in UTC', () => {
    expect(israelDay(new Date('2026-12-08T22:30:00Z'))).toBe('2026-12-09') // 00:30 in Israel
    expect(israelDay(new Date('2026-12-09T21:59:00Z'))).toBe('2026-12-09') // 23:59 in Israel
    expect(israelDay(new Date('2026-07-01T21:30:00Z'))).toBe('2026-07-02') // summer time, UTC+3
  })
})

describe('dayRange', () => {
  it('today is today only', () => {
    expect(dayRange({ range: 'today' }, NOW)).toEqual({ from: '2026-12-09', to: '2026-12-09' })
  })

  it('this week is the next 7 days, like the widget and the assistant (Bug 602)', () => {
    expect(dayRange({ range: 'week' }, NOW)).toEqual({ from: '2026-12-09', to: '2026-12-16' })
    // The same on a Saturday night: no reset to Sunday.
    expect(dayRange({ range: 'week' }, new Date('2026-12-12T23:55:00+02:00'))).toEqual({ from: '2026-12-12', to: '2026-12-19' })
  })

  it('a week that crosses into the next month or year', () => {
    expect(dayRange({ range: 'week' }, new Date('2026-12-31T12:00:00+02:00'))).toEqual({ from: '2026-12-31', to: '2027-01-07' })
  })

  it('this month is the next 30 days, like the assistant (Bug 602)', () => {
    expect(dayRange({ range: 'month' }, NOW)).toEqual({ from: '2026-12-09', to: '2027-01-08' })
    expect(dayRange({ range: 'month' }, new Date('2027-02-10T12:00:00+02:00'))).toEqual({ from: '2027-02-10', to: '2027-03-12' })
  })

  it('custom: both ends, one end, or swapped when typed the wrong way round', () => {
    expect(dayRange({ range: 'custom', from: '2026-12-01', to: '2026-12-15' }, NOW)).toEqual({ from: '2026-12-01', to: '2026-12-15' })
    expect(dayRange({ range: 'custom', from: '2026-12-15', to: '' }, NOW)).toEqual({ from: '2026-12-15', to: '' })
    expect(dayRange({ range: 'custom', from: '', to: '2026-12-15' }, NOW)).toEqual({ from: '', to: '2026-12-15' })
    expect(dayRange({ range: 'custom', from: '2026-12-15', to: '2026-12-01' }, NOW)).toEqual({ from: '2026-12-01', to: '2026-12-15' })
  })

  it('no filter: All, a custom range with no days, or nothing at all', () => {
    expect(dayRange(NO_FILTER, NOW)).toBeNull()
    expect(dayRange({ range: 'custom', from: '', to: '' }, NOW)).toBeNull()
    expect(dayRange(undefined, NOW)).toBeNull()
  })
})

describe('matchesFilter / filterTasks', () => {
  const TASKS = [
    due('2026-12-05T23:59:00+02:00', 'saturday-before'),
    due('2026-12-06T00:00:00+02:00', 'sunday-start'),
    due('2026-12-09T08:00:00+02:00', 'today-passed'), // earlier today: overdue, but still due today
    due('2026-12-09T23:59:00+02:00', 'today-late'),
    due('2026-12-12T23:59:00+02:00', 'saturday-end'),
    due('2026-12-13T00:00:00+02:00', 'next-sunday'),
    due('2026-12-31T23:59:00+02:00', 'new-years-eve'),
    due('2027-01-01T00:00:00+02:00', 'january'),
    { moodle_id: 'no-deadline', title: 'no deadline', due_date: null },
  ]
  const ids = (filter) => filterTasks(TASKS, filter, NOW).map((t) => t.moodle_id)

  it('today: from 00:00 to 23:59 in Israel, including a deadline that already passed today', () => {
    expect(ids({ range: 'today' })).toEqual(['today-passed', 'today-late'])
  })

  it('this week: from now until the same time 7 days later; a deadline that already passed is out (Bug 602)', () => {
    expect(ids({ range: 'week' })).toEqual(['today-late', 'saturday-end', 'next-sunday'])
    const week = { range: 'week' }
    expect(matchesFilter(due('2026-12-16T09:59:00+02:00'), week, NOW)).toBe(true) // 6 days 23:59 hours ahead
    expect(matchesFilter(due('2026-12-16T10:00:00+02:00'), week, NOW)).toBe(false) // exactly 7 days ahead
    expect(matchesFilter(due('2026-12-09T09:59:00+02:00'), week, NOW)).toBe(false) // a minute ago
  })

  it('this month: from now until the same time 30 days later; a deadline that already passed is out (Bug 602)', () => {
    expect(ids({ range: 'month' })).toEqual(['today-late', 'saturday-end', 'next-sunday', 'new-years-eve', 'january'])
    expect(matchesFilter(due('2027-01-08T09:59:00+02:00'), { range: 'month' }, NOW)).toBe(true)
    expect(matchesFilter(due('2027-01-08T10:00:00+02:00'), { range: 'month' }, NOW)).toBe(false) // exactly 30 days ahead
  })

  it('custom: both days included, and open ends', () => {
    expect(ids({ range: 'custom', from: '2026-12-12', to: '2026-12-13' })).toEqual(['saturday-end', 'next-sunday'])
    expect(ids({ range: 'custom', from: '2026-12-31', to: '' })).toEqual(['new-years-eve', 'january'])
    expect(ids({ range: 'custom', from: '', to: '2026-12-05' })).toEqual(['saturday-before'])
  })

  it('with any filter, tasks without a deadline are left out; with none, every task stays in its order', () => {
    expect(ids({ range: 'month' })).not.toContain('no-deadline')
    expect(filterTasks(TASKS, NO_FILTER, NOW)).toBe(TASKS)
    expect(matchesFilter(TASKS.at(-1), NO_FILTER, NOW)).toBe(true)
  })

  it('a deadline given in UTC or another offset is placed on its Israel day', () => {
    const range = { range: 'custom', from: '2026-12-31', to: '2026-12-31' }
    expect(matchesFilter(due('2026-12-31T21:59:00Z'), range, NOW)).toBe(true) // 23:59 on 31 December in Israel
    expect(matchesFilter(due('2026-12-31T22:00:00Z'), range, NOW)).toBe(false) // 00:00 on 1 January in Israel
  })
})

describe('the URL form', () => {
  it('reads each range', () => {
    expect(readFilter(params(''))).toEqual(NO_FILTER)
    expect(readFilter(params('due=today'))).toEqual({ range: 'today', from: '', to: '' })
    expect(readFilter(params('due=week'))).toEqual({ range: 'week', from: '', to: '' })
    expect(readFilter(params('due=month&from=2026-01-01'))).toEqual({ range: 'month', from: '', to: '' })
    expect(readFilter(params('due=custom&from=2026-12-01&to=2026-12-15'))).toEqual({ range: 'custom', from: '2026-12-01', to: '2026-12-15' })
  })

  it('ignores what it does not know, or days that do not exist', () => {
    expect(readFilter(params('due=yesterday'))).toEqual(NO_FILTER)
    expect(readFilter(params('due=all'))).toEqual(NO_FILTER)
    expect(readFilter(params('due=custom&from=2026-02-30&to=soon'))).toEqual({ range: 'custom', from: '', to: '' })
    expect(validDay('2028-02-29')).toBe('2028-02-29')
    expect(validDay('2027-02-29')).toBe('')
    expect(validDay('2026-1-5')).toBe('')
  })

  it('writes the filter and keeps the other parameters', () => {
    expect(writeFilter(params('tab=x'), { range: 'week' }).toString()).toBe('tab=x&due=week')
    expect(writeFilter(params('due=week&from=2026-01-01'), { range: 'custom', from: '2026-12-01', to: '' }).toString())
      .toBe('due=custom&from=2026-12-01')
    expect(writeFilter(params('tab=x&due=custom&from=2026-12-01&to=2026-12-02'), NO_FILTER).toString()).toBe('tab=x')
  })

  it('round trip: what is written is read back the same', () => {
    for (const filter of [
      { range: 'today', from: '', to: '' },
      { range: 'month', from: '', to: '' },
      { range: 'custom', from: '2026-12-01', to: '2026-12-15' },
      { range: 'custom', from: '', to: '2027-01-31' },
    ]) {
      expect(readFilter(writeFilter(params(''), filter))).toEqual(filter)
    }
  })
})

describe('describeFilter / isFiltering', () => {
  it('says what is shown', () => {
    expect(describeFilter({ range: 'today' }, NOW)).toBe('due today')
    expect(describeFilter({ range: 'week' }, NOW)).toBe('due in the next 7 days')
    expect(describeFilter({ range: 'month' }, NOW)).toBe('due in the next 30 days')
    expect(describeFilter({ range: 'custom', from: '2026-12-01', to: '2026-12-15' }, NOW)).toBe('due 1/12/2026 – 15/12/2026')
    expect(describeFilter({ range: 'custom', from: '2026-12-03', to: '2026-12-03' }, NOW)).toBe('due on 3/12/2026')
    expect(describeFilter({ range: 'custom', from: '2026-12-03', to: '' }, NOW)).toBe('due from 3/12/2026')
    expect(describeFilter({ range: 'custom', from: '', to: '2026-12-03' }, NOW)).toBe('due until 3/12/2026')
    expect(describeFilter(NO_FILTER, NOW)).toBe('')
  })

  it('a custom range without days is not a filter yet', () => {
    expect(isFiltering({ range: 'custom', from: '', to: '' }, NOW)).toBe(false)
    expect(isFiltering({ range: 'today' }, NOW)).toBe(true)
  })
})

// US 4.1.7 (AB#672): the counts of the phone and tablet layout are filters too.
describe('overdue and the next 24 hours', () => {
  const tasks = [
    due('2026-12-09T09:59:00+02:00', 'late'),
    { ...due('2026-12-01T10:00:00+02:00', 'late but done'), status: 'done' },
    due('2026-12-09T10:00:00+02:00', 'now'),
    due('2026-12-10T09:59:00+02:00', 'in 24 hours'),
    due('2026-12-10T10:00:00+02:00', 'later'),
    due(null, 'no deadline'),
  ]
  const ids = (range) => filterTasks(tasks, { range }, NOW).map((task) => task.title)

  it('match the widgets of the desktop', () => {
    expect(ids('overdue')).toEqual(['late'])
    expect(ids('day')).toEqual(['now', 'in 24 hours'])
  })

  it('stay in the address, and have a description', () => {
    expect(readFilter(params('due=overdue'))).toEqual({ range: 'overdue', from: '', to: '' })
    expect(writeFilter(params(''), { range: 'day', from: '', to: '' }).toString()).toBe('due=day')
    expect(describeFilter({ range: 'overdue' }, NOW)).toBe('that are overdue')
    expect(describeFilter({ range: 'day' }, NOW)).toBe('due in the next 24 hours')
  })
})
