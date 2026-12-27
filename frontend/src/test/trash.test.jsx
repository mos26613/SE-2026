// The Trash page (User Story 4.1.6, AB#639).
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../config', () => ({ API_URL: 'http://api.test' }))
const signOut = vi.hoisted(() => vi.fn())
vi.mock('../supabase', () => ({ supabase: { auth: { signOut } } }))

import { loadLanguage, setLanguage } from '../i18n'
import TrashPage from '../pages/TrashPage'

const task = (id, title, trashed_at, extra = {}) => ({
  moodle_id: id, title, course_name: 'Algorithms', due_date: '2026-12-30T23:59:00+02:00', status: 'dismissed', trashed_at, ...extra,
})
const TASKS = [
  task('1', 'Moved first', '2026-12-01T10:00:00Z'),
  task('2', 'Moved last', '2026-12-20T10:00:00Z'),
  task('3', 'On the dashboard', null, { status: 'open' }),
]

let patchStatus
function mockServer(tasks = TASKS, listStatus = 200) {
  const fetch = vi.fn((url, { method } = {}) => {
    const status = method === 'PATCH' ? patchStatus : listStatus
    return Promise.resolve({ ok: status < 400, status, json: async () => (method === 'PATCH' ? {} : tasks) })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}
const patches = (fetch) => fetch.mock.calls.filter(([, o]) => o.method === 'PATCH').map(([url, o]) => [url, JSON.parse(o.body)])
const renderPage = () => render(<MemoryRouter><TrashPage token="tok" /></MemoryRouter>)
const row = async (title) => (await screen.findByRole('heading', { name: title })).closest('li')

beforeEach(() => {
  patchStatus = 200
  signOut.mockReset()
})
afterEach(() => {
  setLanguage('en')
  vi.unstubAllGlobals()
})

describe('Trash page', () => {
  it('lists only the tasks in the trash, the last one moved first', async () => {
    mockServer()
    renderPage()
    const list = await screen.findByRole('list', { name: 'Tasks in the trash' })
    expect(within(list).getAllByRole('heading').map((h) => h.textContent)).toEqual(['Moved last', 'Moved first'])
  })

  it('restores a task as an open one, and says so', async () => {
    const fetch = mockServer()
    renderPage()
    await userEvent.click(within(await row('Moved last')).getByRole('button', { name: 'Restore' }))
    expect(patches(fetch)).toEqual([['http://api.test/api/tasks/2', { status: 'open' }]])
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Moved last' })).not.toBeInTheDocument())
    expect(screen.getByText('“Moved last” is back on your dashboard.')).toHaveFocus()
  })

  it('deletes a task only after a confirmation, by hiding it', async () => {
    const fetch = mockServer()
    renderPage()
    const item = await row('Moved first')
    await userEvent.click(within(item).getByRole('button', { name: 'Delete' }))
    expect(within(item).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await userEvent.click(within(item).getByRole('button', { name: 'Cancel' }))
    expect(patches(fetch)).toEqual([])

    await userEvent.click(within(item).getByRole('button', { name: 'Delete' }))
    await userEvent.click(within(item).getByRole('button', { name: 'Delete for good' }))
    expect(patches(fetch)).toEqual([['http://api.test/api/tasks/1', { hidden: true }]])
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Moved first' })).not.toBeInTheDocument())
    expect(screen.getByRole('heading', { name: 'Moved last' })).toBeInTheDocument()
  })

  it('keeps the task and shows the reason when saving fails', async () => {
    mockServer()
    patchStatus = 502
    renderPage()
    const item = await row('Moved last')
    await userEvent.click(within(item).getByRole('button', { name: 'Restore' }))
    expect(await within(item).findByRole('alert')).toHaveTextContent('Could not save. Please try again.')
  })

  it('lists what the AI hid apart, and only offers to restore it (Bug AB#655)', async () => {
    const fetch = mockServer([...TASKS, task('4', 'Wrongly hidden', null, { status: 'open', is_relevant: false })])
    renderPage()
    const hidden = await screen.findByRole('list', { name: 'Tasks hidden by the AI' })
    expect(fetch.mock.calls[0][0]).toBe('http://api.test/api/tasks?include_filtered=true')
    expect(within(hidden).getAllByRole('heading').map((h) => h.textContent)).toEqual(['Wrongly hidden'])
    expect(within(screen.getByRole('list', { name: 'Tasks in the trash' })).getAllByRole('heading')).toHaveLength(2)
    expect(within(hidden).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
    await userEvent.click(within(hidden).getByRole('button', { name: 'Restore' }))
    expect(patches(fetch)).toEqual([['http://api.test/api/tasks/4', { is_relevant: true }]])
    await waitFor(() => expect(screen.queryByText('Hidden by the AI')).not.toBeInTheDocument())
  })

  it('says when the trash is empty', async () => {
    mockServer([TASKS[2]])
    renderPage()
    expect(await screen.findByRole('heading', { name: 'The trash is empty' })).toBeInTheDocument()
  })

  it('offers Retry when the list cannot be read, and signs out when the session has expired', async () => {
    mockServer([], 502)
    const { unmount } = renderPage()
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(signOut).not.toHaveBeenCalled()
    unmount()
    mockServer([], 401)
    renderPage()
    await waitFor(() => expect(signOut).toHaveBeenCalled())
  })

  it('is in Hebrew when the app is', async () => {
    await loadLanguage('he')
    setLanguage('he')
    mockServer()
    renderPage()
    expect(screen.getByRole('heading', { name: 'סל המיחזור' })).toBeInTheDocument()
    expect(within(await row('Moved last')).getByRole('button', { name: 'שחזור' })).toBeInTheDocument()
  })
})
