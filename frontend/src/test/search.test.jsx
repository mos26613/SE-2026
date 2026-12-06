// User Story 4.3.1 (AB#27): search the tasks with free text, from the dashboard.
// Tasks AB#76 (search box with debounce) and AB#77 (marking the matches); edge cases from AB#78.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import DashboardPage from '../pages/DashboardPage'
import SearchBar, { SEARCH_DELAY_MS } from '../components/SearchBar'

const TASKS = [
  { moodle_id: 'hw3', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-10T23:59:00+02:00', status: 'open', description: 'Dynamic programming' },
  { moodle_id: 'exam', title: 'הבחינה בסוף הסמסטר', course_name: 'מבני נתונים', due_date: '2027-01-15T09:00:00+02:00', status: 'open' },
  { moodle_id: 'lab', title: 'Lab report', course_name: 'Physics', due_date: null, status: 'open', description: 'Includes the graphs from week 3' },
]
const SUMMARY = { overdue: 0, due_today: 0, due_this_week: 1, as_of: '2026-12-06T12:00:00+02:00' }

const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body })

/**
 * fetch stand-in: GET /api/dashboard answers with TASKS; GET /api/tasks/search answers with
 * `searchAnswer(query, init)` (a promise of a response). Every search call is recorded.
 */
function mockApi(searchAnswer) {
  const searches = []
  const fn = vi.fn((url, init) => {
    if (url.endsWith('/api/dashboard')) return ok({ tasks: TASKS, summary: SUMMARY })
    const q = new URL(url).searchParams.get('q')
    searches.push({ q, init })
    return searchAnswer(q, init)
  })
  vi.stubGlobal('fetch', fn)
  return { fn, searches }
}

// The server's answer: the tasks whose title, course or description contain the text (like the backend).
function serverSearch(q) {
  const word = q.toLowerCase()
  return ok(TASKS.filter((t) => [t.title, t.course_name, t.description].join(' ').toLowerCase().includes(word)))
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

async function openDashboard() {
  renderDashboard()
  await screen.findByText('Homework 3')
  return screen.getByRole('searchbox', { name: 'Search tasks' })
}

function type(box, text) {
  fireEvent.change(box, { target: { value: text } })
}

// Lets the debounce timer run out and the answers arrive.
async function wait(ms = SEARCH_DELAY_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.clearAllMocks()
  sessionStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Search box (debounce)', () => {
  it('searches once, 250 ms after the last key press, not on every key', async () => {
    const onSearch = vi.fn()
    render(<SearchBar onSearch={onSearch} />)
    onSearch.mockClear() // the empty box on mount
    const box = screen.getByRole('searchbox', { name: 'Search tasks' })

    for (const text of ['h', 'ho', 'hom', 'home']) {
      type(box, text)
      await wait(100) // the student keeps typing
    }
    expect(onSearch).not.toHaveBeenCalled()

    await wait(SEARCH_DELAY_MS)
    expect(onSearch).toHaveBeenCalledTimes(1)
    expect(onSearch).toHaveBeenCalledWith('home')
  })

  it('clears at once with the × button or Escape, and gives the focus back to the box', async () => {
    const onSearch = vi.fn()
    render(<SearchBar onSearch={onSearch} />)
    const box = screen.getByRole('searchbox', { name: 'Search tasks' })
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument()

    type(box, 'exam')
    await wait()
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    await wait(0)
    expect(box).toHaveValue('')
    expect(box).toHaveFocus()
    expect(onSearch).toHaveBeenLastCalledWith('')

    type(box, 'lab')
    await wait()
    fireEvent.keyDown(box, { key: 'Escape' })
    await wait(0)
    expect(box).toHaveValue('')
    expect(onSearch).toHaveBeenLastCalledWith('')
  })

  it('does not accept more than 100 characters', () => {
    render(<SearchBar onSearch={() => {}} />)
    expect(screen.getByRole('searchbox', { name: 'Search tasks' })).toHaveAttribute('maxLength', '100')
  })
})

