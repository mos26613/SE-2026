// User Story 4.4.4 (AB#459): the Google Calendar status panel on /google.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import GoogleCalendarPage from '../pages/GoogleCalendarPage'
import { supabase } from '../supabase'

const CONNECTED = {
  connected: true,
  google_email: 'student@gmail.com',
  connected_at: '2026-12-03T15:00:00Z',
  available: true,
  reconnect_needed: false,
  has_calendar: true,
  calendar_checked_at: '2026-12-08T12:05:00Z',
}
const UPDATE = {
  moodle_id: '971083',
  title: 'Homework 3',
  course_name: 'Algorithms',
  due_date: '2026-12-22T21:59:00Z',
  updated_at: '2026-12-08T12:05:00Z',
}

const json = (status, body) => Promise.resolve({ ok: status < 400, status, json: async () => body })

/** Answers by address: { 'google/status': [status, body], ... }; a POST to .../seen answers 204. */
function mockApi(routes) {
  const fn = vi.fn((url, init = {}) => {
    const path = String(url).replace('http://api.test/api/', '')
    if (path === 'tasks/calendar/updates/seen') return Promise.resolve({ ok: true, status: 204 })
    const answer = routes[path]
    if (!answer) throw new Error(`unexpected ${init.method || 'GET'} ${path}`)
    return json(...(typeof answer === 'function' ? answer() : answer))
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function renderPage(props = {}) {
  return render(
    <MemoryRouter initialEntries={['/google']}>
      <Routes>
        <Route path="/google" element={<GoogleCalendarPage token="student-token" {...props} />} />
        <Route path="/login" element={<p>Sign-in page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('Calendar status panel', () => {
  it('shows the connection and when the calendar was last synced, in Israel time', async () => {
    mockApi({ 'google/status': [200, CONNECTED], 'tasks/calendar/updates': [200, []] })
    renderPage()
    const panel = await screen.findByRole('region', { name: 'Calendar sync status' })
    expect(screen.getByText('student@gmail.com')).toBeInTheDocument()
    expect(panel).toHaveTextContent('last synced with Moodle on Tue, 8 Dec 2026, 14:05')
    expect(within(panel).getByText(/14:05/)).toHaveAttribute('dateTime', '2026-12-08T12:05:00Z')
    expect(screen.queryByRole('button', { name: 'Got it' })).not.toBeInTheDocument()
  })

  it('says when the calendar was not synced yet, or not made yet', async () => {
    mockApi({ 'google/status': [200, { ...CONNECTED, calendar_checked_at: null }], 'tasks/calendar/updates': [200, []] })
    const { unmount } = renderPage()
    expect(await screen.findByText(/has not been synced with Moodle yet/)).toBeInTheDocument()
    unmount()

    mockApi({ 'google/status': [200, { ...CONNECTED, has_calendar: false }], 'tasks/calendar/updates': [200, []] })
    renderPage()
    expect(await screen.findByText(/No "Moodle deadlines" calendar yet/)).toBeInTheDocument()
  })

  it('lists the events updated because Moodle changed, until "Got it"', async () => {
    const second = { ...UPDATE, moodle_id: '2', title: 'Lab 2', course_name: null, due_date: null }
    const fetch = mockApi({ 'google/status': [200, CONNECTED], 'tasks/calendar/updates': [200, [UPDATE, second]] })
    renderPage()
    const notice = await screen.findByText(/2 events were updated because Moodle changed/)
    const list = notice.closest('.calendar-updates')
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Homework 3 (Algorithms) — now due Tue, 22 Dec 2026, 23:59',
      'Lab 2',
    ])

    await userEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(screen.queryByText(/updated because Moodle changed/)).not.toBeInTheDocument()
    const seen = fetch.mock.calls.find(([url]) => url === 'http://api.test/api/tasks/calendar/updates/seen')
    expect(seen[1].method).toBe('POST')
    expect(seen[1].headers.Authorization).toBe('Bearer student-token')
  })

  it('says "1 event was" for a single update', async () => {
    mockApi({ 'google/status': [200, CONNECTED], 'tasks/calendar/updates': [200, [UPDATE]] })
    renderPage()
    expect(await screen.findByText(/1 event was updated because Moodle changed/)).toBeInTheDocument()
  })

  it('asks to connect again when Google refused the access, and sends the browser to Google', async () => {
    mockApi({
      'google/status': [200, { ...CONNECTED, reconnect_needed: true }],
      'tasks/calendar/updates': [200, []],
      'google/connect': [200, { authorization_url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' }],
    })
    const redirect = vi.fn()
    renderPage({ redirect })
    const alert = await screen.findByText(/Your Google connection has expired or was removed/)
    expect(alert.closest('[role="alert"]')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Connect again' }))
    expect(redirect).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?x=1')
  })

  it('shows no reconnect prompt while the connection works', async () => {
    mockApi({ 'google/status': [200, CONNECTED], 'tasks/calendar/updates': [200, []] })
    renderPage()
    await screen.findByRole('region', { name: 'Calendar sync status' })
    expect(screen.queryByRole('button', { name: 'Connect again' })).not.toBeInTheDocument()
  })

  it('keeps the page when the updates cannot be loaded', async () => {
    mockApi({ 'google/status': [200, CONNECTED], 'tasks/calendar/updates': [502, { detail: 'x' }] })
    renderPage()
    expect(await screen.findByText('Could not check which events were updated.')).toBeInTheDocument()
    expect(screen.getByText('student@gmail.com')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Disconnect Google Calendar' })).toBeInTheDocument()
  })

  it('signs out when the session expired', async () => {
    mockApi({ 'google/status': [200, CONNECTED], 'tasks/calendar/updates': [401, {}] })
    renderPage()
    expect(await screen.findByText('Sign-in page')).toBeInTheDocument()
    expect(supabase.auth.signOut).toHaveBeenCalled()
  })

  it('shows no panel when Google is not connected', async () => {
    const fetch = mockApi({
      'google/status': [200, { connected: false, google_email: null, connected_at: null, available: true }],
    })
    renderPage()
    expect(await screen.findByRole('button', { name: 'Connect Google Calendar' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Calendar sync status' })).not.toBeInTheDocument()
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['http://api.test/api/google/status'])
  })
})
