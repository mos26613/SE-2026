// User Story 4.4.1 (AB#31): connect and disconnect a Google account.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import GoogleCalendarPage from '../pages/GoogleCalendarPage'
import GoogleCallbackPage from '../pages/GoogleCallbackPage'
import { supabase } from '../supabase'

const NOT_CONNECTED = { connected: false, google_email: null, connected_at: null, available: true }
const CONNECTED = { connected: true, google_email: 'student@gmail.com', connected_at: '2026-12-03T15:00:00Z', available: true }

// One response per call, in order; the last one repeats. The status panel's list of updated events
// (US 4.4.4, tested in calendarStatus.test.jsx) is answered with none and doesn't take a turn.
function mockFetch(...responses) {
  const queue = [...responses]
  const fn = vi.fn((url) => {
    if (String(url).endsWith('/api/tasks/calendar/updates')) {
      return Promise.resolve({ ok: true, status: 200, json: async () => [] })
    }
    const r = queue.length > 1 ? queue.shift() : queue[0]
    return Promise.resolve({ ok: r.status < 400, status: r.status, json: async () => r.body })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

function Landing() {
  const location = useLocation()
  return <p>Landed on /google: {location.state?.notice}</p>
}

function renderPage(props = {}, initial = { pathname: '/google' }) {
  return render(
    <MemoryRouter initialEntries={[initial]}>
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

describe('GoogleCalendarPage', () => {
  it('offers to connect, and sends the browser to Google', async () => {
    const fetch = mockFetch(
      { status: 200, body: NOT_CONNECTED },
      { status: 200, body: { authorization_url: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' } },
    )
    const redirect = vi.fn()
    renderPage({ redirect })
    await userEvent.click(await screen.findByRole('button', { name: 'Connect Google Calendar' }))

    expect(redirect).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?x=1')
    expect(fetch.mock.calls[0][0]).toBe('http://api.test/api/google/status')
    expect(fetch.mock.calls[1][0]).toBe('http://api.test/api/google/connect')
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer student-token')
  })

  it('shows the connected account and disconnects it', async () => {
    const fetch = mockFetch({ status: 200, body: CONNECTED }, { status: 200, body: NOT_CONNECTED })
    renderPage()
    expect(await screen.findByText('student@gmail.com')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Disconnect Google Calendar' }))

    expect(await screen.findByText('Your Google account was disconnected.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Connect Google Calendar' })).toBeInTheDocument()
    const disconnect = fetch.mock.calls.find(([url]) => url === 'http://api.test/api/google/disconnect')
    expect(disconnect[1].method).toBe('POST')
  })

  it('says so when the server has no Google settings', async () => {
    mockFetch({ status: 200, body: { ...NOT_CONNECTED, available: false } })
    renderPage()
    expect(await screen.findByText(/not available on this server/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Connect Google Calendar' })).not.toBeInTheDocument()
  })

  it("shows the server's message when connecting fails", async () => {
    mockFetch({ status: 200, body: NOT_CONNECTED }, { status: 503, body: { detail: 'Connecting a Google account is not available right now.' } })
    const redirect = vi.fn()
    renderPage({ redirect })
    await userEvent.click(await screen.findByRole('button', { name: 'Connect Google Calendar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not available right now')
    expect(redirect).not.toHaveBeenCalled()
  })

  it('signs out when the login expired', async () => {
    mockFetch({ status: 401, body: {} })
    renderPage()
    expect(await screen.findByText('Sign-in page')).toBeInTheDocument()
    expect(supabase.auth.signOut).toHaveBeenCalled()
  })

  it('shows the message the callback page left', async () => {
    mockFetch({ status: 200, body: CONNECTED })
    renderPage({}, { pathname: '/google', state: { notice: 'Connected as student@gmail.com.' } })
    expect(await screen.findByText('Connected as student@gmail.com.')).toBeInTheDocument()
  })
})

function renderCallback({ search, token = 'student-token', strict = false }) {
  const history = { replaceState: vi.fn() }
  const location = { search, pathname: '/google/callback' }
  const tree = (
    <MemoryRouter initialEntries={['/google/callback']}>
      <Routes>
        <Route path="/google/callback" element={<GoogleCallbackPage token={token} location={location} history={history} />} />
        <Route path="/google" element={<Landing />} />
      </Routes>
    </MemoryRouter>
  )
  render(strict ? <StrictMode>{tree}</StrictMode> : tree)
  return history
}

describe('GoogleCallbackPage', () => {
  it('sends the code once (even in StrictMode), clears the address bar and goes back to /google', async () => {
    const fetch = mockFetch({ status: 200, body: CONNECTED })
    const history = renderCallback({ search: '?state=the-state&code=the-code&scope=x', strict: true })

    expect(await screen.findByText('Landed on /google: Connected as student@gmail.com.')).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(1) // a code works once: a second try would show an error
    const [url, options] = fetch.mock.calls[0]
    expect(url).toBe('http://api.test/api/google/callback')
    expect(JSON.parse(options.body)).toEqual({ code: 'the-code', state: 'the-state' })
    expect(options.referrerPolicy).toBe('no-referrer')
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/google/callback')
  })

  it('reports a cancelled consent without calling the server', async () => {
    const fetch = mockFetch({ status: 200, body: CONNECTED })
    renderCallback({ search: '?error=access_denied&state=s' })
    expect(await screen.findByText(/You cancelled the connection/)).toBeInTheDocument()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('asks to sign in when the session is gone', async () => {
    const fetch = mockFetch({ status: 200, body: CONNECTED })
    const history = renderCallback({ search: '?code=c&state=s', token: null })
    expect(await screen.findByRole('alert')).toHaveTextContent('Please sign in')
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument()
    expect(fetch).not.toHaveBeenCalled()
    expect(history.replaceState).toHaveBeenCalled() // the code is cleared anyway
  })

  it("shows the server's message when the connection is refused", async () => {
    mockFetch({ status: 400, body: { detail: 'This connection link is invalid or has expired. Please click Connect again.' } })
    renderCallback({ search: '?code=c&state=s' })
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or has expired')
    expect(screen.getByRole('link', { name: 'Back to Google Calendar' })).toBeInTheDocument()
  })

  it('handles a page opened without an answer from Google', async () => {
    const fetch = mockFetch({ status: 200, body: CONNECTED })
    renderCallback({ search: '' })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('without an answer from Google'))
    expect(fetch).not.toHaveBeenCalled()
  })
})
