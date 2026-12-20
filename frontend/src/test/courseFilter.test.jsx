// User Story 4.3.2 (AB#28, tasks AB#80, AB#81, AB#82): filter tasks by course.
// Acceptance criterion: the selected course filter is remembered between sessions.
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import DashboardPage from '../pages/DashboardPage'
import { SEARCH_DELAY_MS } from '../components/SearchBar'
import { coursesFromTasks, courseKey, filterByCourse, userIdFromToken } from '../tasks/courseFilter'

const NOW = new Date('2026-12-09T10:00:00+02:00')
const TASKS = [
  { moodle_id: '1', title: 'Quiz today', course_name: 'Calculus', moodle_course_id: 11, due_date: '2026-12-09T23:59:00+02:00', status: 'open' },
  { moodle_id: '2', title: 'Homework this week', course_name: 'Algorithms', moodle_course_id: 22, due_date: '2026-12-12T23:59:00+02:00', status: 'open' },
  { moodle_id: '3', title: 'Homework this month', course_name: 'Algorithms', moodle_course_id: 22, due_date: '2026-12-28T23:59:00+02:00', status: 'open' },
  { moodle_id: '4', title: 'Final project', course_name: 'Physics', moodle_course_id: 33, due_date: '2027-01-20T23:59:00+02:00', status: 'open' },
]
const SUMMARY = { overdue: 0, due_today: 1, due_this_week: 2, as_of: '2026-12-09T10:00:00+02:00' }
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body })

function mockApi(tasks = TASKS) {
  const fn = vi.fn((url) => {
    if (url.endsWith('/api/dashboard')) return ok({ tasks, summary: SUMMARY })
    const q = new URL(url).searchParams.get('q').toLowerCase()
    return ok(tasks.filter((t) => t.title.toLowerCase().includes(q)))
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

// A Supabase access token is a JWT; the dashboard reads only the student id (`sub`) from it.
const tokenFor = (sub) => `header.${btoa(JSON.stringify({ sub, role: 'authenticated' })).replace(/=+$/, '')}.signature`
const ALICE = 'aaaaaaaa-1111-4111-8111-111111111111'
const BOB = 'bbbbbbbb-2222-4222-8222-222222222222'
const ALICE_KEY = `taskhub.courseFilter.${ALICE}`

function renderDashboard(token = tokenFor(ALICE)) {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<DashboardPage token={token} />} />
      </Routes>
    </MemoryRouter>,
  )
}

const courseSelect = () => screen.getByRole('combobox', { name: /Course/ })
const shownTitles = () => within(screen.getByRole('region', { name: 'Tasks' })).getAllByRole('article')
  .map((card) => within(card).getByRole('heading').textContent)

async function open() {
  renderDashboard()
  await screen.findByRole('combobox', { name: /Course/ })
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  sessionStorage.clear()
  localStorage.clear()
  mockApi()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('course list and filtering (tasks/courseFilter.js)', () => {
  it('identifies a course by its Moodle id, else its name, else "none"', () => {
    expect(courseKey({ moodle_course_id: 22, course_name: 'Algorithms' })).toBe('id:22')
    expect(courseKey({ course_name: ' Algorithms ' })).toBe('name:Algorithms')
    expect(courseKey({ course_name: '' })).toBe('none')
  })

  it('lists the courses with their task counts, by name, "No course" last', () => {
    const courses = coursesFromTasks([...TASKS, { moodle_id: '5', title: 'x', course_name: null }])
    expect(courses.map((c) => [c.name, c.task_count])).toEqual([
      ['Algorithms', 2],
      ['Calculus', 1],
      ['Physics', 1],
      ['No course', 1],
    ])
  })

  it('sorts like the server: ignoring case, by character code, English before Hebrew', () => {
    const names = coursesFromTasks([
      { course_name: 'מבני נתונים' }, { course_name: 'calculus' }, { course_name: 'Algorithms' }, { course_name: 'אלגברה' },
    ]).map((c) => c.name)
    expect(names).toEqual(['Algorithms', 'calculus', 'אלגברה', 'מבני נתונים'])
  })

  it('reads the student id from the access token', () => {
    expect(userIdFromToken(tokenFor(ALICE))).toBe(ALICE)
    expect(userIdFromToken('not-a-token')).toBe('')
    expect(userIdFromToken(undefined)).toBe('')
  })

  it('keeps only the tasks of the chosen course, or all of them', () => {
    expect(filterByCourse(TASKS, 'id:22').map((t) => t.moodle_id)).toEqual(['2', '3'])
    expect(filterByCourse(TASKS, '')).toHaveLength(4)
  })
})

describe('Course filter on the dashboard (task 80)', () => {
  it('offers All courses and every course with its number of tasks', async () => {
    await open()
    const options = within(courseSelect()).getAllByRole('option').map((o) => o.textContent)
    expect(options).toEqual(['All courses', 'Algorithms (2)', 'Calculus (1)', 'Physics (1)'])
    expect(courseSelect()).toHaveValue('')
    expect(shownTitles()).toHaveLength(4)
  })

  it('shows only the chosen course, and says so', async () => {
    await open()
    fireEvent.change(courseSelect(), { target: { value: 'id:22' } })
    expect(shownTitles()).toEqual(['Homework this week', 'Homework this month'])
    expect(screen.getByText('2 of 4 tasks in Algorithms, from 1 course')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Show all courses' }))
    expect(shownTitles()).toHaveLength(4)
  })

  it('combines with the deadline filter', async () => {
    await open()
    fireEvent.change(courseSelect(), { target: { value: 'id:22' } })
    fireEvent.click(within(screen.getByRole('group', { name: 'Filter by deadline' })).getByRole('button', { name: 'This week' }))
    expect(shownTitles()).toEqual(['Homework this week'])
    expect(screen.getByText('1 of 4 tasks due in the next 7 days in Algorithms, from 1 course')).toBeInTheDocument()
  })

  it('combines with the search', async () => {
    await open()
    fireEvent.change(courseSelect(), { target: { value: 'id:33' } })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    vi.setSystemTime(NOW)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search tasks' }), { target: { value: 'homework' } })
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DELAY_MS)
    })
    expect(await screen.findByRole('heading', { name: 'No matching tasks in Physics' })).toBeInTheDocument()
    expect(screen.getByText('2 tasks match “homework” outside these filters.')).toBeInTheDocument()
  })

  it('is hidden when every task is from the same course', async () => {
    mockApi(TASKS.filter((t) => t.moodle_course_id === 22))
    renderDashboard()
    await screen.findByRole('region', { name: 'Tasks' })
    expect(screen.queryByRole('combobox', { name: /Course/ })).not.toBeInTheDocument()
  })
})

