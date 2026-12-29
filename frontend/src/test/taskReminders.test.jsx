// User Story 4.4.5 (AB#668), part 2: reminders set from a task card.
// The student decides: setting, moving, cancelling and deleting a reminder each need a click.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))
import TaskCard from '../components/TaskCard'
import { describeShift, inputValue, suggestedTime } from '../components/TaskReminders'
import { loadLanguage, setLanguage } from '../i18n'

const DAY = 24 * 60 * 60 * 1000
const inDays = (n) => new Date(Date.now() + n * DAY)
const TASK = { moodle_id: 'hw3', title: 'Homework 3', course_name: 'Algorithms', due_date: inDays(5).toISOString(), status: 'open' }
const REMINDER = { id: 'r1', kind: 'reminder', title: 'Homework 3', starts_at: inDays(3).toISOString(), ends_at: null, moodle_id: 'hw3', calendar_added_at: null }
const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body })

/** The reminder API: saving answers with an id, the calendar and delete answer OK. */
function mockApi() {
  const fn = vi.fn((url, init = {}) => {
    if (url.endsWith('/api/reminders') && init.method === 'POST') return json({ ...JSON.parse(init.body), id: 'new-1', created_at: new Date().toISOString() }, 201)
    if (url.endsWith('/calendar')) return json({ id: 'new-1', calendar_added_at: new Date().toISOString() })
    if (init.method === 'DELETE') return Promise.resolve({ ok: true, status: 204, json: async () => null })
    return json([])
  })
  vi.stubGlobal('fetch', fn)
  return fn
}
const calls = (fetch, method, end) => fetch.mock.calls.filter(([url, init]) => (init?.method ?? 'GET') === method && url.endsWith(end))

function renderCard({ task = TASK, items = [], connected = true } = {}) {
  const onSave = vi.fn(async () => {})
  const onChanged = vi.fn()
  render(
    <MemoryRouter>
      <TaskCard
        task={task}
        onSave={onSave}
        calendar={connected ? { connected: true, addedAt: null, onAdd: async () => {} } : { connected: false }}
        reminders={{ items, token: 'tok', onChanged }}
      />
    </MemoryRouter>,
  )
  return { onSave, onChanged, card: screen.getByRole('article', { name: task.title }), user: userEvent.setup() }
}

afterEach(() => {
  vi.unstubAllGlobals()
  setLanguage('en')
})

