// User Story 4.3.5 (AB#607): one Calendar link in the dashboard header, and a Calendar page with tabs
// for the semester calendar, Google Calendar and Export.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok' } } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut: vi.fn(),
    },
  },
}))

import App from '../App'
import { tabFromSearch } from '../components/CalendarTabs'

const json = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body })

function mockApi() {
  const fn = vi.fn((url) => {
    const path = String(url).split('?')[0].replace(/^https?:\/\/[^/]+/, '')
    if (path === '/api/dashboard') return json({ tasks: [], summary: null })
    if (path === '/api/google/status') return json({ connected: false, google_email: null, connected_at: null, available: true })
    if (path === '/api/semester') return json(null)
    return json([])
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

let location
function Where() {
  location = useLocation()
  return null
}

function openAt(path) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <Where />
    </MemoryRouter>,
  )
}

const tabs = () => screen.getByRole('navigation', { name: 'Calendar sections' })
const activeTab = () => within(tabs()).getByRole('link', { current: 'page' }).textContent

beforeEach(() => mockApi())
afterEach(() => vi.unstubAllGlobals())

describe('the dashboard header (AC 1, 6)', () => {
  it('has one Calendar link, Appeal a grade, Trash (US 4.1.6), Sign out, and nothing else', async () => {
    openAt('/')
    const header = await screen.findByRole('navigation', { name: 'Dashboard' })
    expect(within(header).getAllByRole('link').map((l) => l.textContent)).toEqual(['Calendar', 'Appeal a grade', 'Trash'])
    expect(within(header).getByRole('link', { name: 'Calendar' })).toHaveAttribute('href', '/calendar')
    // Sign out is in the header's corner, outside the page links (Bug AB#621).
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
    for (const gone of ['Google Calendar', 'Hide personal information', 'Export to calendar (.ics)', 'Export as CSV']) {
      expect(within(header).queryByText(gone)).not.toBeInTheDocument()
    }
  })

  it('still opens Hide personal information at /redact', async () => {
    openAt('/redact')
    expect(await screen.findByRole('heading', { name: /Hide personal information/i })).toBeInTheDocument()
  })
})

describe('the Calendar page (AC 2, 3)', () => {
  it('opens on the semester calendar, with the three tabs', async () => {
    openAt('/calendar')
    expect(await screen.findByRole('heading', { name: 'Calendar', level: 1 })).toBeInTheDocument()
    expect(within(tabs()).getAllByRole('link').map((l) => l.textContent)).toEqual(['Semester calendar', 'Google Calendar', 'Export'])
    expect(activeTab()).toBe('Semester calendar')
    expect(await screen.findByRole('group', { name: 'Calendar view' })).toBeInTheDocument() // Month / Week
  })

  it('each tab has its own address, and the address opens it', async () => {
    openAt('/calendar')
    await userEvent.click(within(await screen.findByRole('navigation', { name: 'Calendar sections' })).getByRole('link', { name: 'Export' }))
    expect(location.pathname + location.search).toBe('/calendar?tab=export')
    expect(activeTab()).toBe('Export')

    await userEvent.click(within(tabs()).getByRole('link', { name: 'Google Calendar' }))
    expect(location.pathname + location.search).toBe('/calendar?tab=google')
    expect(activeTab()).toBe('Google Calendar')
    expect(await screen.findByRole('button', { name: /Connect/ })).toBeInTheDocument()
  })

  it('an unknown tab in the address is the semester calendar', () => {
    expect(tabFromSearch('?tab=nope')).toBe('calendar')
    expect(tabFromSearch('')).toBe('calendar')
    expect(tabFromSearch('?tab=export')).toBe('export')
  })

  it('/google (where Google sign-in returns) and /google/export open the Google tab', async () => {
    openAt('/google')
    expect(await screen.findByRole('button', { name: /Connect/ })).toBeInTheDocument()
    expect(activeTab()).toBe('Google Calendar')
  })

  it('/google/export opens the bulk export on the Google tab', async () => {
    openAt('/google/export')
    expect(await screen.findByRole('heading', { name: 'Export to Google Calendar', level: 2 })).toBeInTheDocument()
    expect(activeTab()).toBe('Google Calendar')
  })
})

describe('the Export tab (AC 4)', () => {
  it('has the .ics and .csv downloads, with what each one is for', async () => {
    openAt('/calendar?tab=export')
    const tab = await screen.findByRole('region', { name: 'Export' })
    const group = within(tab).getByRole('group', { name: 'Export deadlines' })
    expect(within(group).getByRole('button', { name: 'Export to calendar (.ics)' })).toBeEnabled()
    expect(within(group).getByRole('button', { name: 'Export as CSV' })).toBeEnabled()
    expect(tab).toHaveTextContent('Calendar file (.ics)')
    expect(tab).toHaveTextContent('Spreadsheet (.csv)')
  })
})