describe('Remembered between sessions (task 81, the acceptance criterion)', () => {
  it('opens with the course chosen last time, after closing and reopening the dashboard', async () => {
    const first = renderDashboard()
    await screen.findByRole('combobox', { name: /Course/ })
    fireEvent.change(courseSelect(), { target: { value: 'id:33' } })
    first.unmount()
    sessionStorage.clear() // a new session: only localStorage survives

    await open()
    expect(courseSelect()).toHaveValue('id:33')
    expect(shownTitles()).toEqual(['Final project'])
  })

  it('remembers "All courses" too, by clearing the saved course', async () => {
    localStorage.setItem(ALICE_KEY, 'id:22')
    await open()
    fireEvent.change(courseSelect(), { target: { value: '' } })
    expect(localStorage.getItem(ALICE_KEY)).toBeNull()
  })

  it("another student signing in on the same browser does not get the first student's choice", async () => {
    const first = renderDashboard(tokenFor(ALICE))
    await screen.findByRole('combobox', { name: /Course/ })
    fireEvent.change(courseSelect(), { target: { value: 'id:33' } })
    first.unmount()

    const second = renderDashboard(tokenFor(BOB))
    await screen.findByRole('combobox', { name: /Course/ })
    expect(courseSelect()).toHaveValue('')
    expect(shownTitles()).toHaveLength(4)
    second.unmount()

    await open() // Alice again
    expect(courseSelect()).toHaveValue('id:33')
  })

  it('remembers nothing when the student id cannot be read', async () => {
    renderDashboard('not-a-jwt')
    await screen.findByRole('combobox', { name: /Course/ })
    fireEvent.change(courseSelect(), { target: { value: 'id:22' } })
    expect(Object.keys(localStorage).filter((k) => k.startsWith('taskhub.courseFilter'))).toEqual([])
    expect(shownTitles()).toEqual(['Homework this week', 'Homework this month'])
  })

  it('shows every task when the remembered course has no tasks any more', async () => {
    localStorage.setItem(ALICE_KEY, 'id:999')
    await open()
    expect(courseSelect()).toHaveValue('')
    expect(shownTitles()).toHaveLength(4)
  })
})
