// User Story 4.2.4 (AB#26): urgent and overdue tasks are highlighted.
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TaskCard from '../components/TaskCard'
import { urgencyOf } from '../tasks/urgency'

const NOW = new Date('2026-12-03T10:00:00+02:00')
const HOUR = 60 * 60 * 1000
const dueIn = (hours, extra = {}) => ({
  moodle_id: 'x',
  title: 'Homework',
  course_name: 'Algorithms',
  status: 'open',
  due_date: new Date(NOW.getTime() + hours * HOUR).toISOString(),
  ...extra,
})

describe('urgencyOf: thresholds', () => {
  it.each([
    [-48, 'overdue'],
    [-0.01, 'overdue'], // a few seconds late is already overdue
    [0, 'critical'], // due right now
    [23.9, 'critical'],
    [24, 'soon'], // exactly 24 hours left: no longer under 24
    [71.9, 'soon'],
    [72, 'normal'], // exactly 3 days left
    [200, 'normal'],
  ])('%s hours left -> %s', (hours, expected) => {
    expect(urgencyOf(dueIn(hours), NOW)).toBe(expected)
  })

  it('never highlights a task without a deadline or a task already done', () => {
    expect(urgencyOf({ ...dueIn(0), due_date: null }, NOW)).toBe('normal')
    expect(urgencyOf(dueIn(-5, { status: 'done' }), NOW)).toBe('normal')
    expect(urgencyOf(dueIn(2, { status: 'done' }), NOW)).toBe('normal')
  })
})

describe('TaskCard highlighting', () => {
  // The card's live countdown reads the real clock, not the `now` prop: pin the clock to NOW, or
  // the deadlines below (relative to NOW) turn "overdue" once the real date passes them.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('marks an overdue task clearly', () => {
    render(<TaskCard task={dueIn(-3)} now={NOW} />)
    expect(screen.getByText('Overdue')).toHaveClass('badge-overdue')
    expect(screen.getByRole('article')).toHaveClass('urgency-overdue')
  })

  it('shows the under-24-hours and under-3-days badges', () => {
    const { unmount } = render(<TaskCard task={dueIn(5)} now={NOW} />)
    expect(screen.getByText('Due in under 24h')).toHaveClass('badge-critical')
    unmount()
    render(<TaskCard task={dueIn(48)} now={NOW} />)
    expect(screen.getByText('Due in under 3 days')).toHaveClass('badge-soon')
  })

  it('shows no badge for a task with time to spare', () => {
    render(<TaskCard task={dueIn(100)} now={NOW} />)
    expect(screen.getByRole('article')).toHaveClass('urgency-normal')
    expect(screen.queryByText(/Overdue|Due in under/)).not.toBeInTheDocument()
  })
})
