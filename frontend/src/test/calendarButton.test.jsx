// User Story 4.4.2 (AB#449, tasks AB#450-453): "Add to calendar" button and status on the task card.
// Acceptance criteria:
//  - the button appears on every task card when a Google account is connected, hidden otherwise;
//  - after a successful export the card shows an "In calendar" badge;
//  - if the export fails, a clear error message is shown and the button can be clicked again.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import DashboardPage from '../pages/DashboardPage'

const TASKS = [
  { moodle_id: '1', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-10T23:59:00+02:00', status: 'open' },
  { moodle_id: '2', title: 'Lab report', course_name: 'Physics', due_date: '2026-12-20T12:00:00+02:00', status: 'open' },
  { moodle_id: '3', title: 'Reading', course_name: 'Physics', due_date: null, status: 'open' },
]
const SUMMARY = { overdue: 0, due_today: 0, due_this_week: 1, as_of: '2026-12-09T10:00:00+02:00' }
const CONNECTED = { connected: true, in_calendar: { 2: '2026-12-08T21:00:00Z' } }

const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body })

/** The dashboard answer, and an export endpoint that answers with `exportReplies` in turn. */
function mockApi({ calendar = CONNECTED, exportReplies = [] } = {}) {
  const replies = [...exportReplies]
  const fn = vi.fn((url, init = {}) => {
    if (url.endsWith('/api/dashboard')) return json({ tasks: TASKS, summary: SUMMARY, calendar })
    if (url.endsWith('/api/tasks/calendar') && init.method === 'POST') {
      const next = replies.shift() ?? { status: 200, body: { moodle_id: JSON.parse(init.body).moodle_id, status: 'created' } }
      return next.pending ?? json(next.body, next.status)
    }
    return json([])
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function renderDashboard() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<DashboardPage token="student-token" />} />
        <Route path="/google" element={<h1>Google Calendar page</h1>} />
      </Routes>
    </MemoryRouter>,
  )
}

