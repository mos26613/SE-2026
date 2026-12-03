// User Story 4.2.3 (AB#25): live countdown timer per task.
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CountdownTimer from '../components/CountdownTimer'
import { activeIntervals, formatTimeLeft, subscribeClock, tickFor, timeLeft } from '../tasks/countdown'

const NOW = new Date('2026-12-03T10:00:00+02:00').getTime()
const MIN = 60 * 1000
const HOUR = 60 * MIN

describe('timeLeft and formatTimeLeft', () => {
  it.each([
    [3 * 24 * HOUR + 4 * HOUR + 59 * MIN, '3d 4h left'],
    [5 * HOUR + 12 * MIN, '5h 12m left'],
    [45 * MIN + 9000, '45m 09s left'], // under an hour: seconds are shown
    [59 * 1000, '0m 59s left'],
    [0, 'Due now'],
    [-90 * 1000, 'Overdue by 1m 30s'],
    [-(2 * HOUR + 5 * MIN), 'Overdue by 2h 5m'],
    [-(3 * 24 * HOUR), 'Overdue by 3d 0h'],
  ])('%s ms -> %s', (ms, text) => {
    expect(formatTimeLeft(timeLeft(new Date(NOW + ms).toISOString(), NOW))).toBe(text)
  })

  it('has no countdown without a valid deadline', () => {
    expect(timeLeft(null, NOW)).toBeNull()
    expect(timeLeft('not a date', NOW)).toBeNull()
    expect(formatTimeLeft(null)).toBe('')
  })

  it('is the same for a deadline written in any time zone (it counts exact moments)', () => {
    const israel = timeLeft('2026-12-05T23:59:00+02:00', NOW)
    const utc = timeLeft('2026-12-05T21:59:00Z', NOW)
    const newYork = timeLeft('2026-12-05T16:59:00-05:00', NOW)
    expect(utc).toEqual(israel)
    expect(newYork).toEqual(israel)
  })

  it('is not shifted by a daylight saving change before the deadline', () => {
    // Israel moves clocks back on 25 Oct 2026 at 02:00 (UTC+3 -> UTC+2). From 24 Oct 12:00 (UTC+3)
    // to 26 Oct 12:00 (UTC+2) is 49 real hours, not 48.
    const before = new Date('2026-10-24T12:00:00+03:00').getTime()
    expect(timeLeft('2026-10-26T12:00:00+02:00', before)).toMatchObject({ days: 2, hours: 1, minutes: 0 })
  })

  it('ticks every second only in the last hour', () => {
    expect(tickFor(timeLeft(new Date(NOW + 30 * MIN).toISOString(), NOW))).toBe(1000)
    expect(tickFor(timeLeft(new Date(NOW + 5 * HOUR).toISOString(), NOW))).toBe(30_000)
  })
})

describe('the shared clock', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('runs one interval for any number of timers, and none when they are gone', () => {
    const unsubscribers = Array.from({ length: 50 }, () => subscribeClock(() => {}, 30_000))
    expect(activeIntervals()).toBe(1)
    unsubscribers.forEach((off) => off())
    expect(activeIntervals()).toBe(0)
  })

  it('updates the timer live', () => {
    render(<CountdownTimer dueDate={new Date(NOW + 2 * MIN).toISOString()} />)
    expect(screen.getByText('2m 00s left')).toBeInTheDocument()

    act(() => vi.advanceTimersByTime(1000))
    expect(screen.getByText('1m 59s left')).toBeInTheDocument()

    act(() => vi.advanceTimersByTime(2 * MIN))
    expect(screen.getByText('Overdue by 0m 01s')).toHaveClass('countdown-overdue')
  })

  it('renders nothing without a deadline', () => {
    const { container } = render(<CountdownTimer dueDate={null} />)
    expect(container).toBeEmptyDOMElement()
  })
})
