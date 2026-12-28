// User Story AB#661: the "New from Moodle" notice on the dashboard. The server keeps which tasks are new
// or changed (`unseen`, `unseen_hidden`), so the notice is there whenever the dashboard opens, also after
// an automatic sync, until the student looks at it ("Show all") or closes it (×).
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import { markTasksSeen } from '../api'
import NewFromMoodle from '../components/NewFromMoodle'
import DashboardPage from '../pages/DashboardPage'

beforeEach(() => sessionStorage.clear())
afterEach(() => vi.unstubAllGlobals())

const SUMMARY = { overdue: 0, due_today: 0, due_this_week: 0, as_of: '2026-12-08T12:00:00Z' }
const task = (id, title, extra = {}) => ({
  moodle_id: id, title, course_name: 'Algorithms', due_date: '2026-12-20T21:59:00Z', status: 'open', synced_at: '2026-12-08T09:00:00Z', unseen: null, ...extra,
})
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

// A fake server: GET /api/dashboard from `board()`, POST /api/tasks/seen answers `seenStatus`.
function server(board, { seenStatus = 204, all = () => [] } = {}) {
  const fetchMock = vi.fn(async (url, init) => {
    const u = String(url)
    if (u.endsWith('/api/tasks/seen')) return ok(null, seenStatus)
    if (init?.method === 'PATCH') return ok(task('9', 'Seminar notice', { unseen: 'new' }))
    if (u.includes('include_filtered=true')) return ok(all())
    return ok({ summary: SUMMARY, ...board() })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
const seenCalls = (fetchMock) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/tasks/seen'))
// The notice is loaded after the dashboard (lazy), so it is waited for.
const notice = () => waitFor(() => {
  const box = document.querySelector('.new-from-moodle')
  expect(box).not.toBeNull()
  return box
}, { timeout: 5000 })
const titles = () => within(screen.getByRole('region', { name: 'Tasks' })).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
const renderDashboard = () => render(<MemoryRouter><DashboardPage token="student-token" /></MemoryRouter>)

describe('the notice', () => {
  it('says what is new, and offers Show, or Show all while showing', () => {
    const onShow = vi.fn()
    const onDone = vi.fn()
    const { rerender } = render(<NewFromMoodle added={2} changed={1} hidden={1} onShow={onShow} onDone={onDone} />)
    expect(screen.getByRole('status')).toHaveTextContent('New from Moodle: 2 new tasks · One task changed · One hidden by the AI')
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    expect(onShow).toHaveBeenCalledTimes(1)
    rerender(<NewFromMoodle added={1} changed={0} hidden={0} showing onShow={onShow} onDone={onDone} />)
    expect(screen.getByRole('status')).toHaveTextContent('New from Moodle: One new task')
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onDone).toHaveBeenCalledTimes(2)
  })
})

describe('on the dashboard', () => {
  it('appears when the dashboard opens with new tasks, also when no sync ran from here', async () => {
    server(() => ({ tasks: [task('1', 'Homework 3', { unseen: 'new' }), task('2', 'Homework 4', { unseen: 'changed' }), task('3', 'Lab 1')] }))
    renderDashboard()
    const box = await notice()
    expect(box).toHaveTextContent('One new task · One task changed')
  })

  it('no notice when nothing is new', async () => {
    server(() => ({ tasks: [task('1', 'Homework 3')] }))
    renderDashboard()
    await screen.findByRole('region', { name: 'Tasks' })
    expect(document.querySelector('.new-from-moodle')).toBeNull()
  })

  it('a new task in the trash does not count', async () => {
    server(() => ({ tasks: [task('1', 'Homework 3'), task('2', 'Old', { unseen: 'new', status: 'dismissed', trashed_at: '2026-12-08T09:00:00Z' })] }))
    renderDashboard()
    await screen.findByRole('region', { name: 'Tasks' })
    expect(document.querySelector('.new-from-moodle')).toBeNull()
  })

  it('"Show" lists only the new and changed tasks without the filters; "Show all" goes back and marks them seen', async () => {
    const fetchMock = server(() => ({ tasks: [task('1', 'Homework 3', { unseen: 'changed' }), task('2', 'Homework 4'), task('3', 'Lab 1', { unseen: 'new' })] }))
    renderDashboard()
    await notice()
    expect(titles()).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(titles()).toHaveLength(2))
    expect(titles().join(' ')).toMatch(/Homework 3.*Lab 1|Lab 1.*Homework 3/)
    expect(screen.getByText('2 tasks are new or changed since you last looked')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Filter by deadline' })).not.toBeInTheDocument() // the filters wait
    expect(seenCalls(fetchMock)).toHaveLength(0) // looking is not enough: Show all or ×

    fireEvent.click(screen.getByRole('button', { name: 'Show all' }))
    await waitFor(() => expect(titles()).toHaveLength(3))
    expect(document.querySelector('.new-from-moodle')).toBeNull()
    const [[, init]] = seenCalls(fetchMock)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body).moodle_ids.sort()).toEqual(['1', '3'])
  })

  it('× marks what the notice counted as seen, without showing them', async () => {
    const fetchMock = server(() => ({ tasks: [task('1', 'Homework 3', { unseen: 'new' })], unseen_hidden: ['h'] }))
    renderDashboard()
    expect(await notice()).toHaveTextContent('One new task · One hidden by the AI')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(document.querySelector('.new-from-moodle')).toBeNull())
    expect(JSON.parse(seenCalls(fetchMock)[0][1].body)).toEqual({ moodle_ids: ['1', 'h'] })
  })

  it('if saving fails, the list loads again and the notice comes back', async () => {
    const fetchMock = server(() => ({ tasks: [task('1', 'Homework 3', { unseen: 'new' })] }), { seenStatus: 502 })
    renderDashboard()
    await notice()
    const loads = fetchMock.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(loads + 1))
    await waitFor(() => expect(document.querySelector('.new-from-moodle')).not.toBeNull())
  })

  it('"Show" also lists the new tasks the AI hid, and one restored there joins the list', async () => {
    let restored = false
    server(
      () => ({
        tasks: [task('1', 'Homework 3'), ...(restored ? [task('9', 'Seminar notice', { unseen: 'new' })] : [])],
        hidden_by_ai: restored ? 0 : 1,
        unseen_hidden: restored ? [] : ['9'],
      }),
      { all: () => [task('1', 'Homework 3'), task('9', 'Seminar notice', { unseen: 'new', is_relevant: false })] },
    )
    renderDashboard()
    expect(await notice()).toHaveTextContent('One hidden by the AI')
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    const hidden = await screen.findByRole('list', { name: 'Tasks hidden by the AI' }, { timeout: 5000 })
    expect(screen.queryByText('The new tasks are no longer on your dashboard.')).not.toBeInTheDocument()
    restored = true
    fireEvent.click(within(hidden).getByRole('button', { name: 'Restore' }))
    expect(await screen.findByText('“Seminar notice” is back on your dashboard.')).toBeInTheDocument()
    await waitFor(() => expect(titles()).toEqual(['Seminar notice'])) // Homework 3 is not new
  })
})

describe('markTasksSeen', () => {
  it('sends the ids, and says when the session expired or saving failed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok(null, 204))
    vi.stubGlobal('fetch', fetchMock)
    await markTasksSeen('t', ['a'])
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer t')
    fetchMock.mockResolvedValue(ok(null, 401))
    await expect(markTasksSeen('t', ['a'])).rejects.toMatchObject({ status: 401 })
    fetchMock.mockResolvedValue(ok(null, 502))
    await expect(markTasksSeen('t', ['a'])).rejects.toMatchObject({ status: 502 })
    fetchMock.mockRejectedValue(new TypeError('offline'))
    await expect(markTasksSeen('t', ['a'])).rejects.toMatchObject({ status: 0 })
  })

  it('sends more than 1000 ids in several requests, the server takes 1000 at a time', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok(null, 204))
    vi.stubGlobal('fetch', fetchMock)
    const ids = Array.from({ length: 2001 }, (_, i) => `m${i}`)
    await markTasksSeen('t', ids)
    const sent = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).moodle_ids)
    expect(sent.map((chunk) => chunk.length)).toEqual([1000, 1000, 1])
    expect(sent.flat()).toEqual(ids)
  })
})
