// US 2.2.5 (AB#634): "Sync from Moodle" on the dashboard asks the Task Hub extension to sync now.
// The extension's side (dashboard_bridge.js) is played here by a fake that answers on the window,
// as the real one does (extension/tests/dashboard_sync.test.js tests that one).
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import SyncNowButton, { MOODLE_LOGIN_URL, SUCCESS_MESSAGE_MS, describeSync } from '../components/SyncNowButton'
import { t } from '../i18n'
import DashboardPage from '../pages/DashboardPage'
import { EXTENSION_WAIT_MS, askExtensionToSync, extensionIsHere, waitForExtension } from '../extensionBridge'

const EXTENSION = 'taskhub-extension'

// The fake extension: answers SYNC_NOW with `result` (or never, with `silent`), as the bridge does.
function fakeExtension({ result, silent = false, ready = true } = {}) {
  const asked = []
  if (ready) document.documentElement.dataset.taskhubExtension = 'ready'
  const listener = (event) => {
    const data = event.data
    if (!data || data.source !== 'taskhub-dashboard' || data.type !== 'SYNC_NOW') return
    asked.push(data)
    if (silent) return
    window.dispatchEvent(new MessageEvent('message', {
      data: { source: EXTENSION, type: 'SYNC_RESULT', id: data.id, result },
      origin: window.location.origin,
      source: window,
    }))
  }
  window.addEventListener('message', listener)
  return { asked, stop: () => window.removeEventListener('message', listener) }
}

let extension = null
beforeEach(() => sessionStorage.clear())
afterEach(() => {
  extension?.stop()
  extension = null
  delete document.documentElement.dataset.taskhubExtension
  vi.unstubAllGlobals()
})

const button = () => screen.getByRole('button', { name: /Sync from Moodle|Syncing…/ })
// The answer next to the time, only while there is one.
const status = () => screen.getByRole('status')
const says = (text) => waitFor(() => expect(status()).toHaveTextContent(text))

