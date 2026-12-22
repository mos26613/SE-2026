// User Story 4.1.2 (AB#20): the dashboard shows the tasks this tab saw last time at once, and loads the
// fresh list in the background.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import DashboardPage from '../pages/DashboardPage'
import { supabase } from '../supabase'
import {
  MAX_AGE_MS,
  STORAGE_KEY,
  clearDashboardCache,
  readDashboardCache,
  userFromToken,
  writeDashboardCache,
} from '../tasks/dashboardCache'

const jwt = (sub) => `eyJhbGciOiJFUzI1NiJ9.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.signature`
const TOKEN = jwt('student-1')
const OTHER = jwt('student-2')

const OLD = { moodle_id: '1', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-20T23:59:00+02:00', status: 'open' }
const NEW = { moodle_id: '2', title: 'Lab report', course_name: 'Physics', due_date: '2026-12-21T12:00:00+02:00', status: 'open' }
const SUMMARY = { overdue: 1, due_today: 0, due_this_week: 2, as_of: '2026-12-03T10:00:00+02:00' }
const SAVED_AT = new Date('2026-12-03T09:30:00+02:00').getTime()

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// fetch that waits until the test calls the returned `answer(...)`.
function pendingFetch() {
  const calls = []
  vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => calls.push(resolve))))
  return (status, body) => calls.shift()({ ok: status < 400, status, json: async () => body })
}

function renderDashboard(token = TOKEN) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<DashboardPage token={token} />} />
        <Route path="/login" element={<p>Login page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('dashboardCache', () => {
  it('reads the user id from the login token, and gives "" for anything else', () => {
    expect(userFromToken(TOKEN)).toBe('student-1')
    expect(userFromToken('not-a-jwt')).toBe('')
    expect(userFromToken('a.!!!.c')).toBe('')
  })

  it('gives back what was saved, for the same student only', () => {
    const SYNCED = '2026-12-03T07:55:00Z' // Bug AB#637
    writeDashboardCache(TOKEN, { tasks: [OLD], summary: SUMMARY, lastSyncedAt: SYNCED, savedAt: SAVED_AT })
    expect(readDashboardCache(TOKEN, SAVED_AT + 1000)).toEqual({ tasks: [OLD], summary: SUMMARY, lastSyncedAt: SYNCED, savedAt: SAVED_AT })
    expect(readDashboardCache(OTHER, SAVED_AT + 1000)).toBeNull()
  })

  it('ignores a list that is too old, from the future, or unreadable, and clears it on request', () => {
    writeDashboardCache(TOKEN, { tasks: [OLD], summary: SUMMARY, savedAt: SAVED_AT })
    expect(readDashboardCache(TOKEN, SAVED_AT + MAX_AGE_MS + 1)).toBeNull()
    expect(readDashboardCache(TOKEN, SAVED_AT - 1)).toBeNull()
    clearDashboardCache()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
    sessionStorage.setItem(STORAGE_KEY, '{not json')
    expect(readDashboardCache(TOKEN)).toBeNull()
  })

  it('keeps working when the storage is full or blocked', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(() => writeDashboardCache(TOKEN, { tasks: [OLD], summary: null, savedAt: SAVED_AT })).not.toThrow()
    setItem.mockRestore()
  })
})

describe('Dashboard with a saved list', () => {
  beforeEach(() => writeDashboardCache(TOKEN, { tasks: [OLD], summary: SUMMARY, savedAt: Date.now() - 60_000 }))

  it('shows the saved tasks at once, then the fresh list', async () => {
    const answer = pendingFetch()
    renderDashboard()

    // Before the server has answered: the saved list and counts, and a quiet "updating" note.
    expect(screen.getByRole('article', { name: 'Homework 3' })).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Summary' })).getByLabelText('Overdue: 1')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Updating your tasks…')
    expect(screen.queryByText('Loading your tasks…')).not.toBeInTheDocument()

    answer(200, { tasks: [NEW], summary: { ...SUMMARY, overdue: 0 } })
    expect(await screen.findByRole('article', { name: 'Lab report' })).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'Homework 3' })).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    // Saved by an effect after the render, so wait for it (a plain expect was flaky on CI).
    await waitFor(() => expect(readDashboardCache(TOKEN).tasks).toEqual([NEW])) // saved for the next visit
  })

  it('keeps the saved tasks when the refresh fails, says from when they are, and Retry works', async () => {
    const answer = pendingFetch()
    renderDashboard()
    answer(502, {})

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/Could not load your tasks\. Please try again\. Showing your tasks from \d\d:\d\d\./)
    expect(screen.getByRole('article', { name: 'Homework 3' })).toBeInTheDocument()

    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    answer(200, { tasks: [NEW], summary: SUMMARY })
    expect(await screen.findByRole('article', { name: 'Lab report' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('signs out, and forgets the saved tasks, when the session expired (401)', async () => {
    const answer = pendingFetch()
    renderDashboard()
    answer(401, {})
    expect(await screen.findByText('Login page')).toBeInTheDocument()
    expect(supabase.auth.signOut).toHaveBeenCalled()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('forgets the saved tasks on Sign out', async () => {
    const answer = pendingFetch()
    renderDashboard()
    answer(200, { tasks: [NEW], summary: SUMMARY })
    await screen.findByRole('article', { name: 'Lab report' })
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('Login page')).toBeInTheDocument()
    expect(sessionStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('keeps a note the student saved (US 3.3.3) in the saved list', async () => {
    const answer = pendingFetch()
    renderDashboard()
    answer(200, { tasks: [NEW], summary: SUMMARY })
    const card = await screen.findByRole('article', { name: 'Lab report' })

    await userEvent.click(within(card).getByRole('button', { name: 'Add a note' }))
    await userEvent.type(within(card).getByLabelText('My notes'), 'Ask Dana')
    await userEvent.click(within(card).getByRole('button', { name: 'Save' }))
    answer(200, { ...NEW, notes: 'Ask Dana' }) // the PATCH
    await waitFor(() => expect(readDashboardCache(TOKEN).tasks[0].notes).toBe('Ask Dana'))
    expect(within(card).getByRole('button', { name: 'Edit notes' })).toBeInTheDocument() // saved, not editing
  })

  it("does not show another student's saved tasks", () => {
    pendingFetch()
    renderDashboard(OTHER)
    expect(screen.getByText('Loading your tasks…')).toBeInTheDocument()
    expect(screen.queryByRole('article', { name: 'Homework 3' })).not.toBeInTheDocument()
  })
})

describe('load-time mark', () => {
  it('marks "dashboard-ready" once, when the tasks first appear', async () => {
    performance.clearMarks('dashboard-ready')
    const answer = pendingFetch()
    renderDashboard()
    expect(performance.getEntriesByName('dashboard-ready')).toHaveLength(0)
    answer(200, { tasks: [OLD], summary: SUMMARY })
    await screen.findByRole('article', { name: 'Homework 3' })
    await waitFor(() => expect(performance.getEntriesByName('dashboard-ready')).toHaveLength(1))
  })
})
