// User Story 4.4.3 (AB#454): export many deadlines to Google Calendar at once.
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import { runExport, summarize, upcomingTasks, wait } from '../calendar/bulkExport'
import BulkExportPage from '../pages/BulkExportPage'
import GoogleCalendarPage from '../pages/GoogleCalendarPage'
import { supabase } from '../supabase'

const task = (id, courseId, courseName, extra = {}) => ({
  moodle_id: id,
  title: `Task ${id}`,
  course_name: courseName,
  moodle_course_id: courseId,
  due_date: `2099-01-0${id}T20:00:00Z`,
  is_relevant: true,
  status: 'open',
  ...extra,
})
const ALGEBRA = [task('1', 10, 'אלגברה'), task('3', 10, 'אלגברה')]
const PHYSICS = [task('2', 20, 'Physics'), task('4', 20, 'Physics')]
const TASKS = [...ALGEBRA, ...PHYSICS]

// The API. `server.answers[id]` are the export's answers for a task, in order ('created' when there are
// none); with `server.hold` an export waits for `release()`.
let server

function deferred() {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}

const respond = (status, body, headers = {}) => ({
  ok: status < 400, status, json: async () => body, headers: new Headers(headers),
})

beforeEach(() => {
  server = {
    connected: true, tasks: TASKS, inCalendar: [], loadStatus: 200,
    answers: {}, hold: false, held: [], exported: [], tokens: [], loads: 0, active: 0, mostActive: 0,
  }
  server.release = async () => {
    await act(async () => server.held.shift().resolve())
  }
  vi.stubGlobal('fetch', vi.fn(async (url, options = {}) => {
    const { pathname } = new URL(url)
    if (pathname === '/api/google/status') return respond(server.loadStatus, { connected: server.connected, available: true })
    if (options.method !== 'POST' && pathname === '/api/tasks') {
      server.loads += 1
      return respond(200, server.tasks)
    }
    if (options.method !== 'POST') return respond(200, server.inCalendar)
    const id = JSON.parse(options.body).moodle_id
    server.exported.push(id)
    server.tokens.push(options.headers.Authorization)
    server.active += 1
    server.mostActive = Math.max(server.mostActive, server.active)
    if (server.hold) {
      const gate = deferred()
      server.held.push(gate)
      await gate.promise
    } else await Promise.resolve()
    server.active -= 1
    const answer = server.answers[id]?.shift() ?? 'created'
    if (answer instanceof Error) throw answer
    if (typeof answer === 'string') return respond(200, { moodle_id: id, status: answer })
    return respond(answer.status, { detail: answer.detail }, answer.headers)
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const ui = (props = {}) => (
  <MemoryRouter initialEntries={['/google/export']}>
    <Routes>
      <Route path="/google/export" element={<BulkExportPage token="student-token" {...props} />} />
      <Route path="/google" element={<p>Google page</p>} />
      <Route path="/login" element={<p>Sign-in page</p>} />
    </Routes>
  </MemoryRouter>
)

const list = () => screen.findByRole('list', { name: 'Upcoming deadlines' })
const box = (id) => screen.getByRole('checkbox', { name: new RegExp(`Task ${id}`) })
const selectAll = () => screen.getByRole('checkbox', { name: /Select all/ })
const exportButton = () => screen.getByRole('button', { name: /^Export \d+ deadline/ })
const summary = () => screen.findByRole('region', { name: 'Export summary' })
const click = (element) => userEvent.click(element)
const filterBy = (name) => userEvent.selectOptions(screen.getByLabelText('Course'), screen.getByRole('option', { name }))

async function open(props) {
  const view = render(ui(props))
  await list()
  return view
}

async function exportAll(props) {
  const view = await open(props)
  await click(selectAll())
  await click(exportButton())
  return view
}

describe('choosing (AB#455)', () => {
  it('lists the deadlines by date with nothing selected, and nothing to export yet', async () => {
    server.inCalendar = [{ moodle_id: '3', exported_at: '2026-12-01T00:00:00Z' }]
    await open()
    const rows = within(await list()).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent.match(/Task \d/)[0])).toEqual(['Task 1', 'Task 2', 'Task 3', 'Task 4'])
    expect(rows.map((r) => r.textContent.includes('In calendar'))).toEqual([false, false, true, false])
    for (const checkbox of screen.getAllByRole('checkbox')) expect(checkbox).not.toBeChecked()
    expect(exportButton()).toBeDisabled()
  })

  it('exports only the selected ones', async () => {
    await open()
    await click(box(2))
    await click(box(4))
    await click(box(4))
    expect(exportButton()).toHaveTextContent('Export 1 deadline')
    await click(exportButton())
    await summary()
    expect(server.exported).toEqual(['2'])
  })

  it('with a course filter, "Select all" selects only the tasks that are shown', async () => {
    await open()
    await filterBy('Physics (2)')
    expect(screen.queryByText('Task 1')).not.toBeInTheDocument()
    await click(selectAll())
    expect(exportButton()).toHaveTextContent('Export 2 deadlines')

    await filterBy('All courses')
    expect([1, 2, 3, 4].map((id) => box(id).checked)).toEqual([false, true, false, true])
    expect(selectAll()).not.toBeChecked()

    await filterBy('Physics (2)')
    await click(exportButton())
    await summary()
    expect(server.exported).toEqual(['2', '4'])
  })

  it('clearing "Select all" in a course leaves the other courses selected, and says so', async () => {
    await open()
    await click(selectAll())
    await filterBy('Physics (2)')
    expect(screen.getByText('Including 2 you selected in other courses.')).toBeInTheDocument()
    await click(selectAll())
    expect(exportButton()).toHaveTextContent('Export 2 deadlines')
    await click(exportButton())
    await summary()
    expect(server.exported).toEqual(['1', '3'])
  })

  it('leaves out what is past, done, removed, not relevant or without a date', () => {
    const tasks = [
      task('1', 1, 'A'),
      task('2', 1, 'A', { due_date: '2020-01-01T00:00:00Z' }),
      task('3', 1, 'A', { status: 'done' }),
      task('4', 1, 'A', { is_relevant: false }),
      task('5', 1, 'A', { due_date: null }),
      task('6', 1, 'A', { status: 'dismissed' }), // removed by the student (Bug AB#597)
    ]
    expect(upcomingTasks(tasks).map((t) => t.moodle_id)).toEqual(['1'])
  })

  it('says when there is nothing to export', async () => {
    server.tasks = []
    render(ui())
    expect(await screen.findByText('You have no upcoming deadlines to export.')).toBeInTheDocument()
  })

  it('sends a student without Google to connect it', async () => {
    server.connected = false
    render(ui())
    await click(await screen.findByRole('link', { name: 'Connect Google Calendar' }))
    expect(screen.getByText('Google page')).toBeInTheDocument()
  })

  it('can load again after an error', async () => {
    server.loadStatus = 500
    render(ui())
    await screen.findByRole('alert')
    server.loadStatus = 200
    await click(screen.getByRole('button', { name: 'Retry' }))
    expect(await list()).toBeInTheDocument()
  })

  it('goes to the sign-in page when the login has ended', async () => {
    server.loadStatus = 401
    render(ui())
    expect(await screen.findByText('Sign-in page')).toBeInTheDocument()
    expect(supabase.auth.signOut).toHaveBeenCalled()
  })

  it('is linked from the Google page', async () => {
    render(<MemoryRouter><GoogleCalendarPage token="t" /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'Export deadlines' })).toHaveAttribute('href', '/google/export')
    await screen.findByRole('button', { name: /Disconnect/ })
  })
})

describe('exporting (AB#456)', () => {
  it('sends one at a time, in order, and shows the progress', async () => {
    server.hold = true
    await exportAll()
    const bar = () => screen.getByRole('progressbar')
    expect(server.exported).toEqual(['1'])
    expect(bar()).toHaveAttribute('value', '0')
    expect(bar()).toHaveAttribute('max', '4')

    await server.release()
    await waitFor(() => expect(server.exported).toEqual(['1', '2']))
    expect(screen.getByRole('status')).toHaveTextContent('Exported 1 of 4 deadlines')
    expect(bar()).toHaveAttribute('value', '1')

    for (let i = 0; i < 3; i += 1) {
      await waitFor(() => expect(server.held).toHaveLength(1))
      await server.release()
    }
    expect(await summary()).toHaveTextContent('4 deadlines of 4 exported: 4 added, 0 updated.')
    expect(server.exported).toEqual(['1', '2', '3', '4'])
    expect(server.mostActive).toBe(1)
  })

  it('stopping in the middle counts the one being sent, and sends no more', async () => {
    server.hold = true
    server.answers = { 1: ['updated'] }
    await exportAll()
    await server.release()
    await waitFor(() => expect(server.exported).toEqual(['1', '2']))
    await click(screen.getByRole('button', { name: 'Stop' }))
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled()
    expect(screen.queryByRole('region', { name: 'Export summary' })).not.toBeInTheDocument()
    await server.release() // Task 2 was on its way

    const result = await summary()
    expect(result).toHaveTextContent('Export stopped')
    expect(result).toHaveTextContent('2 deadlines of 4 exported: 1 added, 1 updated.')
    expect(result).toHaveTextContent('2 not exported.')
    expect(result).not.toHaveTextContent('failed')
    const left = within(result).getByRole('list', { name: 'Not exported', hidden: true })
    expect(left).toHaveTextContent('Task 3Task 4')
    expect(left).not.toHaveTextContent('Task 2')
    expect(server.exported).toEqual(['1', '2'])
  })

  it('stopping while the one being sent fails counts it as failed', async () => {
    server.hold = true
    server.answers = { 1: [{ status: 502, detail: 'Google error' }] }
    await exportAll()
    await click(screen.getByRole('button', { name: 'Stop' }))
    await server.release()
    const result = await summary()
    expect(result).toHaveTextContent('0 deadlines of 4 exported')
    expect(result).toHaveTextContent('1 failed.')
    expect(result).toHaveTextContent('3 not exported.')
  })

  it('after a stop, exports the rest without sending the first ones again', async () => {
    server.hold = true
    await exportAll()
    await click(screen.getByRole('button', { name: 'Stop' }))
    await server.release()
    await summary()
    server.hold = false
    await click(screen.getByRole('button', { name: 'Export the rest (3)' }))
    await waitFor(async () => expect(await summary()).toHaveTextContent('4 deadlines of 4 exported'))
    expect(server.exported).toEqual(['1', '2', '3', '4'])
    expect(await summary()).toHaveTextContent('Export finished')
  })

  it('waits as long as the server asks when there are too many, then goes on with the same task', async () => {
    server.answers = { 2: [{ status: 429, headers: { 'Retry-After': '7' } }] }
    const gate = deferred()
    const waitFor_ = vi.fn(() => gate.promise)
    await exportAll({ waitFor: waitFor_ })
    expect(await screen.findByText(/Going on by itself in about 7 seconds/)).toBeInTheDocument()
    expect(waitFor_.mock.calls[0][0]).toBe(7000)
    await act(async () => gate.resolve())
    expect(await summary()).toHaveTextContent('4 deadlines of 4 exported')
    expect(server.exported).toEqual(['1', '2', '2', '3', '4'])
  })

  it('can be stopped at once while waiting', async () => {
    server.answers = { 2: [{ status: 429, headers: { 'Retry-After': '60' } }] }
    await exportAll()
    await screen.findByText(/Going on by itself/)
    await click(screen.getByRole('button', { name: 'Stop' }))
    const result = await summary()
    expect(result).toHaveTextContent('1 deadline of 4 exported')
    expect(result).toHaveTextContent('3 not exported.')
  })

  it('gives up on a task after waiting several times', async () => {
    const error = Object.assign(new Error('Too many'), { status: 429 })
    const results = []
    const waitFor_ = vi.fn().mockResolvedValue()
    const ended = await runExport({
      tasks: [TASKS[0]],
      exportOne: () => Promise.reject(error),
      onResult: (_, r) => results.push(r),
      signal: new AbortController().signal,
      waitFor: waitFor_,
    })
    expect(ended).toBe('finished')
    expect(results).toEqual([{ status: 'failed', message: 'Too many' }])
    expect(waitFor_.mock.calls.map((c) => c[0])).toEqual(Array(5).fill(10000))
  })

  it('a wait ends when it is stopped, also before it began', async () => {
    const controller = new AbortController()
    const waiting = wait(60000, controller.signal)
    controller.abort()
    await waiting
    await wait(60000, controller.signal)
  })

  it('ends when Google needs permission again, without trying the others', async () => {
    server.answers = { 2: [{ status: 409, detail: 'Connect Google again.' }] }
    await exportAll()
    const result = await summary()
    expect(result).toHaveTextContent('Google needs your permission again')
    expect(result).toHaveTextContent('1 deadline of 4 exported')
    expect(result).toHaveTextContent('1 failed.')
    expect(result).toHaveTextContent('2 not exported.')
    expect(within(result).getByRole('link', { name: 'Connect Google Calendar' })).toHaveAttribute('href', '/google')
    expect(server.exported).toEqual(['1', '2'])
  })

  it('goes to the sign-in page when the login ends in the middle', async () => {
    server.answers = { 2: [{ status: 401 }] }
    await exportAll()
    expect(await screen.findByText('Sign-in page')).toBeInTheDocument()
    expect(server.exported).toEqual(['1', '2'])
  })

  it('goes on with a new login token, without loading the page again', async () => {
    server.hold = true
    const view = await exportAll()
    view.rerender(ui({ token: 'new-token' }))
    await server.release()
    await waitFor(() => expect(server.tokens).toEqual(['Bearer student-token', 'Bearer new-token']))
    expect(server.loads).toBe(1)
  })

  it('leaving the page stops it', async () => {
    server.hold = true
    const view = await exportAll()
    view.unmount()
    await server.release()
    expect(server.exported).toEqual(['1'])
  })

  it('works in StrictMode too', async () => {
    render(<StrictMode>{ui()}</StrictMode>)
    await list()
    await click(selectAll())
    await click(exportButton())
    expect(await summary()).toHaveTextContent('4 deadlines of 4 exported')
    expect(server.exported).toEqual(['1', '2', '3', '4'])
  })
})

describe('summary (AB#457)', () => {
  it('goes on after a failure, says why, and tries only the failed again', async () => {
    server.answers = { 2: [{ status: 503, detail: 'Google Calendar is busy.' }], 3: [new TypeError('offline')] }
    await exportAll()
    let result = await summary()
    expect(result).toHaveTextContent('2 deadlines of 4 exported: 2 added, 0 updated.')
    expect(result).toHaveTextContent('2 failed.')
    const failed = within(result).getByRole('list', { name: 'Failed' })
    expect(failed).toHaveTextContent('Task 2: Google Calendar is busy.')
    expect(failed).toHaveTextContent('Task 3')

    await click(screen.getByRole('button', { name: 'Try the failed again (2)' }))
    await waitFor(() => expect(server.exported).toEqual(['1', '2', '3', '4', '2', '3']))
    result = await summary()
    expect(result).toHaveTextContent('4 deadlines of 4 exported: 4 added, 0 updated.')
    expect(result).not.toHaveTextContent('failed')
  })

  it('a deadline already in the calendar is counted as updated, not added', async () => {
    server.answers = { 1: ['updated'], 2: ['updated'] }
    await exportAll()
    expect(await summary()).toHaveTextContent('4 deadlines of 4 exported: 2 added, 2 updated.')
  })

  it('going back to choose shows what is now in the calendar, with nothing selected', async () => {
    server.answers = { 2: [{ status: 502, detail: 'Google error' }] }
    await exportAll()
    await summary()
    await click(screen.getByRole('button', { name: 'Choose other deadlines' }))
    expect([1, 2, 3, 4].map((id) => box(id).closest('li').textContent.includes('In calendar'))).toEqual([true, false, true, true])
    expect(exportButton()).toBeDisabled()
  })

  it('puts every chosen task in exactly one place', () => {
    const result = summarize(TASKS, { 1: { status: 'created' }, 2: { status: 'failed', message: 'x' } })
    expect(Object.values(result).flat()).toHaveLength(TASKS.length)
    expect(result.left.map((t) => t.moodle_id)).toEqual(['3', '4'])
  })
})
