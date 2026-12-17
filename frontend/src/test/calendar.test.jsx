// User Story 4.3.3 (AB#29): semester calendar view of all deadlines.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import CalendarPage from '../pages/CalendarPage'
import { addMonths, dayKey, eventsByDay, monthWeeks, startOfWeek, weekDays } from '../calendar/grid'

const TASKS = [
  { moodle_id: '1', title: 'Midterm exam', course_name: 'Calculus', due_date: '2026-12-01T09:00:00+02:00', status: 'open', moodle_url: 'https://moodle.example/mod/quiz/view.php?id=1', ai_summary: 'Chapters 1-5' },
  { moodle_id: '2', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-05T23:59:00+02:00', status: 'open' },
  { moodle_id: '3', title: 'Lab report', course_name: 'Physics', due_date: '2026-12-05T12:00:00+02:00', status: 'done' },
  { moodle_id: '4', title: 'Essay', course_name: 'English', due_date: '2026-12-05T08:00:00+02:00', status: 'open' },
  { moodle_id: '5', title: 'No date', course_name: 'English', due_date: null, status: 'open' },
]

function mockTasks(body, status = 200) {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body }))
}

function renderCalendar(initialDay = '2026-12-03') {
  return render(
    <MemoryRouter>
      <CalendarPage token="student-token" initialDay={initialDay} />
    </MemoryRouter>,
  )
}

afterEach(() => vi.unstubAllGlobals())

describe('calendar dates', () => {
  it('weeks start on Sunday and the month grid covers the whole month', () => {
    expect(startOfWeek('2026-12-03')).toBe('2026-11-29')
    expect(weekDays('2026-12-03')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'])
    const weeks = monthWeeks('2026-12-15')
    expect(weeks[0][0]).toBe('2026-11-29')
    expect(weeks.at(-1)).toContain('2026-12-31')
    expect(weeks.every((w) => w.length === 7)).toBe(true)
  })

  it('moves by months across the year end, and days are Israel days', () => {
    expect(addMonths('2026-12-20', 1)).toBe('2027-01-01')
    expect(addMonths('2026-01-31', -1)).toBe('2025-12-01')
    expect(dayKey(new Date('2026-12-04T22:30:00Z'))).toBe('2026-12-05') // 00:30 in Israel
  })

  it('maps tasks to events by Israel day, sorted by time, skipping tasks without a date', () => {
    const byDay = eventsByDay(TASKS)
    expect(Object.keys(byDay).sort()).toEqual(['2026-12-01', '2026-12-05'])
    expect(byDay['2026-12-05'].map((e) => [e.time, e.task.title])).toEqual([
      ['08:00', 'Essay'],
      ['12:00', 'Lab report'],
      ['23:59', 'Homework 3'],
    ])
  })
})

describe('CalendarPage', () => {
  it('shows every deadline on its day in the month view and marks busy days', async () => {
    mockTasks(TASKS)
    renderCalendar()
    const grid = await screen.findByRole('table', { name: 'December 2026' })
    const dec5 = grid.querySelector('[data-day="2026-12-05"]')
    expect(within(dec5).getAllByRole('button').map((b) => b.textContent)).toEqual(['08:00 Essay', '12:00 Lab report', '23:59 Homework 3'])
    expect(dec5).toHaveClass('busy')
    expect(within(grid.querySelector('[data-day="2026-12-01"]')).getByText('Midterm exam')).toBeInTheDocument()
    expect(screen.queryByText('No date')).not.toBeInTheDocument()
  })

  it('opens the task details when a deadline is clicked, and closes them', async () => {
    mockTasks(TASKS)
    renderCalendar()
    await userEvent.click(await screen.findByRole('button', { name: /Midterm exam/ }))
    const dialog = screen.getByRole('dialog', { name: 'Midterm exam' })
    expect(within(dialog).getByText('Calculus')).toBeInTheDocument()
    expect(within(dialog).getByText('Chapters 1-5')).toBeInTheDocument()
    expect(within(dialog).getByRole('link', { name: 'Open in Moodle' })).toHaveAttribute('href', TASKS[0].moodle_url)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /Essay/ }))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('keeps a long title to one line in its day, with the full title on hover and in the details (Bug 608)', async () => {
    const long = 'הגשת תרגיל מעבדה 10 לא למתן ציון למשוב בלבד'
    mockTasks([{ moodle_id: '9', title: long, course_name: 'מערכות הפעלה', due_date: '2026-12-09T23:54:00+02:00', status: 'open' }])
    renderCalendar()
    const event = await screen.findByRole('button', { name: new RegExp(long) })
    const title = event.querySelector('.event-title')
    expect(title).toHaveTextContent(long)
    expect(title).toHaveAttribute('dir', 'auto') // cut at its own end: the start of a Hebrew title stays visible
    expect(event).toHaveAttribute('title', `23:54 ${long}`)
    await userEvent.click(event)
    expect(screen.getByRole('dialog', { name: long })).toBeInTheDocument()
  })

  it('switches between month and week views and pages through them', async () => {
    mockTasks(TASKS)
    renderCalendar()
    await screen.findByRole('table', { name: 'December 2026' })

    await userEvent.click(screen.getByRole('button', { name: 'Week' }))
    expect(screen.getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true')
    const week = screen.getByRole('table', { name: '29 Nov – 5 Dec 2026' })
    expect(within(week).getAllByRole('row')).toHaveLength(2) // header + one week
    await userEvent.click(screen.getByRole('button', { name: 'Next week' }))
    expect(screen.getByRole('table', { name: '6 Dec – 12 Dec 2026' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Month' }))
    await userEvent.click(screen.getByRole('button', { name: 'Next month' }))
    expect(screen.getByRole('table', { name: 'January 2027' })).toBeInTheDocument()
  })

  it('shows an error with Retry when the tasks cannot be loaded', async () => {
    mockTasks({}, 502)
    renderCalendar()
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your tasks')
  })

  it('loads the tasks with the student token', async () => {
    mockTasks([])
    renderCalendar()
    await screen.findByRole('table')
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks', { headers: { Authorization: 'Bearer student-token' } })
  })
})
