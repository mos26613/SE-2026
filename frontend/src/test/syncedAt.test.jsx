// US 3.3.2 (AB#413): the dashboard shows when the tasks were last updated from Moodle.
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import TaskCard from '../components/TaskCard'
import DashboardPage from '../pages/DashboardPage'
import { lastSyncedAt } from '../tasks/synced'

const TASK = { moodle_id: '1', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-20T21:59:00Z', status: 'open' }

beforeEach(() => sessionStorage.clear())
afterEach(() => vi.unstubAllGlobals())

describe('lastSyncedAt', () => {
  it('is the newest synced_at of the tasks', () => {
    const tasks = [
      { synced_at: '2026-12-08T10:00:00Z' },
      { synced_at: '2026-12-08T12:30:00+02:00' }, // 10:30 UTC: the newest
      { synced_at: null },
      {},
    ]
    expect(lastSyncedAt(tasks)).toBe('2026-12-08T12:30:00+02:00')
  })

  it('is null when no task has one', () => {
    expect(lastSyncedAt([{ synced_at: null }, {}])).toBeNull()
    expect(lastSyncedAt([])).toBeNull()
    expect(lastSyncedAt(undefined)).toBeNull()
  })

  it('is the last sync when that is newer than every task (Bug AB#637)', () => {
    const tasks = [{ synced_at: '2026-12-17T18:50:27Z' }]
    expect(lastSyncedAt(tasks, '2026-12-22T07:14:34Z')).toBe('2026-12-22T07:14:34Z')
    expect(lastSyncedAt(tasks, null)).toBe('2026-12-17T18:50:27Z')
  })
})

describe('TaskCard', () => {
  it('says when a task that changed on Moodle was updated, in Israel time', () => {
    render(<TaskCard task={{ ...TASK, is_modified: true, synced_at: '2026-12-08T12:05:00Z' }} />)
    expect(screen.getByText(/Updated on Moodle/)).toHaveTextContent('Updated on Moodle Tue, 8 Dec 2026, 14:05')
  })

  it('says nothing for a task that never changed, or when the time is not known', () => {
    const { rerender } = render(<TaskCard task={{ ...TASK, is_modified: false, synced_at: '2026-12-08T12:05:00Z' }} />)
    expect(screen.queryByText(/Updated on Moodle/)).not.toBeInTheDocument()
    rerender(<TaskCard task={{ ...TASK, is_modified: true, synced_at: null }} />)
    expect(screen.queryByText(/Updated on Moodle/)).not.toBeInTheDocument()
  })
})

describe('Dashboard', () => {
  function showDashboard(tasks, extra = {}) {
    const body = { tasks, summary: { overdue: 0, due_today: 0, due_this_week: 0, as_of: '2026-12-08T12:00:00Z' }, ...extra }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body }))
    render(<MemoryRouter><DashboardPage token="student-token" /></MemoryRouter>)
  }

  it('shows the last update from Moodle above the list', async () => {
    showDashboard([
      { ...TASK, synced_at: '2026-12-08T09:00:00Z' },
      { ...TASK, moodle_id: '2', title: 'Lab report', synced_at: '2026-12-08T12:05:00Z' },
    ])
    await screen.findByRole('region', { name: 'Tasks' })
    const line = screen.getByText(/Last update from Moodle/)
    expect(line).toHaveTextContent('Last update from Moodle: Tue, 8 Dec 2026, 14:05')
    expect(within(line).getByText(/14:05/)).toHaveAttribute('dateTime', '2026-12-08T12:05:00Z')
  })

  it('shows the last sync even when it changed no task (Bug AB#637)', async () => {
    showDashboard([{ ...TASK, synced_at: '2026-12-17T18:50:27Z' }], { last_synced_at: '2026-12-22T07:14:34Z' })
    await screen.findByRole('region', { name: 'Tasks' })
    expect(screen.getByText(/Last update from Moodle/)).toHaveTextContent('Tue, 22 Dec 2026, 09:14')
  })

  it('shows no such line when the time is not known yet', async () => {
    showDashboard([{ ...TASK, synced_at: null }])
    await screen.findByRole('region', { name: 'Tasks' })
    expect(screen.queryByText(/Last update from Moodle/)).not.toBeInTheDocument()
  })
})
