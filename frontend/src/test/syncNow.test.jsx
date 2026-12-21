// US 2.2.5 (AB#634): "Sync from Moodle" on the dashboard asks the Task Hub extension to sync now.
// The extension's side (dashboard_bridge.js) is played here by a fake that answers on the window,
// as the real one does (extension/tests/dashboard_sync.test.js tests that one).
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import SyncNowButton, { MOODLE_LOGIN_URL, describeSync } from '../components/SyncNowButton'
import { t } from '../i18n'
import DashboardPage from '../pages/DashboardPage'
import { askExtensionToSync, extensionIsHere } from '../extensionBridge'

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

describe('Sync from Moodle', () => {
  it('asks the extension, says what changed on Moodle, and loads the list again', async () => {
    extension = fakeExtension({ result: { success: true, data: { status: 'SYNCED', syncedCount: 5, created: 2, updated: 1 } } })
    const onSynced = vi.fn()
    render(<SyncNowButton onSynced={onSynced} />)
    fireEvent.click(button())
    expect(await screen.findByRole('status')).toHaveTextContent('2 new tasks from Moodle. One task changed on Moodle.')
    expect(onSynced).toHaveBeenCalledTimes(1)
    expect(extension.asked).toHaveLength(1)
    expect(extension.asked[0].id).toEqual(expect.any(String))
  })

  it('says that nothing changed when every task came back the same', async () => {
    extension = fakeExtension({ result: { success: true, data: { status: 'SYNCED', syncedCount: 4, created: 0, updated: 0 } } })
    const onSynced = vi.fn()
    render(<SyncNowButton onSynced={onSynced} />)
    fireEvent.click(button())
    expect(await screen.findByRole('status')).toHaveTextContent('No changes on Moodle: the list is up to date.')
    expect(onSynced).toHaveBeenCalledTimes(1)
  })

  it('says "Syncing…" and cannot be pressed again until the answer comes', async () => {
    extension = fakeExtension({ silent: true })
    render(<SyncNowButton />)
    fireEvent.click(button())
    expect(button()).toBeDisabled()
    expect(button()).toHaveTextContent('Syncing…')
    fireEvent.click(button())
    await waitFor(() => expect(extension.asked).toHaveLength(1))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(extension.asked).toHaveLength(1)
  })

  it.each([
    ['NOT_SIGNED_IN', 'Sign in to the Task Hub extension first (click its icon in the toolbar).'],
    ['MOODLE_LOGIN', 'Log in to Moodle first, then sync again.'],
    ['BUSY', 'A sync is already running. Try again in a moment.'],
  ])('%s: says what to do, and does not load the list', async (status, text) => {
    extension = fakeExtension({ result: { success: true, data: { status } } })
    const onSynced = vi.fn()
    render(<SyncNowButton onSynced={onSynced} />)
    fireEvent.click(button())
    expect(await screen.findByRole('status')).toHaveTextContent(text)
    expect(onSynced).not.toHaveBeenCalled()
    expect(button()).toBeEnabled()
  })

  it('links to Moodle\'s login page when the student is not logged in there', async () => {
    extension = fakeExtension({ result: { success: true, data: { status: 'MOODLE_LOGIN' } } })
    render(<SyncNowButton />)
    fireEvent.click(button())
    const link = await screen.findByRole('link', { name: 'Log in to Moodle' })
    expect(link).toHaveAttribute('href', MOODLE_LOGIN_URL)
    expect(link).toHaveAttribute('target', '_blank')
  })

  it('an error from the extension: a general message', async () => {
    extension = fakeExtension({ result: { success: false, error: 'Could not read the Moodle page: oops' } })
    render(<SyncNowButton />)
    fireEvent.click(button())
    expect(await screen.findByRole('status')).toHaveTextContent('The sync did not work. Try again, or use Sync Now in the extension.')
  })

  it('without the extension: explains how to get it, and sends nothing', async () => {
    extension = fakeExtension({ ready: false, result: { success: true, data: { status: 'SYNCED' } } })
    render(<SyncNowButton />)
    fireEvent.click(button())
    expect(screen.getByRole('status')).toHaveTextContent('To sync from here, install the Task Hub extension in Chrome and sign in to it.')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(extension.asked).toHaveLength(0)
  })

  it('works when the extension arrives after the page (READY)', async () => {
    extension = fakeExtension({ ready: false, result: { success: true, data: { status: 'SYNCED', syncedCount: 2, created: 0, updated: 2 } } })
    render(<SyncNowButton />)
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { source: EXTENSION, type: 'READY' }, origin: window.location.origin, source: window }))
    })
    fireEvent.click(button())
    expect(await screen.findByRole('status')).toHaveTextContent('2 tasks changed on Moodle.')
  })
})

describe('describeSync', () => {
  it.each([
    [{ syncedCount: 0, created: 0, updated: 0 }, 'No tasks were found on Moodle.'],
    [{ syncedCount: 6, created: 0, updated: 0 }, 'No changes on Moodle: the list is up to date.'],
    [{ syncedCount: 6, created: 1, updated: 0 }, 'One new task from Moodle.'],
    [{ syncedCount: 6, created: 3, updated: 0 }, '3 new tasks from Moodle.'],
    [{ syncedCount: 6, created: 0, updated: 1 }, 'One task changed on Moodle.'],
    [{ syncedCount: 6, created: 2, updated: 4 }, '2 new tasks from Moodle. 4 tasks changed on Moodle.'],
    [{}, 'No tasks were found on Moodle.'],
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
  it('has the button in the header, and a sync loads the list again', async () => {
    const body = { tasks: [{ moodle_id: '1', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-20T21:59:00Z', status: 'open', synced_at: '2026-12-08T09:00:00Z' }], summary: { overdue: 0, due_today: 0, due_this_week: 0, as_of: '2026-12-08T12:00:00Z' } }
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body })
    vi.stubGlobal('fetch', fetchMock)
    extension = fakeExtension({ result: { success: true, data: { status: 'SYNCED', syncedCount: 1, created: 1, updated: 0 } } })
    render(<MemoryRouter><DashboardPage token="student-token" /></MemoryRouter>)
    await screen.findByRole('region', { name: 'Tasks' })
    const loads = fetchMock.mock.calls.length
    fireEvent.click(button())
    await screen.findByText('One new task from Moodle.')
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(loads))
  })
})
