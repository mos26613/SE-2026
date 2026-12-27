// User Story 4.2.2 (AB#24, Tasks 63, 64 and 66): filter the dashboard by deadline range.
// Acceptance criterion: filters can be combined and are kept in the URL.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import DashboardPage from '../pages/DashboardPage'
import { SEARCH_DELAY_MS } from '../components/SearchBar'
import DeadlineFilter from '../components/DeadlineFilter'

// "Now" is Wednesday 9 December 2026, 10:00 in Israel. This week = the next 7 days, until 16 December 10:00.
const NOW = new Date('2026-12-09T10:00:00+02:00')
const TASKS = [
  { moodle_id: 'today', title: 'Quiz today', course_name: 'Calculus', due_date: '2026-12-09T23:59:00+02:00', status: 'open' },
  { moodle_id: 'week', title: 'Homework this week', course_name: 'Algorithms', due_date: '2026-12-12T23:59:00+02:00', status: 'open' },
  { moodle_id: 'month', title: 'Homework this month', course_name: 'Algorithms', due_date: '2026-12-28T23:59:00+02:00', status: 'open' },
  { moodle_id: 'january', title: 'Final project', course_name: 'Physics', due_date: '2027-01-20T23:59:00+02:00', status: 'open' },
  { moodle_id: 'none', title: 'Reading list', course_name: 'Physics', due_date: null, status: 'open' },
]
const SUMMARY = { overdue: 0, due_today: 1, due_this_week: 2, as_of: '2026-12-09T10:00:00+02:00' }
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body })

function mockApi() {
  const fn = vi.fn((url) => {
    if (url.endsWith('/api/dashboard')) return ok({ tasks: TASKS, summary: SUMMARY })
    // The search: every task whose title contains the text, like the backend.
    const q = new URL(url).searchParams.get('q').toLowerCase()
    return ok(TASKS.filter((t) => t.title.toLowerCase().includes(q)))
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

// Shows the address bar, so the tests can read the URL.
function Address() {
  const location = useLocation()
  return <output data-testid="address">{location.pathname + location.search}</output>
}

function renderDashboard(url = '/') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/" element={<DashboardPage token="student-token" />} />
        <Route path="/login" element={<p>Login page</p>} />
      </Routes>
      <Address />
    </MemoryRouter>,
  )
}

const address = () => screen.getByTestId('address').textContent
const shownTitles = () => within(screen.getByRole('region', { name: 'Tasks' })).getAllByRole('article')
  .map((card) => within(card).getByRole('heading').textContent)
const rangeButton = (name) => within(screen.getByRole('group', { name: 'Filter by deadline' })).getByRole('button', { name })

async function open(url) {
  renderDashboard(url)
  await screen.findByRole('group', { name: 'Filter by deadline' })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  sessionStorage.clear()
  mockApi()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Deadline filter bar (Task 63)', () => {
  it('shows every range, with All chosen and every task shown at first', async () => {
    await open('/')
    for (const name of ['All', 'Today', 'This week', 'This month', 'Custom']) expect(rangeButton(name)).toBeInTheDocument()
    expect(rangeButton('All')).toHaveAttribute('aria-pressed', 'true')
    expect(shownTitles()).toHaveLength(5)
    expect(screen.getByText('5 tasks from 3 courses')).toBeInTheDocument()
  })

  it('Today, This week and This month show only the tasks due in that range', async () => {
    await open('/')
    fireEvent.click(rangeButton('Today'))
    expect(shownTitles()).toEqual(['Quiz today'])
    expect(rangeButton('Today')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('1 of 5 tasks due today, from 1 course')).toBeInTheDocument()

    fireEvent.click(rangeButton('This week'))
    expect(shownTitles()).toEqual(['Quiz today', 'Homework this week'])

    fireEvent.click(rangeButton('This month'))
    expect(shownTitles()).toEqual(['Quiz today', 'Homework this week', 'Homework this month'])

    fireEvent.click(rangeButton('All'))
    expect(shownTitles()).toHaveLength(5)
  })

  it('Custom shows From and To; the tasks in between are shown, both days included', async () => {
    await open('/')
    fireEvent.click(rangeButton('Custom'))
    expect(shownTitles()).toHaveLength(5) // no days yet: nothing is filtered
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-12' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2027-01-20' } })
    expect(shownTitles()).toEqual(['Homework this week', 'Homework this month', 'Final project'])
    expect(screen.getByText('3 of 5 tasks due 12/12/2026 – 20/1/2027, from 2 courses')).toBeInTheDocument()
  })

  it('a range with no tasks says so and offers to show them all', async () => {
    await open('/?due=custom&from=2027-03-01&to=2027-03-31')
    expect(screen.getByRole('heading', { name: 'No tasks due 1/3/2027 – 31/3/2027' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show all tasks' }))
    expect(shownTitles()).toHaveLength(5)
    expect(address()).toBe('/')
  })

  it('the summary widgets keep counting every task', async () => {
    await open('/?due=today')
    expect(screen.getByText('1 of 5 tasks due today, from 1 course')).toBeInTheDocument()
    const widgets = screen.getByRole('region', { name: /summary/i })
    expect(within(widgets).getByText('2')).toBeInTheDocument() // due this week, from the server
  })
})

describe('Kept in the URL (Task 64)', () => {
  it('choosing a range writes it to the URL', async () => {
    await open('/')
    fireEvent.click(rangeButton('This week'))
    expect(address()).toBe('/?due=week')
    fireEvent.click(rangeButton('Custom'))
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-15' } })
    expect(address()).toBe('/?due=custom&from=2026-12-01&to=2026-12-15')
    fireEvent.click(rangeButton('All'))
    expect(address()).toBe('/')
  })

  it('opening a URL with a filter shows the filtered view (a reload, or a shared link)', async () => {
    await open('/?due=month')
    expect(rangeButton('This month')).toHaveAttribute('aria-pressed', 'true')
    expect(shownTitles()).toEqual(['Quiz today', 'Homework this week', 'Homework this month'])
  })

  it('a custom range from the URL fills the date fields', async () => {
    await open('/?due=custom&from=2026-12-10&to=2026-12-31')
    expect(screen.getByLabelText('From')).toHaveValue('2026-12-10')
    expect(screen.getByLabelText('To')).toHaveValue('2026-12-31')
    expect(shownTitles()).toEqual(['Homework this week', 'Homework this month'])
  })

  it('a URL with an unknown or broken filter shows everything instead of failing', async () => {
    await open('/?due=someday&from=2026-02-30')
    expect(rangeButton('All')).toHaveAttribute('aria-pressed', 'true')
    expect(shownTitles()).toHaveLength(5)
  })
})

describe('Combined with the search box (Task 66)', () => {
  async function search(text) {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    vi.setSystemTime(NOW)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search tasks' }), { target: { value: text } })
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DELAY_MS)
    })
  }

  it('the search results are filtered by the chosen range too', async () => {
    await open('/?due=week')
    await search('homework')
    const results = await screen.findByRole('list', { name: 'Matching tasks' })
    expect(within(results).getAllByRole('article').map((c) => within(c).getByRole('heading').textContent)).toEqual([
      'Homework this week',
    ])
    expect(screen.getByText(/1 task matches/)).toHaveTextContent('1 task matches “homework” due in the next 7 days')
  })

  it('when the range hides every match, it says how many match outside it', async () => {
    await open('/?due=today')
    await search('homework')
    expect(await screen.findByRole('heading', { name: 'No matching tasks due today' })).toBeInTheDocument()
    expect(screen.getByText('2 tasks match “homework” outside this range.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show all tasks' }))
    expect(address()).toBe('/')
    expect(await screen.findByRole('list', { name: 'Matching tasks' })).toBeInTheDocument()
  })
})

