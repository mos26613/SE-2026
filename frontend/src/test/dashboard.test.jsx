// User Story 4.1.1 (AB#19): dashboard overview of all upcoming tasks.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import DashboardPage from '../pages/DashboardPage'
import { supabase } from '../supabase'

const TASKS = [
  { moodle_id: '1', title: 'Midterm exam', course_name: 'Calculus', due_date: '2026-12-01T09:00:00+02:00', status: 'open' },
  { moodle_id: '2', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-05T23:59:00+02:00', status: 'open' },
  { moodle_id: '3', title: 'Lab report', course_name: 'Physics', due_date: null, status: 'done' },
]

const SUMMARY = { overdue: 2, due_today: 1, due_this_week: 4, as_of: '2026-11-26T12:00:00+02:00' }

// Answers to GET /api/dashboard, one per call, in order (US 4.1.2). A 200 answer's body is the task
// list, sent as { tasks, summary } with `summary` (SUMMARY unless given). An Error is a network failure.
function respond(r, summary) {
  if (r instanceof Error) return Promise.reject(r)
  const body = r.status < 400 ? { tasks: r.body, summary: 'summary' in r ? r.summary : summary } : r.body
  return Promise.resolve({ ok: r.status < 400, status: r.status, json: async () => body })
}

function mockFetch(...responses) {
  const queue = [...responses]
  const fn = vi.fn(() => respond(queue.length > 1 ? queue.shift() : queue[0], SUMMARY)) // the last one repeats
  vi.stubGlobal('fetch', fn)
  return fn
}

function renderDashboard() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<DashboardPage token="student-token" />} />
        <Route path="/login" element={<p>Login page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear() // no saved dashboard from another test (US 4.1.2)
})
afterEach(() => vi.unstubAllGlobals())

describe('Dashboard', () => {
  it('loads the list and the counts with one request, GET /api/dashboard, with the student token', async () => {
    const fetch = mockFetch({ status: 200, body: [] })
    renderDashboard()
    await screen.findByText('No tasks yet')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/dashboard', {
      headers: { Authorization: 'Bearer student-token' },
    })
  })

  it('shows a loading state first', async () => {
    mockFetch({ status: 200, body: TASKS })
    renderDashboard()
    expect(screen.getByRole('status')).toHaveTextContent('Loading your tasks')
    await screen.findByText('Midterm exam')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('AC1: shows tasks from all synced courses, soonest deadline first', async () => {
    mockFetch({ status: 200, body: TASKS })
    renderDashboard()
    const list = await screen.findByRole('region', { name: 'Tasks' })
    const cards = within(list).getAllByRole('article')
    expect(cards.map((c) => within(c).getByRole('heading').textContent)).toEqual(['Midterm exam', 'Homework 3', 'Lab report'])
    for (const course of ['Calculus', 'Algorithms', 'Physics']) {
      expect(within(list).getByText(course)).toBeInTheDocument()
    }
    expect(screen.getByText('3 tasks from 3 courses')).toBeInTheDocument()
  })

  it('AC2: shows a clear empty state when there are no tasks', async () => {
    mockFetch({ status: 200, body: [] })
    renderDashboard()
    expect(await screen.findByRole('heading', { name: 'No tasks yet' })).toBeInTheDocument()
    expect(screen.getByText(/Open Moodle in Chrome with the extension/)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Tasks' })).not.toBeInTheDocument()
  })

  it('shows an error with Retry when the server fails, and Retry reloads', async () => {
    const fetch = mockFetch({ status: 502, body: {} }, { status: 200, body: TASKS })
    renderDashboard()
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Could not load your tasks')
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Midterm exam')).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(2) // once, then again after Retry
  })

  it('shows an error when the server cannot be reached', async () => {
    mockFetch(new TypeError('Failed to fetch'))
    renderDashboard()
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server')
  })

  it('signs out and goes to the login page when the session expired (401)', async () => {
    mockFetch({ status: 401, body: {} })
    renderDashboard()
    expect(await screen.findByText('Login page')).toBeInTheDocument()
    expect(supabase.auth.signOut).toHaveBeenCalled()
  })

  // --- Summary widgets (User Story 4.1.3, AB#21) ---

  it('has the study assistant button, and Sign out forgets the chat (US 5.3.1)', async () => {
    sessionStorage.setItem('taskhub.chat', JSON.stringify([{ role: 'user', content: 'old question' }]))
    mockFetch({ status: 200, body: [] })
    renderDashboard()
    await screen.findByText('No tasks yet')
    expect(screen.getByRole('button', { name: 'Open the study assistant' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByText('Login page')).toBeInTheDocument()
    expect(sessionStorage.getItem('taskhub.chat')).toBeNull()
  })

  it('shows the counts that came with the list above it', async () => {
    mockFetch({ status: 200, body: TASKS })
    renderDashboard()
    const widgets = await screen.findByRole('region', { name: 'Summary' })
    expect(within(widgets).getByLabelText('Overdue: 2')).toBeInTheDocument()
    expect(within(widgets).getByLabelText('Next 24 hours: 1')).toBeInTheDocument()
    expect(within(widgets).getByLabelText('This week: 4')).toBeInTheDocument()
  })

  it('shows dashes in the widgets when the answer has no counts', async () => {
    mockFetch({ status: 200, body: TASKS, summary: null })
    renderDashboard()
    expect(await screen.findByText('Midterm exam')).toBeInTheDocument()
    const widgets = screen.getByRole('region', { name: 'Summary' })
    expect(within(widgets).getByLabelText('Overdue: unavailable')).toHaveTextContent('—')
  })

  it('refreshes the widgets together with the list on Retry (the numbers follow the data)', async () => {
    mockFetch({ status: 502, body: {} }, { status: 200, body: TASKS, summary: { ...SUMMARY, overdue: 0, due_today: 3 } })
    renderDashboard()
    await userEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Retry' }))
    const widgets = await screen.findByRole('region', { name: 'Summary' })
    expect(within(widgets).getByLabelText('Overdue: 0')).toBeInTheDocument()
    expect(within(widgets).getByLabelText('Next 24 hours: 3')).toBeInTheDocument()
  })

  it('shows no widgets while loading or when the list failed', async () => {
    mockFetch({ status: 502, body: {} })
    renderDashboard()
    expect(screen.queryByRole('region', { name: 'Summary' })).not.toBeInTheDocument()
    await screen.findByRole('alert')
    expect(screen.queryByRole('region', { name: 'Summary' })).not.toBeInTheDocument()
  })
})
