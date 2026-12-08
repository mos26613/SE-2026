// User Story 4.3.4 (AB#30, tasks AB#88, AB#89, AB#90): configure the semester dates.
// Acceptance criterion: the calendar range is limited to the saved semester dates.
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import CalendarPage from '../pages/CalendarPage'
import {
  END_BEFORE_START,
  MISSING_DATES,
  OUT_OF_RANGE,
  TOO_LONG,
  clampDay,
  parseSemester,
  periodInSemester,
  semesterError,
} from '../calendar/semester'

const TASKS = [
  { moodle_id: '1', title: 'Before the semester', course_name: 'Calculus', due_date: '2026-10-20T09:00:00+03:00', status: 'open' },
  { moodle_id: '2', title: 'Homework 1', course_name: 'Algorithms', due_date: '2026-11-03T23:59:00+02:00', status: 'open' },
  { moodle_id: '3', title: 'Final project', course_name: 'Physics', due_date: '2027-01-28T12:00:00+02:00', status: 'open' },
  { moodle_id: '4', title: 'After the semester', course_name: 'Physics', due_date: '2027-02-10T12:00:00+02:00', status: 'open' },
]
const WINTER = { start_date: '2026-10-25', end_date: '2027-01-29' }

const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body })

/** A fake API: GET/PUT/DELETE /api/semester keep the dates in `saved`; /api/tasks returns TASKS. */
function mockApi({ saved = null, semesterStatus = 200, putStatus = 200, putBody } = {}) {
  const api = { saved }
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => {
    if (url.endsWith('/api/tasks')) return reply(TASKS)
    const method = init.method || 'GET'
    if (method === 'GET') return semesterStatus === 200 ? reply(api.saved) : reply({ detail: 'down' }, semesterStatus)
    if (method === 'PUT') {
      if (putStatus !== 200) return reply(putBody, putStatus)
      api.saved = JSON.parse(init.body)
      return reply(api.saved)
    }
    api.saved = null
    return Promise.resolve({ ok: true, status: 204, json: async () => null })
  }))
  return api
}

function renderCalendar(initialDay = '2026-12-03') {
  return render(
    <MemoryRouter>
      <CalendarPage token="student-token" initialDay={initialDay} />
    </MemoryRouter>,
  )
}

const grid = () => screen.getByRole('table')
const day = (key) => grid().querySelector(`[data-day="${key}"]`)

afterEach(() => vi.unstubAllGlobals())

describe('semester date rules (task 90)', () => {
  it('accepts a normal semester and a one-day semester', () => {
    expect(semesterError('2026-10-25', '2027-01-29')).toBe('')
    expect(semesterError('2026-12-08', '2026-12-08')).toBe('')
  })

  it('refuses an end before the start', () => {
    expect(semesterError('2027-01-29', '2026-10-25')).toBe(END_BEFORE_START)
  })

  it('refuses missing or impossible dates', () => {
    expect(semesterError('', '2027-01-29')).toBe(MISSING_DATES)
    expect(semesterError('2026-02-30', '2027-01-29')).toBe(MISSING_DATES)
    expect(semesterError('25/10/2026', '2027-01-29')).toBe(MISSING_DATES)
  })

  it('allows a year but not longer, and catches a mistyped year', () => {
    expect(semesterError('2026-01-01', '2027-01-02')).toBe('') // 366 days
    expect(semesterError('2026-10-25', '2027-10-27')).toBe(TOO_LONG)
    expect(semesterError('0026-10-25', '2027-01-29')).toBe(OUT_OF_RANGE)
  })

  it('reads the API answer, ignoring nothing saved or broken data', () => {
    expect(parseSemester(WINTER)).toEqual({ start: '2026-10-25', end: '2027-01-29' })
    expect(parseSemester(null)).toBeNull()
    expect(parseSemester({ start_date: '2027-01-29', end_date: '2026-10-25' })).toBeNull()
  })

  it('keeps a day inside the semester and knows which months and weeks touch it', () => {
    const semester = { start: '2026-10-25', end: '2027-01-29' }
    expect(clampDay('2026-09-01', semester)).toBe('2026-10-25')
    expect(clampDay('2027-03-01', semester)).toBe('2027-01-29')
    expect(clampDay('2026-12-03', semester)).toBe('2026-12-03')
    expect(periodInSemester('month', '2026-10-01', semester)).toBe(true)
    expect(periodInSemester('month', '2026-09-01', semester)).toBe(false)
    expect(periodInSemester('week', '2027-01-31', semester)).toBe(false) // Sun 31 Jan, after the end
    expect(periodInSemester('week', '2026-10-20', semester)).toBe(false) // 18-24 Oct, before the start
    expect(periodInSemester('week', '2026-10-31', semester)).toBe(true) // 25-31 Oct
    expect(periodInSemester('month', '2026-09-01', null)).toBe(true)
  })
})