describe('Searching from the dashboard', () => {
  it('shows the matching tasks with the searched word marked, then the whole list again when cleared', async () => {
    const { searches } = mockApi(serverSearch)
    const box = await openDashboard()

    type(box, 'home')
    await wait()

    expect(searches).toHaveLength(1)
    expect(searches[0].q).toBe('home')
    expect(searches[0].init.headers).toEqual({ Authorization: 'Bearer student-token' })
    const results = screen.getByRole('list', { name: 'Matching tasks' })
    expect(within(results).getAllByRole('article')).toHaveLength(1)
    expect(within(results).getByText('Home', { selector: 'mark' })).toBeInTheDocument()
    expect(screen.getByText(/1 task matches/)).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: /Later/ })).not.toBeInTheDocument() // the sections are hidden

    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    await wait(0)
    expect(screen.queryByRole('list', { name: 'Matching tasks' })).not.toBeInTheDocument()
    expect(screen.getByText('Lab report')).toBeInTheDocument() // the whole list is back
    expect(searches).toHaveLength(1) // clearing does not search
  })

  it('finds a Hebrew title by part of a word and marks it', async () => {
    mockApi(serverSearch)
    const box = await openDashboard()

    type(box, 'בחינה')
    await wait()

    const results = screen.getByRole('list', { name: 'Matching tasks' })
    expect(within(results).getByText('בחינה', { selector: 'mark' })).toBeInTheDocument()
  })

  it('shows why a task was found when the word is only in its description', async () => {
    mockApi(serverSearch)
    const box = await openDashboard()

    type(box, 'graphs')
    await wait()

    const card = within(screen.getByRole('list', { name: 'Matching tasks' })).getByRole('article', { name: 'Lab report' })
    expect(within(card).getByText(/Found in the description/)).toBeInTheDocument()
    expect(within(card).getByText('graphs', { selector: 'mark' })).toBeInTheDocument()
  })

  it('says so when nothing matches', async () => {
    mockApi(() => ok([]))
    const box = await openDashboard()

    type(box, 'chemistry')
    await wait()

    expect(screen.getByRole('heading', { name: 'No tasks found' })).toBeInTheDocument()
    expect(screen.getByText(/Nothing matches “chemistry”/)).toBeInTheDocument()
  })

  it('sends no request for a text of only special characters, and finds nothing', async () => {
    const { searches } = mockApi(serverSearch)
    const box = await openDashboard()

    type(box, '%_*')
    await wait()

    expect(searches).toHaveLength(0)
    expect(screen.getByRole('heading', { name: 'No tasks found' })).toBeInTheDocument()
  })

  it('sends the text URL-encoded', async () => {
    const { fn } = mockApi(() => ok([]))
    const box = await openDashboard()

    type(box, 'a&b=c #1')
    await wait()

    expect(fn).toHaveBeenCalledWith('http://api.test/api/tasks/search?q=a%26b%3Dc%20%231', expect.anything())
  })

  it('cancels the request of the previous text, so an older answer never replaces the newer one', async () => {
    const pending = {}
    const { searches } = mockApi((q) => new Promise((resolve) => { pending[q] = resolve }))
    const box = await openDashboard()

    type(box, 'lab')
    await wait()
    type(box, 'home')
    await wait()

    expect(searches.map((s) => s.q)).toEqual(['lab', 'home'])
    expect(searches[0].init.signal.aborted).toBe(true) // "lab" was cancelled
    expect(searches[1].init.signal.aborted).toBe(false)

    // The answers arrive in the wrong order: "home" first, then the old "lab".
    await act(async () => {
      pending.home(await ok([TASKS[0]]))
      pending.lab(await ok([TASKS[2]]))
    })

    const results = screen.getByRole('list', { name: 'Matching tasks' })
    expect(within(results).getByRole('article', { name: 'Homework 3' })).toBeInTheDocument()
    expect(within(results).queryByRole('article', { name: 'Lab report' })).not.toBeInTheDocument()
  })

  it('shows an error when the search fails, and keeps the box', async () => {
    mockApi(() => Promise.resolve({ ok: false, status: 502, json: async () => ({}) }))
    const box = await openDashboard()

    type(box, 'home')
    await wait()

    expect(screen.getByRole('alert')).toHaveTextContent('Could not search your tasks. Please try again.')
    expect(box).toHaveValue('home')
  })

  it('signs out when the session expired during a search', async () => {
    mockApi(() => Promise.resolve({ ok: false, status: 401, json: async () => ({}) }))
    const box = await openDashboard()

    type(box, 'home')
    await wait()

    expect(await screen.findByText('Login page')).toBeInTheDocument()
  })

  it('has no search box when there are no tasks yet', async () => {
    vi.stubGlobal('fetch', vi.fn(() => ok({ tasks: [], summary: SUMMARY })))
    renderDashboard()
    await screen.findByText('No tasks yet')
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  })
})
