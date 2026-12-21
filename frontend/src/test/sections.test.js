// User Story 4.2.1 (AB#23): tasks sorted chronologically by deadline and grouped into date sections.
import { describe, expect, it } from 'vitest'
import { groupIntoSections, sectionKey, sortByDeadline } from '../tasks/sections'

// Thursday 3 Dec 2026, 10:00 in Israel (UTC+2).
const NOW = new Date('2026-12-03T10:00:00+02:00')

const task = (id, due_date) => ({ moodle_id: id, title: `Task ${id}`, due_date })

describe('sortByDeadline', () => {
  it('puts the soonest deadline first and tasks without a deadline last', () => {
    const tasks = [task('c', null), task('b', '2026-12-10T09:00:00+02:00'), task('a', '2026-12-04T09:00:00+02:00'), task('d', 'not a date')]
    expect(sortByDeadline(tasks).map((t) => t.moodle_id)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('compares real moments, whatever time zone the date was written in', () => {
    // 01:00 in Israel (UTC+2) is 23:00 UTC the day before: later than 22:30 UTC, though its date looks later still.
    const tasks = [task('israel', '2026-12-05T01:00:00+02:00'), task('utc', '2026-12-04T22:30:00Z')]
    expect(sortByDeadline(tasks).map((t) => t.moodle_id)).toEqual(['utc', 'israel'])
  })

  it('does not change the list it was given', () => {
    const tasks = [task('b', '2026-12-10T09:00:00Z'), task('a', '2026-12-04T09:00:00Z')]
    sortByDeadline(tasks)
    expect(tasks.map((t) => t.moodle_id)).toEqual(['b', 'a'])
  })
})

describe('sectionKey', () => {
  it.each([
    ['2026-12-03T09:59:00+02:00', 'past'], // a minute ago
    ['2026-12-03T10:01:00+02:00', 'today'],
    ['2026-12-03T23:59:00+02:00', 'today'], // the last minute of today in Israel
    ['2026-12-04T00:00:00+02:00', 'tomorrow'], // midnight starts tomorrow
    ['2026-12-04T23:59:00+02:00', 'tomorrow'],
    ['2026-12-05T00:00:00+02:00', 'week'],
    ['2026-12-09T23:59:00+02:00', 'week'], // 6 calendar days ahead
    ['2026-12-10T00:00:00+02:00', 'later'], // 7 calendar days ahead
    [null, 'none'],
  ])('%s -> %s', (due, expected) => {
    expect(sectionKey(task('x', due), NOW)).toBe(expected)
  })

  it('follows Israel calendar days, not the browser time zone or UTC days', () => {
    // 22:30 UTC on the 3rd is already 00:30 on the 4th in Israel: tomorrow, not today.
    expect(sectionKey(task('x', '2026-12-03T22:30:00Z'), NOW)).toBe('tomorrow')
  })
})

describe('groupIntoSections', () => {
  it('returns the non-empty sections in order, each sorted by deadline', () => {
    const tasks = [
      task('later', '2026-12-20T09:00:00+02:00'),
      task('none', null),
      task('today-late', '2026-12-03T20:00:00+02:00'),
      task('past', '2026-12-01T09:00:00+02:00'),
      task('today-early', '2026-12-03T12:00:00+02:00'),
      task('week', '2026-12-06T09:00:00+02:00'),
    ]
    const sections = groupIntoSections(tasks, NOW)
    expect(sections.map((s) => s.label)).toEqual(['Overdue', 'Today', 'This week', 'Later', 'No deadline'])
    expect(sections[1].tasks.map((t) => t.moodle_id)).toEqual(['today-early', 'today-late'])
  })

  it('puts the tasks marked done in "Done", at the end, whatever their deadline (Bug 597)', () => {
    const done = (id, due) => ({ ...task(id, due), status: 'done' })
    const sections = groupIntoSections([done('done-past', '2026-12-01T09:00:00+02:00'), task('today', '2026-12-03T20:00:00+02:00'), done('done-none', null)], NOW)
    expect(sections.map((s) => s.label)).toEqual(['Today', 'Done'])
    expect(sections[1].tasks.map((t) => t.moodle_id)).toEqual(['done-past', 'done-none'])
  })

  it('puts removed tasks in "Removed", after "Done" (Bug 597)', () => {
    const sections = groupIntoSections([{ ...task('gone', '2026-12-03T20:00:00+02:00'), status: 'dismissed' }, { ...task('done', null), status: 'done' }], NOW)
    expect(sections.map((s) => s.label)).toEqual(['Done', 'Removed'])
  })

  it('returns no sections for no tasks', () => {
    expect(groupIntoSections([], NOW)).toEqual([])
  })
})
