// User Story 4.4.5 (AB#668): reminders the student sets go to their calendar.
// A saved reminder offers "Add to calendar"; without Google, the card says to connect or offers the file.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import ChatPanel from '../components/ChatPanel'
import ProposalCard from '../components/ProposalCard'
import { loadLanguage, setLanguage } from '../i18n'

const REMINDER = {
  id: 'p1', kind: 'reminder', title: 'Study for the exam',
  starts_at: '2026-12-10T18:00:00+02:00', ends_at: null, time_given: true,
}
const NOT_CONNECTED = 'To get a notification, connect a Google calendar, or download a calendar file.'
const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body })

/** The chat proposes REMINDER; saving answers id saved-1; the calendar answers `calendar`. */
function mockApi({ calendar = { status: 200 } } = {}) {
  const fn = vi.fn((url, init = {}) => {
    if (url.endsWith('/api/chat')) return json({ reply: 'Press Confirm to add it.', proposals: [REMINDER] })
    if (url.endsWith('/api/reminders') && init.method === 'POST') {
      return json({ ...JSON.parse(init.body), id: 'saved-1', created_at: '2026-12-09T10:00:00+02:00' }, 201)
    }
    if (url.endsWith('/api/reminders/saved-1/calendar')) {
      return calendar.status < 400
        ? json({ id: 'saved-1', calendar_added_at: '2026-12-09T10:01:00+02:00' })
        : json({ detail: calendar.detail }, calendar.status)
    }
    if (url.includes('/api/tasks/export')) {
      return Promise.resolve({
        ok: true, status: 200, blob: async () => new Blob(['BEGIN:VCALENDAR']),
        headers: { get: () => 'attachment; filename="deadlines.ics"' },
      })
    }
    return json([])
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

async function saveReminder() {
  const user = userEvent.setup()
  render(<MemoryRouter><ChatPanel token="tok" /></MemoryRouter>)
  await user.click(screen.getByRole('button', { name: 'Open the study assistant' }))
  await user.type(screen.getByLabelText('Your question'), 'Remind me to study on Thursday at 6pm')
  await user.click(screen.getByRole('button', { name: 'Send' }))
  const card = await screen.findByRole('group', { name: 'Reminder to confirm' })
  await user.click(within(card).getByRole('button', { name: 'Confirm' }))
  await within(card).findByText("✓ Added. You'll see it in the semester calendar.")
  return { user, card }
}

const calendarPosts = (fetch) => fetch.mock.calls.filter(([url]) => url.endsWith('/calendar'))

beforeEach(() => sessionStorage.clear())
afterEach(() => {
  vi.unstubAllGlobals()
  setLanguage('en')
})

describe('adding a saved reminder to Google Calendar', () => {
  it('adds nothing by itself: the student presses Add to calendar', async () => {
    const fetch = mockApi()
    const { user, card } = await saveReminder()
    expect(calendarPosts(fetch)).toHaveLength(0)

    await user.click(within(card).getByRole('button', { name: 'Add to calendar' }))
    expect(await within(card).findByText(
      'Added to Google Calendar. Make sure notifications are on in the Google Calendar app.',
    )).toBeInTheDocument()
    expect(calendarPosts(fetch)).toHaveLength(1)
    const [url, init] = calendarPosts(fetch)[0]
    expect(url).toMatch(/\/api\/reminders\/saved-1\/calendar$/)
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer tok' } })
    expect(within(card).queryByRole('button', { name: 'Add to calendar' })).not.toBeInTheDocument()
  })

  it('without Google, says to connect and offers the calendar file', async () => {
    const fetch = mockApi({ calendar: { status: 409, detail: NOT_CONNECTED } })
    const { user, card } = await saveReminder()
    await user.click(within(card).getByRole('button', { name: 'Add to calendar' }))

    expect(await within(card).findByText('To get a notification, connect a Google calendar.')).toBeInTheDocument()
    expect(within(card).getByRole('link', { name: 'Connect Google Calendar' })).toHaveAttribute('href', '/calendar?tab=google')

    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    await user.click(within(card).getByRole('button', { name: 'Download a calendar file' }))
    expect(fetch.mock.calls.some(([url]) => url.includes('/api/tasks/export?format=ics'))).toBe(true)
    expect(URL.createObjectURL).toHaveBeenCalled()
  })

  it('when Google is busy, shows why and the button works again', async () => {
    mockApi({ calendar: { status: 503, detail: 'Google Calendar is busy right now. Please try again in a minute.' } })
    const { user, card } = await saveReminder()
    await user.click(within(card).getByRole('button', { name: 'Add to calendar' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('Google Calendar is busy right now.')
    expect(within(card).getByRole('button', { name: 'Add to calendar' })).toBeEnabled()
  })

  it('is in Hebrew, without gender', async () => {
    await loadLanguage('he')
    setLanguage('he')
    const saved = { ...REMINDER, state: 'added', reminderId: 'saved-1' }
    const { rerender } = render(<MemoryRouter><ProposalCard proposal={saved} onAddToCalendar={() => {}} /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'הוספה ליומן' })).toBeInTheDocument()
    rerender(<MemoryRouter><ProposalCard proposal={{ ...saved, calendar: 'added' }} onAddToCalendar={() => {}} /></MemoryRouter>)
    expect(screen.getByText('נוסף ל-Google Calendar. יש לוודא שההתראות באפליקציית Google Calendar לא כבויות.')).toBeInTheDocument()
    rerender(<MemoryRouter><ProposalCard proposal={{ ...saved, calendar: 'not-connected' }} onAddToCalendar={() => {}} onDownload={() => {}} /></MemoryRouter>)
    expect(screen.getByText('כדי לקבל התראה, יש לחבר יומן Google.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'חיבור יומן Google' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'הורדת קובץ יומן' })).toBeInTheDocument()
  })

  it('a reminder saved before this change (no id) offers nothing', () => {
    render(<ProposalCard proposal={{ ...REMINDER, state: 'added' }} onAddToCalendar={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Add to calendar' })).not.toBeInTheDocument()
  })
})