describe('the semester settings form (task 88)', () => {
  it('saves the dates, after which the calendar shows only the semester', async () => {
    const api = mockApi()
    renderCalendar('2026-10-15')
    await screen.findByRole('table', { name: 'October 2026' })
    expect(screen.getByText('Before the semester')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Set semester dates' }))
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-10-25' } })
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2027-01-29' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('25 Oct 2026 – 29 Jan 2027')).toBeInTheDocument()
    expect(api.saved).toEqual(WINTER)
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/semester', expect.objectContaining({
      method: 'PUT',
      headers: { Authorization: 'Bearer student-token', 'Content-Type': 'application/json' },
    }))
    expect(screen.queryByText('Before the semester')).not.toBeInTheDocument()
    expect(day('2026-10-20')).toHaveClass('outside-semester')
  })

  it('explains a wrong range and sends nothing', async () => {
    mockApi()
    renderCalendar()
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('button', { name: 'Set semester dates' }))
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2027-01-29' } })
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2026-10-25' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('alert')).toHaveTextContent(END_BEFORE_START)
    expect(fetch).not.toHaveBeenCalledWith('http://api.test/api/semester', expect.objectContaining({ method: 'PUT' }))
  })

  it("shows the server's reason when it refuses the dates", async () => {
    mockApi({ putStatus: 422, putBody: { detail: [{ msg: `Value error, ${TOO_LONG}` }] } })
    renderCalendar()
    await screen.findByRole('table')
    await userEvent.click(screen.getByRole('button', { name: 'Set semester dates' }))
    fireEvent.change(screen.getByLabelText('First day'), { target: { value: '2026-10-25' } })
    fireEvent.change(screen.getByLabelText('Last day'), { target: { value: '2027-01-29' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(TOO_LONG)
    expect(screen.getByLabelText('First day')).toBeInTheDocument() // still editing
  })

  it('can clear the dates to see every month again', async () => {
    const api = mockApi({ saved: WINTER })
    renderCalendar('2027-01-15')
    await screen.findByText('25 Oct 2026 – 29 Jan 2027')
    expect(screen.getByRole('button', { name: 'Next month' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Show all months' }))
    expect(await screen.findByRole('button', { name: 'Set semester dates' })).toBeInTheDocument()
    expect(api.saved).toBeNull()
    expect(screen.getByRole('button', { name: 'Next month' })).toBeEnabled()
  })
})

describe('the calendar range is limited to the saved semester (task 89, the acceptance criterion)', () => {
  it('opens on the nearest semester day when the asked day is outside it', async () => {
    mockApi({ saved: WINTER })
    renderCalendar('2026-08-01')
    expect(await screen.findByRole('table', { name: 'October 2026' })).toBeInTheDocument()
  })

  it('stops paging at the first and the last month of the semester', async () => {
    mockApi({ saved: WINTER })
    renderCalendar('2026-10-28')
    await screen.findByRole('table', { name: 'October 2026' })
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeDisabled()

    for (const month of ['November 2026', 'December 2026', 'January 2027']) {
      await userEvent.click(screen.getByRole('button', { name: 'Next month' }))
      expect(screen.getByRole('table', { name: month })).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: 'Next month' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeEnabled()
  })

  it('stops paging at the last week of the semester in the week view', async () => {
    mockApi({ saved: WINTER })
    renderCalendar('2027-01-20')
    await screen.findByRole('table', { name: 'January 2027' })
    await userEvent.click(screen.getByRole('button', { name: 'Week' }))
    await userEvent.click(screen.getByRole('button', { name: 'Next week' }))
    expect(screen.getByRole('table', { name: '24 Jan – 30 Jan 2027' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next week' })).toBeDisabled()
  })

  it('fades the days outside the semester and hides their deadlines, saying how many', async () => {
    mockApi({ saved: WINTER })
    renderCalendar('2027-01-15')
    await screen.findByRole('table', { name: 'January 2027' })
    expect(day('2027-01-29')).not.toHaveClass('outside-semester')
    expect(day('2027-01-30')).toHaveClass('outside-semester')
    expect(within(day('2027-01-28')).getByText('Final project')).toBeInTheDocument()
    expect(screen.getByText('2 deadlines are outside the semester and not shown.')).toBeInTheDocument()
  })

  it('without saved dates, every month is shown as before', async () => {
    mockApi()
    renderCalendar('2026-10-15')
    await screen.findByRole('table', { name: 'October 2026' })
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeEnabled()
    expect(grid().querySelector('.outside-semester')).toBeNull()
  })

  it('if the dates cannot be loaded, the calendar still works and says so', async () => {
    mockApi({ semesterStatus: 502 })
    renderCalendar()
    expect(await screen.findByRole('table', { name: 'December 2026' })).toBeInTheDocument()
    expect(screen.getByText('Could not load your semester dates, so every month is shown.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
