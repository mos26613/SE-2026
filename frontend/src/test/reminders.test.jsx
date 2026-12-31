// User Story 5.3.3 (AB#45, tasks AB#157, AB#158): reminders and events from free text.
// Acceptance criterion: the assistant confirms the details before creating the reminder or event.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import ChatPanel from '../components/ChatPanel'
import CalendarPage from '../pages/CalendarPage'
import { personalItems } from '../calendar/personal'

const REMINDER = {
  id: 'p1', kind: 'reminder', title: 'Study for the exam',
  starts_at: '2026-12-10T18:00:00+02:00', ends_at: null, time_given: true,
}
const EVENT = {
  id: 'p2', kind: 'event', title: 'Study group',
  starts_at: '2026-12-13T16:00:00+02:00', ends_at: '2026-12-13T18:00:00+02:00', time_given: true,
}
const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body })

/** POST /api/chat answers `reply` with `proposals`; POST /api/reminders answers from `saveReplies`. */
function mockApi({ proposals = [REMINDER], saveReplies = [] } = {}) {
  const replies = [...saveReplies]
  const fn = vi.fn((url, init = {}) => {
    if (url.endsWith('/api/chat')) {
      return json({ reply: 'I prepared it. Press Confirm to add it.', proposals })
    }
    if (url.endsWith('/api/reminders') && init.method === 'POST') {
      const next = replies.shift()
      return next ? json(next.body, next.status) : json({ ...JSON.parse(init.body), id: 'saved-1', created_at: '2026-12-09T10:00:00+02:00' }, 201)
    }
    return json([])
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

const posts = (fetch, path) => fetch.mock.calls.filter(([url, init]) => url.endsWith(path) && init?.method === 'POST')

async function ask(text = 'Remind me to study for the exam on Thursday at 6pm') {
  const user = userEvent.setup()
  render(<ChatPanel token="tok" />)
  await user.click(screen.getByRole('button', { name: 'Open the study assistant' }))
  await user.type(screen.getByLabelText('Your question'), text)
  await user.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByText('I prepared it. Press Confirm to add it.')
  return user
}

beforeEach(() => sessionStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('confirming before creating (task 157, the acceptance criterion)', () => {
  it('shows exactly what will be added, and adds nothing yet', async () => {
    const fetch = mockApi()
    await ask()
    const card = screen.getByRole('group', { name: 'Reminder to confirm' })
    expect(card).toHaveTextContent('Reminder: Study for the exam')
    expect(card).toHaveTextContent(/Thursday,? 10 December 2026/)
    expect(card).toHaveTextContent('18:00')
    expect(within(card).getByRole('button', { name: 'Confirm' })).toBeEnabled()
    expect(posts(fetch, '/api/reminders')).toHaveLength(0)
  })

  it('Confirm saves it with POST /api/reminders and says it was added', async () => {
    const fetch = mockApi()
    const user = await ask()
    const card = screen.getByRole('group', { name: 'Reminder to confirm' })
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    expect(await within(card).findByText(/Added/)).toBeInTheDocument()
    const [[url, init]] = posts(fetch, '/api/reminders')
    expect(url).toBe('http://api.test/api/reminders')
    expect(init.headers).toEqual({ Authorization: 'Bearer tok', 'Content-Type': 'application/json' })
    expect(JSON.parse(init.body)).toEqual({
      kind: 'reminder', title: 'Study for the exam', starts_at: '2026-12-10T18:00:00+02:00', ends_at: null,
    })
    expect(within(card).queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
  })

  it('Cancel adds nothing', async () => {
    const fetch = mockApi()
    const user = await ask()
    const card = screen.getByRole('group', { name: 'Reminder to confirm' })
    await user.click(within(card).getByRole('button', { name: 'Cancel' }))
    expect(card).toHaveTextContent('Cancelled: nothing was added.')
    expect(posts(fetch, '/api/reminders')).toHaveLength(0)
  })

  it('an event shows its end time, and a missing time is pointed out', async () => {
    mockApi({ proposals: [EVENT, { ...REMINDER, id: 'p3', time_given: false, starts_at: '2026-12-11T09:00:00+02:00' }] })
    await ask('Add a study group on Sunday 16-18 and remind me to return the book on Friday')
    const event = screen.getByRole('group', { name: 'Event to confirm' })
    expect(event).toHaveTextContent(/Sunday,? 13 December 2026/)
    expect(event).toHaveTextContent(/16:00 – 18:00/)
    expect(screen.getByRole('group', { name: 'Reminder to confirm' })).toHaveTextContent('(no time was given, so 09:00)')
  })

  it("when saving fails, it shows the server's reason and Confirm works again", async () => {
    const fetch = mockApi({ saveReplies: [{ status: 422, body: { detail: [{ msg: 'Value error, This time has already passed. Ask the assistant again with a new time.' }] } }] })
    const user = await ask()
    const card = screen.getByRole('group', { name: 'Reminder to confirm' })
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('This time has already passed.')
    await user.click(within(card).getByRole('button', { name: 'Confirm' }))
    expect(await within(card).findByText(/Added/)).toBeInTheDocument()
    expect(posts(fetch, '/api/reminders')).toHaveLength(2)
  })

  it('a reply without proposals shows no card, and proposals are never sent back to the assistant', async () => {
    const fetch = mockApi()
    const user = await ask()
    await user.type(screen.getByLabelText('Your question'), 'Thanks')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findAllByText('I prepared it. Press Confirm to add it.')
    const lastChat = posts(fetch, '/api/chat').at(-1)
    const sent = JSON.parse(lastChat[1].body).messages
    expect(sent.every((m) => Object.keys(m).sort().join() === 'content,role')).toBe(true)
  })
})

describe('on the semester calendar (task 158)', () => {
  it('turns the saved items into calendar items and ignores anything else', () => {
    expect(personalItems([{ ...REMINDER, created_at: 'x' }, { title: 'not mine' }, null])).toEqual([{
      moodle_id: 'personal-p1', reminder_id: 'p1', personal: 'reminder', title: 'Study for the exam',
      due_date: '2026-12-10T18:00:00+02:00', ends_at: null, status: 'open',
    }])
    expect(personalItems({ detail: 'error' })).toEqual([])
  })

  function mockCalendar() {
    const fn = vi.fn((url, init = {}) => {
      if (url.endsWith('/api/tasks')) {
        return json([1, 2, 3].map((n) => ({ moodle_id: String(n), title: `Deadline ${n}`, due_date: '2026-12-10T12:00:00+02:00', status: 'open' })).slice(0, 2))
      }
      if (url.endsWith('/api/reminders')) return json([REMINDER, EVENT])
      if (url.includes('/api/reminders/') && init.method === 'DELETE') return Promise.resolve({ ok: true, status: 204, json: async () => null })
      return json(null) // no semester dates
    })
    vi.stubGlobal('fetch', fn)
    return fn
  }

  it('shows them with the deadlines, marked as the student\'s own, without making the day busy', async () => {
    mockCalendar()
    render(<MemoryRouter><CalendarPage token="tok" initialDay="2026-12-03" /></MemoryRouter>)
    const grid = await screen.findByRole('table', { name: 'December 2026' })
    const dec10 = grid.querySelector('[data-day="2026-12-10"]')
    const reminder = within(dec10).getByRole('button', { name: /Study for the exam/ })
    expect(reminder).toHaveClass('personal')
    expect(dec10).not.toHaveClass('busy') // 2 deadlines + 1 reminder
    expect(within(dec10).getByRole('list')).toHaveAccessibleName('2 deadlines and 1 reminder or event on 2026-12-10')
  })

  it('can delete one from its details', async () => {
    const fetch = mockCalendar()
    const user = userEvent.setup()
    render(<MemoryRouter><CalendarPage token="tok" initialDay="2026-12-03" /></MemoryRouter>)
    await user.click(await screen.findByRole('button', { name: /Study group/ }))
    const dialog = screen.getByRole('dialog', { name: 'Study group' })
    expect(dialog).toHaveTextContent('Event (added from the assistant)')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/reminders/p2', expect.objectContaining({ method: 'DELETE' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Study group/ })).not.toBeInTheDocument()
  })

  // Review of PR #176: Google needed signing in again, so the event may still alert.
  it('says so when the deleted one is still in Google Calendar', async () => {
    const fetch = mockCalendar()
    const plain = fetch.getMockImplementation()
    fetch.mockImplementation((url, init = {}) => (init.method === 'DELETE' ? json({ calendar_event_left: true }) : plain(url, init)))
    const user = userEvent.setup()
    render(<MemoryRouter><CalendarPage token="tok" initialDay="2026-12-03" /></MemoryRouter>)
    await user.click(await screen.findByRole('button', { name: /Study group/ }))
    await user.click(within(screen.getByRole('dialog', { name: 'Study group' })).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText(/its event is still in Google Calendar/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Study group/ })).not.toBeInTheDocument()
  })
})