describe('Sync from Moodle', () => {
  it('asks the extension, says what changed on Moodle, and loads the list again', async () => {
    extension = fakeExtension({ result: { success: true, data: { status: 'SYNCED', syncedCount: 5, created: 2, updated: 1 } } })
    const onSynced = vi.fn()
    render(<SyncNowButton onSynced={onSynced} />)
    fireEvent.click(button())
    await says('2 new tasks · One task changed')
    expect(onSynced).toHaveBeenCalledTimes(1)
    expect(extension.asked).toHaveLength(1)
    expect(extension.asked[0].id).toEqual(expect.any(String))
  })

  it('says that nothing changed when every task came back the same', async () => {
    extension = fakeExtension({ result: { success: true, data: { status: 'SYNCED', syncedCount: 4, created: 0, updated: 0 } } })
    const onSynced = vi.fn()
    render(<SyncNowButton onSynced={onSynced} />)
    fireEvent.click(button())
    await says('Everything is up to date')
    expect(onSynced).toHaveBeenCalledTimes(1)
  })

  it('says "Syncing…" and cannot be pressed again until the answer comes', async () => {
    extension = fakeExtension({ silent: true })
    render(<SyncNowButton />)
    fireEvent.click(button())
    expect(button()).toBeDisabled()
    expect(button()).toHaveAccessibleName('Syncing…')
    fireEvent.click(button())
    await waitFor(() => expect(extension.asked).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(extension.asked).toHaveLength(1)
  })

  it.each([
    ['NOT_SIGNED_IN', 'Sign in to the extension first'],
    ['MOODLE_LOGIN', 'Log in to Moodle first'],
    ['BUSY', 'A sync is already running'],
  ])('%s: says what to do, and does not load the list', async (status, text) => {
    extension = fakeExtension({ result: { success: true, data: { status } } })
    const onSynced = vi.fn()
    render(<SyncNowButton onSynced={onSynced} />)
    fireEvent.click(button())
    await says(text)
    expect(onSynced).not.toHaveBeenCalled()
    expect(button()).toBeEnabled()
  })

  it('links to Moodle\'s login page when the student is not logged in there', async () => {
    extension = fakeExtension({ result: { success: true, data: { status: 'MOODLE_LOGIN' } } })
    render(<SyncNowButton />)
    fireEvent.click(button())
    const link = await screen.findByRole('link', { name: 'Log in' })
    expect(link).toHaveAttribute('href', MOODLE_LOGIN_URL)
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('an error from the extension: a general message', async () => {
    extension = fakeExtension({ result: { success: false, error: 'Could not read the Moodle page: oops' } })
    render(<SyncNowButton />)
    fireEvent.click(button())
    await says('The sync failed. Try again.')
  })

  it('without the extension: waits for it a few seconds, then explains how to get it, and sends nothing', async () => {
    extension = fakeExtension({ ready: false, result: { success: true, data: { status: 'SYNCED' } } })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(<SyncNowButton />)
      fireEvent.click(button())
      // Still waiting: the extension may reach the page late right after Chrome starts (review of PR 147).
      expect(button()).toHaveAccessibleName('Syncing…')
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      await act(async () => { vi.advanceTimersByTime(EXTENSION_WAIT_MS + 50) })
      await says('Install the Task Hub extension to sync from here')
      // AB#666: the site's own copy of the extension, with its address built in.
      expect(screen.getByRole('link', { name: 'Download the extension' })).toHaveAttribute('href', '/task-hub-extension.zip')
      expect(button()).toHaveAccessibleName('Sync from Moodle')
      expect(extension.asked).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a click right after Chrome starts, before the extension reached the page, waits for it and syncs (review of PR 147)', async () => {
    extension = fakeExtension({ ready: false, result: { success: true, data: { status: 'SYNCED', syncedCount: 3, created: 1, updated: 0 } } })
    render(<SyncNowButton />)
    fireEvent.click(button())
    await new Promise((resolve) => setTimeout(resolve, 300)) // the bridge arrives a moment later
    act(() => {
      document.documentElement.dataset.taskhubExtension = 'ready'
      window.dispatchEvent(new MessageEvent('message', { data: { source: EXTENSION, type: 'READY' }, origin: window.location.origin, source: window }))
    })
    await says('One new task')
    expect(extension.asked).toHaveLength(1)
  })

  it('works when the extension arrives after the page (READY)', async () => {
    extension = fakeExtension({ ready: false, result: { success: true, data: { status: 'SYNCED', syncedCount: 2, created: 0, updated: 2 } } })
    render(<SyncNowButton />)
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { source: EXTENSION, type: 'READY' }, origin: window.location.origin, source: window }))
    })
    fireEvent.click(button())
    await says('2 tasks changed')
  })

  it('waitForExtension: true at once when it is here, true when it arrives, false when it does not', async () => {
    document.documentElement.dataset.taskhubExtension = 'ready'
    await expect(waitForExtension({ timeoutMs: 10 })).resolves.toBe(true)
    delete document.documentElement.dataset.taskhubExtension
    const arriving = waitForExtension({ timeoutMs: 1000 })
    window.dispatchEvent(new MessageEvent('message', { data: { source: EXTENSION, type: 'READY' }, origin: window.location.origin, source: window }))
    await expect(arriving).resolves.toBe(true)
    await expect(waitForExtension({ timeoutMs: 10 })).resolves.toBe(false)
  })

  it('is an icon with a name, and says nothing before the first sync', () => {
    render(<SyncNowButton />)
    expect(button()).toHaveAccessibleName('Sync from Moodle')
    expect(button()).toHaveAttribute('title', 'Sync from Moodle')
    expect(button()).toHaveTextContent('')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('a success goes away by itself after a few seconds (review of PR 147)', async () => {
    extension = fakeExtension({ result: { success: true, data: { status: 'SYNCED', syncedCount: 3, created: 1, updated: 0 } } })
    vi.useFakeTimers({ shouldAdvanceTime: true }) // before the answer, so its timer is a fake one
    try {
      render(<SyncNowButton />)
      fireEvent.click(button())
      await says('One new task')
      act(() => vi.advanceTimersByTime(SUCCESS_MESSAGE_MS - 100))
      expect(status()).toHaveTextContent('One new task')
      act(() => vi.advanceTimersByTime(200))
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('an answer that asks the student to do something stays', async () => {
    extension = fakeExtension({ result: { success: true, data: { status: 'MOODLE_LOGIN' } } })
    vi.useFakeTimers({ shouldAdvanceTime: true }) // before the answer, so its timer is a fake one
    try {
      render(<SyncNowButton />)
      fireEvent.click(button())
      await says('Log in to Moodle first')
      act(() => vi.advanceTimersByTime(SUCCESS_MESSAGE_MS * 3))
      expect(status()).toHaveTextContent('Log in to Moodle first')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('describeSync', () => {
  it.each([
    [{ syncedCount: 0, created: 0, updated: 0 }, 'No tasks on Moodle'],
    [{ syncedCount: 6, created: 0, updated: 0 }, 'Everything is up to date'],
    [{ syncedCount: 6, created: 1, updated: 0 }, 'One new task'],
    [{ syncedCount: 6, created: 3, updated: 0 }, '3 new tasks'],
    [{ syncedCount: 6, created: 0, updated: 1 }, 'One task changed'],
    [{ syncedCount: 6, created: 2, updated: 4 }, '2 new tasks · 4 tasks changed'],
    [{}, 'No tasks on Moodle'],
  ])('%o: %s', (data, text) => {
    expect(describeSync(data, t)).toBe(text)
  })
})

describe('askExtensionToSync', () => {
  it('ignores answers for another request, from another origin or not from this window', async () => {
    const promise = askExtensionToSync({ timeoutMs: 1000 })
    const send = (data, extra = {}) => window.dispatchEvent(new MessageEvent('message', { data, origin: window.location.origin, source: window, ...extra }))
    let settled = false
    promise.then(() => { settled = true })
    send({ source: EXTENSION, type: 'SYNC_RESULT', id: 'someone-else', result: { success: true } })
    send({ source: EXTENSION, type: 'SYNC_RESULT', id: 'x', result: {} }, { origin: 'https://evil.example' })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    promise.catch(() => {})
  })

  it('gives up after the timeout with code TIMEOUT', async () => {
    await expect(askExtensionToSync({ timeoutMs: 10 })).rejects.toMatchObject({ code: 'TIMEOUT' })
  })

  it('knows whether the bridge is on the page', () => {
    expect(extensionIsHere()).toBe(false)
    document.documentElement.dataset.taskhubExtension = 'ready'
    expect(extensionIsHere()).toBe(true)
  })
})

describe('the dashboard', () => {
  // The button comes lazily, after the dashboard: wait for it with a longer timeout, since in a full run
  // the import can take more than findBy's default second (review of PR 147).
  const lazyButton = () => screen.findByRole('button', { name: 'Sync from Moodle' }, { timeout: 5000 })

  it('has the button in the last update badge, and a sync loads the list again', async () => {
    const body = { tasks: [{ moodle_id: '1', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-20T21:59:00Z', status: 'open', synced_at: '2026-12-08T09:00:00Z' }], summary: { overdue: 0, due_today: 0, due_this_week: 0, as_of: '2026-12-08T12:00:00Z' } }
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body })
    vi.stubGlobal('fetch', fetchMock)
    extension = fakeExtension({ result: { success: true, data: { status: 'SYNCED', syncedCount: 1, created: 1, updated: 0 } } })
    render(<MemoryRouter><DashboardPage token="student-token" /></MemoryRouter>)
    await screen.findByRole('region', { name: 'Tasks' })
    const sync = await lazyButton()
    expect(sync.closest('.last-synced')).toHaveTextContent('Last update from Moodle:')
    const loads = fetchMock.mock.calls.length
    fireEvent.click(sync)
    expect(await screen.findByText('One new task', {}, { timeout: 5000 })).toBeInTheDocument()
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(loads))
  })

  it('before the first sync the badge says so, and still has the button', async () => {
    const body = { tasks: [], summary: { overdue: 0, due_today: 0, due_this_week: 0, as_of: '2026-12-08T12:00:00Z' } }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body }))
    render(<MemoryRouter><DashboardPage token="student-token" /></MemoryRouter>)
    const sync = await lazyButton()
    expect(sync.closest('.last-synced')).toHaveTextContent('No sync from Moodle yet')
    expect(screen.queryByText(/Last update from Moodle/)).not.toBeInTheDocument()
  })
})