describe('setting a reminder from the card', () => {
  it('saves it with the task, adds it to Google Calendar, and says so', async () => {
    const fetch = mockApi()
    const { card, user, onChanged } = renderCard()
    await user.click(within(card).getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Set a reminder' }))
    const when = await within(card).findByLabelText('Remind me at')
    expect(when.value).toBe(inputValue(suggestedTime(TASK))) // a day before the deadline
    expect(within(card).getByLabelText('Also add to Google Calendar')).toBeChecked()
    await user.click(within(card).getByRole('button', { name: 'Save reminder' }))

    expect(await within(card).findByText('Added to Google Calendar. Make sure notifications are on in the Google Calendar app.')).toBeInTheDocument()
    const [, init] = calls(fetch, 'POST', '/api/reminders')[0]
    expect(JSON.parse(init.body)).toMatchObject({ kind: 'reminder', title: 'Homework 3', moodle_id: 'hw3' })
    expect(calls(fetch, 'POST', '/api/reminders/new-1/calendar')).toHaveLength(1)
    expect(onChanged).toHaveBeenCalled()
  })

  it('without Google, saves it and says how to get a notification', async () => {
    const fetch = mockApi()
    const { card, user } = renderCard({ connected: false })
    await user.click(within(card).getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Set a reminder' }))
    expect(within(card).queryByLabelText('Also add to Google Calendar')).not.toBeInTheDocument()
    await user.click(await within(card).findByRole('button', { name: 'Save reminder' }))
    expect(await within(card).findByText(/To get a notification, connect a Google calendar\./)).toBeInTheDocument()
    expect(within(card).getByRole('link', { name: 'Connect Google Calendar' })).toHaveAttribute('href', '/calendar?tab=google')
    expect(calls(fetch, 'POST', '/calendar')).toHaveLength(0)
  })

  it('refuses a time that has passed, before asking the server', async () => {
    const fetch = mockApi()
    const { card, user } = renderCard()
    await user.click(within(card).getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Set a reminder' }))
    const when = await within(card).findByLabelText('Remind me at')
    await user.clear(when)
    await user.type(when, inputValue(inDays(-1)))
    await user.click(within(card).getByRole('button', { name: 'Save reminder' }))
    expect(await within(card).findByRole('alert')).toHaveTextContent('This time has already passed. Choose a later one.')
    expect(calls(fetch, 'POST', '/api/reminders')).toHaveLength(0)
  })

  it('lists the task\'s reminders, and deletes one', async () => {
    const fetch = mockApi()
    const { card, user, onChanged } = renderCard({ items: [{ ...REMINDER, calendar_added_at: '2026-12-29T10:00:00Z' }] })
    const list = await within(card).findByRole('list', { name: 'Reminders for this task' })
    expect(list).toHaveTextContent('In Google Calendar')
    await user.click(within(list).getByRole('button', { name: 'Delete reminder' }))
    await waitFor(() => expect(calls(fetch, 'DELETE', '/api/reminders/r1')).toHaveLength(1))
    expect(onChanged).toHaveBeenCalled()
  })
})

describe('finishing or trashing a task with a reminder', () => {
  it('Finished asks to cancel the reminder; cancelling deletes it, then marks the task done', async () => {
    const fetch = mockApi()
    const { card, user, onSave } = renderCard({ items: [REMINDER] })
    await user.click(within(card).getByRole('button', { name: 'Finished' }))
    expect(await within(card).findByText('Well done! Cancel the reminder?')).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
    await user.click(within(card).getByRole('button', { name: 'Cancel the reminder' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ status: 'done' }))
    expect(calls(fetch, 'DELETE', '/api/reminders/r1')).toHaveLength(1)
  })

  it('Finished and Keep it marks the task done and keeps the reminder', async () => {
    const fetch = mockApi()
    const { card, user, onSave } = renderCard({ items: [REMINDER] })
    await user.click(within(card).getByRole('button', { name: 'Finished' }))
    await user.click(await within(card).findByRole('button', { name: 'Keep it' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ status: 'done' }))
    expect(calls(fetch, 'DELETE', '/api/reminders/r1')).toHaveLength(0)
  })

  it('Move to trash asks to delete the reminder too; keeping it still moves the task', async () => {
    const fetch = mockApi()
    const { card, user, onSave } = renderCard({ items: [REMINDER] })
    await user.click(within(card).getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Move to trash' }))
    expect(await within(card).findByText('This task has a reminder. Delete it too?')).toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: 'Keep the reminder' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ status: 'dismissed' }))
    expect(calls(fetch, 'DELETE', '/api/reminders/r1')).toHaveLength(0)
  })

  it('Move to trash and Cancel does nothing', async () => {
    mockApi()
    const { card, user, onSave } = renderCard({ items: [REMINDER] })
    await user.click(within(card).getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Move to trash' }))
    await user.click(await within(card).findByRole('button', { name: 'Cancel' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(within(card).queryByText('This task has a reminder. Delete it too?')).not.toBeInTheDocument()
  })

  it('a task without a reminder is marked done at once, as before', async () => {
    const fetch = mockApi()
    const { card, user, onSave } = renderCard()
    await user.click(within(card).getByRole('button', { name: 'Finished' }))
    expect(onSave).toHaveBeenCalledWith({ status: 'done' })
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('the deadline moved on Moodle', () => {
  const moved = { ...TASK, deadline_change_pending: true, previous_due_date: inDays(3).toISOString() }
  const movedTask = { ...moved, due_date: inDays(5).toISOString() }

  it('offers to move the reminder by as much; moving saves the new one, deletes the old one, and closes the notice', async () => {
    const fetch = mockApi()
    const old = { ...REMINDER, calendar_added_at: '2026-12-29T10:00:00Z' }
    const { card, user, onSave } = renderCard({ task: movedTask, items: [old] })
    expect(within(card).queryByText(/Check your notes/)).not.toBeInTheDocument() // no notes on this task
    expect(await within(card).findByText('The deadline moved 2 days later. Move the reminder too?')).toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: 'Move it by 2 days' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ acknowledge_deadline_change: true }))
    const body = JSON.parse(calls(fetch, 'POST', '/api/reminders')[0][1].body)
    expect(new Date(body.starts_at) - new Date(old.starts_at)).toBe(2 * DAY)
    expect(body.moodle_id).toBe('hw3')
    expect(calls(fetch, 'POST', '/api/reminders/new-1/calendar')).toHaveLength(1) // it was in the calendar
    expect(calls(fetch, 'DELETE', '/api/reminders/r1')).toHaveLength(1)
    // New first, then the old one deleted.
    const order = fetch.mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`)
    expect(order.findIndex((c) => c.startsWith('POST') && c.endsWith('/api/reminders')))
      .toBeLessThan(order.findIndex((c) => c.startsWith('DELETE')))
  })

  it('Keep it leaves the reminder; on a task with notes, "Got it" is still the student\'s', async () => {
    const fetch = mockApi()
    const { card, user, onSave } = renderCard({ task: { ...movedTask, notes: 'Plan' }, items: [REMINDER] })
    await user.click(await within(card).findByRole('button', { name: 'Keep it' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(within(card).getByText(/Check your notes/)).toBeInTheDocument()
    expect(within(card).queryByText(/Move the reminder too/)).not.toBeInTheDocument()
  })

  it('Choose another time moves it to the time the student picks', async () => {
    const fetch = mockApi()
    const { card, user } = renderCard({ task: movedTask, items: [REMINDER] })
    await user.click(await within(card).findByRole('button', { name: 'Choose another time' }))
    const when = within(card).getByLabelText('New time for the reminder')
    await user.clear(when)
    await user.type(when, inputValue(inDays(4)))
    await user.click(within(card).getByRole('button', { name: 'Save reminder' }))
    await waitFor(() => expect(calls(fetch, 'DELETE', '/api/reminders/r1')).toHaveLength(1))
    const body = JSON.parse(calls(fetch, 'POST', '/api/reminders')[0][1].body)
    expect(Math.abs(new Date(body.starts_at) - inDays(4))).toBeLessThan(60 * 1000)
  })
})

describe('helpers and Hebrew', () => {
  it('describes how far the deadline moved', () => {
    expect(describeShift(2 * DAY)).toBe('2 days')
    expect(describeShift(-DAY)).toBe('one day')
    expect(describeShift(5 * 60 * 60 * 1000)).toBe('5 hours')
  })

  it('suggests an hour from now when a day before the deadline has passed', () => {
    const now = new Date('2026-12-29T10:07:00Z')
    expect(suggestedTime({ due_date: '2026-12-29T20:00:00Z' }, now).toISOString()).toBe('2026-12-29T11:15:00.000Z')
    expect(suggestedTime({ due_date: '2027-01-05T20:00:00Z' }, now).toISOString()).toBe('2027-01-04T20:00:00.000Z')
    expect(suggestedTime({ due_date: null }, now).toISOString()).toBe('2026-12-29T11:15:00.000Z')
  })

  it('asks in Hebrew, without gender', async () => {
    await loadLanguage('he')
    setLanguage('he')
    mockApi()
    const { card, user } = renderCard({ items: [REMINDER] })
    await user.click(within(card).getAllByRole('button').find((b) => b.textContent.includes('סיימתי')))
    expect(await within(card).findByText('כל הכבוד! לבטל את התזכורת?')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'לבטל את התזכורת' })).toBeInTheDocument()
  })
})

describe('on the dashboard', () => {
  it('the reminders come with GET /api/dashboard: one request, and each card shows its own', async () => {
    const { default: DashboardPage } = await import('../pages/DashboardPage')
    const other = { ...TASK, moodle_id: 'lab', title: 'Lab report' }
    const fetch = vi.fn((url) => (url.endsWith('/api/dashboard')
      ? json({
          tasks: [TASK, other], summary: { overdue: 0, due_today: 0, due_this_week: 2, as_of: new Date().toISOString() },
          calendar: { connected: false, in_calendar: {} },
          task_reminders: [REMINDER, { ...REMINDER, id: 'past', starts_at: inDays(-1).toISOString() }],
        })
      : json([])))
    vi.stubGlobal('fetch', fetch)
    render(<MemoryRouter><DashboardPage token="tok" /></MemoryRouter>)
    const hw = await screen.findByRole('article', { name: 'Homework 3' })
    const list = await within(hw).findByRole('list', { name: 'Reminders for this task' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(1) // the past one is not shown
    expect(within(screen.getByRole('article', { name: 'Lab report' })).queryByRole('list', { name: 'Reminders for this task' })).not.toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