const card = (title) => screen.getByRole('article', { name: title })
// Since Bug AB#631 "Add to calendar" is an item of the card's ⋯ menu.
async function menuItems(user, title) {
  await user.click(within(card(title)).getByRole('button', { name: 'More actions' }))
  const items = within(card(title)).getAllByRole('menuitem').map((i) => i.textContent)
  await user.keyboard('{Escape}')
  return items
}
async function chooseInMenu(user, title, name) {
  await user.click(within(card(title)).getByRole('button', { name: 'More actions' }))
  await user.click(within(card(title)).getByRole('menuitem', { name }))
}
async function open() {
  renderDashboard()
  await screen.findByRole('region', { name: 'Tasks' })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-09T10:00:00+02:00'))
  sessionStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('when the button is shown (tasks 450, 453)', () => {
  it('shows "Add to calendar" on every card with a deadline when Google is connected', async () => {
    mockApi()
    const user = userEvent.setup()
    await open()
    expect(await menuItems(user, 'Homework 3')).toContain('Add to calendar')
    expect(await menuItems(user, 'Reading')).not.toContain('Add to calendar') // no deadline
  })

  it('is not offered on a task whose deadline passed, unless it is already in the calendar (Bug 604)', async () => {
    mockApi({ calendar: { connected: true, in_calendar: { old2: '2026-12-01T10:00:00Z' } } })
    TASKS.push(
      { moodle_id: 'old1', title: 'Old quiz', course_name: 'Calculus', due_date: '2026-12-05T10:00:00+02:00', status: 'open' },
      { moodle_id: 'old2', title: 'Old lab', course_name: 'Physics', due_date: '2026-12-06T10:00:00+02:00', status: 'open' },
    )
    try {
      const user = userEvent.setup()
      await open()
      expect((await menuItems(user, 'Old quiz')).some((i) => /calendar/.test(i))).toBe(false)
      expect(within(card('Old lab')).getByText('In calendar')).toBeInTheDocument() // already added: kept
      expect(await menuItems(user, 'Homework 3')).toContain('Add to calendar')
    } finally {
      TASKS.splice(-2)
    }
  })

  it('shows the "In calendar" badge on a task already added, with "Update in calendar"', async () => {
    mockApi()
    const user = userEvent.setup()
    await open()
    expect(within(card('Lab report')).getByText('In calendar')).toBeInTheDocument()
    expect(await menuItems(user, 'Lab report')).toContain('Update in calendar')
    expect(within(card('Homework 3')).queryByText('In calendar')).not.toBeInTheDocument()
  })

  it('is hidden when no Google account is connected', async () => {
    mockApi({ calendar: { connected: false, in_calendar: {} } })
    const user = userEvent.setup()
    await open()
    const items = await menuItems(user, 'Homework 3')
    expect(items).not.toContain('Add to calendar')
    expect(items).toContain('Connect Google Calendar') // the menu offers to connect instead (Bug AB#631)
  })

  it('is hidden when the calendar state could not be read', async () => {
    mockApi({ calendar: null })
    const user = userEvent.setup()
    await open()
    expect((await menuItems(user, 'Homework 3')).some((i) => /calendar/i.test(i))).toBe(false)
  })

  it('needs no extra request: the state comes with GET /api/dashboard', async () => {
    const fetch = mockApi()
    await open()
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('adding a deadline (tasks 451, 452, 453)', () => {
  it('sends the task to POST /api/tasks/calendar, shows "Adding…", then the badge', async () => {
    let finish
    const pending = new Promise((resolve) => { finish = resolve })
    const fetch = mockApi({ exportReplies: [{ pending }] })
    const user = userEvent.setup()
    await open()

    await chooseInMenu(user, 'Homework 3', 'Add to calendar')
    expect(within(card('Homework 3')).getByRole('status')).toHaveTextContent('Adding…')
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks/calendar', {
      method: 'POST',
      headers: { Authorization: 'Bearer student-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ moodle_id: '1' }),
    })

    finish({ ok: true, status: 200, json: async () => ({ moodle_id: '1', status: 'created' }) })
    expect(await within(card('Homework 3')).findByText('In calendar')).toBeInTheDocument()
    expect(await menuItems(user, 'Homework 3')).toContain('Update in calendar')
  })

  it('shows a clear error when it fails, and the button can be clicked again', async () => {
    mockApi({ exportReplies: [{ status: 503, body: { detail: 'Google Calendar is busy. Please try again in a moment.' } }] })
    const user = userEvent.setup()
    await open()

    await chooseInMenu(user, 'Homework 3', 'Add to calendar')
    expect(await within(card('Homework 3')).findByRole('alert')).toHaveTextContent('Google Calendar is busy')
    expect(within(card('Homework 3')).queryByText('In calendar')).not.toBeInTheDocument()

    await chooseInMenu(user, 'Homework 3', 'Add to calendar') // again: works
    expect(await within(card('Homework 3')).findByText('In calendar')).toBeInTheDocument()
    expect(within(card('Homework 3')).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('when Google access has expired, offers to connect again', async () => {
    mockApi({ exportReplies: [{ status: 409, body: { detail: 'Your Google access has expired. Connect your Google account again.' } }] })
    const user = userEvent.setup()
    await open()

    await chooseInMenu(user, 'Homework 3', 'Add to calendar')
    const alert = await within(card('Homework 3')).findByRole('alert')
    expect(alert).toHaveTextContent('Your Google access has expired')
    await user.click(within(alert).getByRole('link', { name: 'Connect Google again' }))
    expect(screen.getByRole('heading', { name: 'Google Calendar page' })).toBeInTheDocument()
  })

  it('an error on one card does not touch the others', async () => {
    mockApi({ exportReplies: [{ status: 502, body: { detail: 'Could not add the deadline to Google Calendar.' } }] })
    const user = userEvent.setup()
    await open()
    await chooseInMenu(user, 'Homework 3', 'Add to calendar')
    await within(card('Homework 3')).findByRole('alert')
    expect(within(card('Lab report')).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(card('Lab report')).getByText('In calendar')).toBeInTheDocument()
  })
})