// Found by the filters system test while working on Bug AB#631: typing From and then To before the
// dashboard drew the new From sent a To change built on the old, empty From, which erased From in the URL.
describe('the custom range, changed quickly', () => {
  it('keeps From when To is changed before the page is drawn again', () => {
    const onChange = vi.fn() // the parent does not re-render, as when it is still busy
    render(<DeadlineFilter filter={{ range: 'custom', from: '', to: '' }} onChange={onChange} />)
    fireEvent.change(screen.getByLabelText('From', { exact: true }), { target: { value: '2026-12-21' } })
    fireEvent.change(screen.getByLabelText('To', { exact: true }), { target: { value: '2026-12-28' } })
    expect(onChange).toHaveBeenLastCalledWith({ range: 'custom', from: '2026-12-21', to: '2026-12-28' })
  })
})

describe('Custom range: From → To boxes (Bug AB#659)', () => {
  it('shows From and To as labelled date boxes with an arrow between them that screen readers skip', () => {
    const { container } = render(<DeadlineFilter filter={{ range: 'custom', from: '', to: '' }} onChange={vi.fn()} />)
    const from = screen.getByLabelText('From', { exact: true })
    const to = screen.getByLabelText('To', { exact: true })
    expect(from).toHaveAttribute('type', 'date')
    expect(to).toHaveAttribute('type', 'date')
    const arrow = container.querySelector('.date-arrow')
    expect(arrow).toHaveTextContent('→')
    expect(arrow).toHaveAttribute('aria-hidden', 'true')
    // From, the arrow, then To, in reading order.
    expect(from.closest('label').nextElementSibling).toBe(arrow)
    expect(arrow.nextElementSibling).toBe(to.closest('label'))
  })

  it('has no date boxes until Custom is chosen', () => {
    render(<DeadlineFilter filter={{ range: 'all', from: '', to: '' }} onChange={vi.fn()} />)
    expect(screen.queryByLabelText('From', { exact: true })).not.toBeInTheDocument()
  })
})
