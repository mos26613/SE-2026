// Review on #67 (US 4.2.3 with 4.2.4 and 4.2.1): sections, badges and countdowns use one clock, so a
// task that passes its deadline while the dashboard is open turns Overdue without a reload.
import { act, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import DashboardPage from '../pages/DashboardPage'

const NOW = new Date('2026-12-03T10:00:00+02:00').getTime()
const TASK = { moodle_id: '1', title: 'Homework 3', course_name: 'Algorithms', due_date: new Date(NOW + 2 * 60 * 1000).toISOString(), status: 'open' }
const SUMMARY = { overdue: 0, due_today: 1, due_this_week: 1, as_of: new Date(NOW).toISOString() }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
  vi.stubGlobal(
    'fetch',
    vi.fn((url) => Promise.resolve({ ok: true, status: 200, json: async () => (url.endsWith('/summary') ? SUMMARY : [TASK]) })),
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('moves a task to Overdue, with a matching badge, when its deadline passes on screen', async () => {
  render(
    <MemoryRouter>
      <DashboardPage token="t" />
    </MemoryRouter>,
  )
  const card = await screen.findByRole('article', { name: 'Homework 3' })
  expect(within(card).getByText('Due in under 24h')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: /^Today/ })).toBeInTheDocument()

  await act(async () => {
    vi.advanceTimersByTime(3 * 60 * 1000) // 3 minutes: the deadline was 2 minutes away
  })

  const after = screen.getByRole('article', { name: 'Homework 3' })
  expect(within(after).getByText('Overdue')).toHaveClass('badge-overdue')
  expect(within(after).getByText(/^Overdue by /)).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: /^Overdue/ })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: /^Today/ })).not.toBeInTheDocument()
})
