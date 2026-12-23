// User Story 3.3.3 (AB#418): the student's notes on a task, and the "deadline changed" notice.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } },
}))

import { MAX_NOTES_CHARS, updateTask } from '../api'
import TaskCard from '../components/TaskCard'
import DashboardPage from '../pages/DashboardPage'
import { supabase } from '../supabase'

const NOW = new Date('2026-12-01T12:00:00+02:00')
const base = { moodle_id: 'hw3', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-12T23:59:00+02:00', status: 'open' }
const moved = { ...base, notes: 'Plan: start on the 18th', deadline_change_pending: true, previous_due_date: '2026-12-20T23:59:00+02:00' }

beforeEach(() => {
  vi.clearAllMocks()
  sessionStorage.clear() // no saved dashboard from another test (US 4.1.2)
})
afterEach(() => vi.unstubAllGlobals())

describe('TaskCard notes', () => {
  it('shows the notes read-only when the card cannot save', () => {
    render(<TaskCard task={{ ...base, notes: 'Ask Dana' }} now={NOW} />)
    expect(screen.getByText('Ask Dana')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('adds a note', async () => {
    const onSave = vi.fn().mockResolvedValue()
    render(<TaskCard task={base} now={NOW} onSave={onSave} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add note' }))
    await userEvent.type(screen.getByLabelText('My notes'), 'Ask Dana about question 4')
    expect(screen.getByText(`25/${MAX_NOTES_CHARS}`)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledWith({ notes: 'Ask Dana about question 4' })
    await waitFor(() => expect(screen.queryByLabelText('My notes')).not.toBeInTheDocument())
  })

  it('edits the saved note, and Cancel changes nothing', async () => {
    const onSave = vi.fn().mockResolvedValue()
    render(<TaskCard task={{ ...base, notes: 'Old note' }} now={NOW} onSave={onSave} />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit notes' }))
    const box = screen.getByLabelText('My notes')
    expect(box).toHaveValue('Old note')
    expect(box).toHaveAttribute('maxLength', String(MAX_NOTES_CHARS))
    await userEvent.type(box, ' and more')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getByText('Old note')).toBeInTheDocument()
  })

  it('deletes a saved note in one click (Bug AB#623)', async () => {
    const onSave = vi.fn().mockResolvedValue()
    render(<TaskCard task={{ ...base, notes: 'Old note' }} now={NOW} onSave={onSave} />)
    await userEvent.click(screen.getByRole('button', { name: 'Delete note' }))
    expect(onSave).toHaveBeenCalledWith({ notes: '' })
  })

  it('offers no "Add note" on a done task, but keeps a note it already has (Bug AB#623)', () => {
    const { rerender } = render(<TaskCard task={{ ...base, status: 'done' }} now={NOW} onSave={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Add note' })).not.toBeInTheDocument()
    rerender(<TaskCard task={{ ...base, status: 'done', notes: 'Submitted late' }} now={NOW} onSave={vi.fn()} />)
    expect(screen.getByText('Submitted late')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit notes' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete note' })).toBeInTheDocument()
  })

  it('puts the cursor in the note box when it opens, after the saved text (Bug 606)', async () => {
    const { unmount } = render(<TaskCard task={base} now={NOW} onSave={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add note' }))
    expect(screen.getByLabelText('My notes')).toHaveFocus()
    await userEvent.keyboard('Typed straight away')
    expect(screen.getByLabelText('My notes')).toHaveValue('Typed straight away')
    unmount()

    render(<TaskCard task={{ ...base, notes: 'Old note' }} now={NOW} onSave={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Edit notes' }))
    const box = screen.getByLabelText('My notes')
    expect(box).toHaveFocus()
    expect(box.selectionStart).toBe('Old note'.length)
    await userEvent.keyboard(' and more')
    expect(box).toHaveValue('Old note and more')
  })

  it('shows "Saving…" while saving, and the error when saving fails, keeping what was typed', async () => {
    let fail
    const onSave = vi.fn(() => new Promise((_, reject) => { fail = reject }))
    render(<TaskCard task={base} now={NOW} onSave={onSave} />)
    await userEvent.click(screen.getByRole('button', { name: 'Add note' }))
    await userEvent.type(screen.getByLabelText('My notes'), 'Important')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    expect(screen.getByLabelText('My notes')).toBeDisabled()
    fail(new Error('Could not save. Please try again.'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save. Please try again.')
    expect(screen.getByLabelText('My notes')).toHaveValue('Important')
  })
})

describe('TaskCard deadline notice', () => {
  it('says from when to when the deadline moved, and Got it acknowledges', async () => {
    const onSave = vi.fn().mockResolvedValue()
    render(<TaskCard task={moved} now={NOW} onSave={onSave} />)
    const notice = screen.getByLabelText('Deadline changed')
    expect(notice).toHaveTextContent('The deadline changed on Moodle: from Sun, 20 Dec 2026, 23:59 to Sat, 12 Dec 2026, 23:59.')
    await userEvent.click(within(notice).getByRole('button', { name: 'Got it' }))
    expect(onSave).toHaveBeenCalledWith({ acknowledge_deadline_change: true })
  })

  it('shows the error when acknowledging fails', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('Could not reach the server. Your note was not saved.'))
    render(<TaskCard task={moved} now={NOW} onSave={onSave} />)
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server')
  })

  it('shows no notice when the deadline did not move', () => {
    render(<TaskCard task={{ ...base, notes: 'n' }} now={NOW} onSave={vi.fn()} />)
    expect(screen.queryByLabelText('Deadline changed')).not.toBeInTheDocument()
  })
})

// --- Through the dashboard, with the server mocked -----------------------------------------------

function mockServer({ tasks, patch }) {
  const answers = [...patch]
  const fn = vi.fn((url, options = {}) => {
    if (options.method === 'PATCH') {
      const a = answers.length > 1 ? answers.shift() : answers[0]
      if (a instanceof Error) return Promise.reject(a)
      return Promise.resolve({ ok: a.status < 400, status: a.status, json: async () => a.body })
    }
    // The dashboard loads the list and the counts in one request, GET /api/dashboard (US 4.1.2).
    expect(url).toBe('http://api.test/api/dashboard')
    const body = { tasks, summary: { overdue: 0, due_today: 0, due_this_week: 1 } }
    return Promise.resolve({ ok: true, status: 200, json: async () => body })
  })
  vi.stubGlobal('fetch', fn)
  return fn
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

async function addNote(text) {
  const card = await screen.findByRole('article', { name: 'Homework 3' })
  await userEvent.click(within(card).getByRole('button', { name: 'Add note' }))
  await userEvent.type(within(card).getByLabelText('My notes'), text)
  await userEvent.click(within(card).getByRole('button', { name: 'Save' }))
  return card
}

describe('Mark as done / Reopen (Bug 597)', () => {
  it('marks the task done with PATCH { status }, moves it to "Done", reads the widgets again, and reopens it', async () => {
    // A server that remembers the status, like the real one.
    let saved = { ...base }
    const fetch = vi.fn((url, options = {}) => {
      if (options.method === 'PATCH') {
        saved = { ...saved, ...JSON.parse(options.body) }
        return Promise.resolve({ ok: true, status: 200, json: async () => saved })
      }
      const summary = { overdue: 0, due_today: 0, due_this_week: saved.status === 'done' ? 0 : 1 }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ tasks: [saved], summary }) })
    })
    vi.stubGlobal('fetch', fetch)
    renderDashboard()
    const card = await screen.findByRole('article', { name: 'Homework 3' })
    await userEvent.click(within(card).getByRole('button', { name: 'Finished' }))

    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks/hw3', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ status: 'done' }),
    }))
    const doneSection = await screen.findByRole('region', { name: /^Done/ })
    const doneCard = within(doneSection).getByRole('article', { name: 'Homework 3' })
    expect(within(doneCard).getByText('Done')).toBeInTheDocument()
    // The widget counts come from the server again (GET /api/dashboard twice: the first load and now).
    await waitFor(() => expect(fetch.mock.calls.filter(([url]) => url.endsWith('/api/dashboard'))).toHaveLength(2))

    await userEvent.click(within(doneCard).getByRole('button', { name: 'Not finished' }))
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks/hw3', expect.objectContaining({ body: JSON.stringify({ status: 'open' }) }))
    expect(await screen.findByRole('button', { name: 'Finished' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Done/ })).not.toBeInTheDocument())
  })

  it('the Done heading hides and shows the finished tasks, keeps the count, and remembers it (Bug AB#636)', async () => {
    localStorage.clear()
    const tasks = [{ ...base, status: 'done' }, { ...base, moodle_id: 'hw4', title: 'Homework 4', status: 'done' }]
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, status: 200, json: async () => ({ tasks, summary: { overdue: 0, due_today: 0, due_this_week: 0 } }) })))
    const { unmount } = renderDashboard()
    const toggle = await screen.findByRole('button', { name: /^Done \(2\)/ })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('article', { name: 'Homework 3' })).toBeVisible()

    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveTextContent('Show')
    expect(screen.queryByRole('article', { name: 'Homework 3' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: /^Done \(2\)/ })).toBeInTheDocument()

    unmount()
    renderDashboard()
    const again = await screen.findByRole('button', { name: /^Done \(2\)/ })
    expect(again).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(again)
    expect(await screen.findByRole('article', { name: 'Homework 4' })).toBeVisible()
    localStorage.clear()
  })

  it('moves a task to the trash (US 4.1.6): it leaves the list, and the Trash button counts it', async () => {
    let tasks = [{ ...base }]
    const fetch = vi.fn((url, options = {}) => {
      if (options.method === 'PATCH') {
        tasks = [{ ...tasks[0], ...JSON.parse(options.body) }]
        return Promise.resolve({ ok: true, status: 200, json: async () => tasks[0] })
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ tasks, summary: { overdue: 0, due_today: 0, due_this_week: 0 } }) })
    })
    vi.stubGlobal('fetch', fetch)
    renderDashboard()

    const card = await screen.findByRole('article', { name: 'Homework 3' })
    expect(screen.getByRole('link', { name: 'Trash' })).toHaveAttribute('href', '/trash')
    await userEvent.click(within(card).getByRole('button', { name: 'More actions' }))
    await userEvent.click(within(card).getByRole('menuitem', { name: 'Move to trash' }))
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks/hw3', expect.objectContaining({ body: JSON.stringify({ status: 'dismissed' }) }))
    await waitFor(() => expect(screen.queryByRole('article', { name: 'Homework 3' })).not.toBeInTheDocument())
    expect(screen.getByRole('link', { name: 'Trash (1)' })).toBeInTheDocument()
    // It was the only task: the dashboard says where it went instead of staying blank.
    expect(screen.getByRole('heading', { name: 'No tasks on your dashboard' })).toBeInTheDocument()
  })

  it('a done task has Reopen and no Move to trash', () => {
    render(<TaskCard task={{ ...base, status: 'done' }} now={NOW} onSave={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Not finished' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument() // the menu holds Move to trash
  })

  // Bug AB#631: the card's actions are icons with tooltips, and Move to trash is in a ⋯ menu.
  it('the ⋯ menu opens with Add to calendar and Move to trash (no Open in Moodle: the title opens it), and closes with Escape', async () => {
    const onSave = vi.fn().mockResolvedValue()
    render(<TaskCard task={{ ...base, moodle_url: 'https://moodle.jct.ac.il/mod/assign/view.php?id=3' }} now={NOW} onSave={onSave} calendar={{ connected: true, onAdd: vi.fn() }} />)
    const more = screen.getByRole('button', { name: 'More actions' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')
    const items = within(screen.getByRole('menu', { name: 'More actions' })).getAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['Add to calendar', 'Move to trash'])
    expect(screen.getByRole('link', { name: /Homework 3/ })).toHaveAttribute('href', 'https://moodle.jct.ac.il/mod/assign/view.php?id=3')
    expect(items[0]).toHaveFocus() // the keyboard starts on the first item
    await userEvent.keyboard('{ArrowDown}')
    expect(items[1]).toHaveFocus()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(more).toHaveFocus()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('Add note and Finished show their word beside the icon; the ⋯ button keeps its tooltip', () => {
    render(<TaskCard task={base} now={NOW} onSave={vi.fn()} />)
    for (const name of ['Add note', 'Finished']) {
      expect(screen.getByRole('button', { name })).toHaveTextContent(name)
    }
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveAttribute('title', 'More actions')
  })

  it('a card that cannot save has no Mark as done button', () => {
    render(<TaskCard task={base} now={NOW} />)
    expect(screen.queryByRole('button', { name: 'Finished' })).not.toBeInTheDocument()
  })
})

describe('Dashboard notes', () => {
  it('sends only the note with PATCH and shows the task the server saved', async () => {
    const fetch = mockServer({ tasks: [base], patch: [{ status: 200, body: { ...base, notes: 'Ask Dana' } }] })
    renderDashboard()
    const card = await addNote('Ask Dana')
    expect(await within(card).findByText('Ask Dana')).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks/hw3', {
      method: 'PATCH',
      headers: { Authorization: 'Bearer student-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes: 'Ask Dana' }),
    })
  })

  it('hides the notice after Got it', async () => {
    mockServer({ tasks: [moved], patch: [{ status: 200, body: { ...moved, deadline_change_pending: false, previous_due_date: null } }] })
    renderDashboard()
    await userEvent.click(await screen.findByRole('button', { name: 'Got it' }))
    await waitFor(() => expect(screen.queryByLabelText('Deadline changed')).not.toBeInTheDocument())
    expect(screen.getByText('Plan: start on the 18th')).toBeInTheDocument()
  })

  it('shows a clear error when saving fails, and the note stays in the box', async () => {
    mockServer({ tasks: [base], patch: [{ status: 502, body: { detail: 'x' } }] })
    renderDashboard()
    const card = await addNote('Important')
    expect(await within(card).findByRole('alert')).toHaveTextContent('Could not save. Please try again.')
    expect(within(card).getByLabelText('My notes')).toHaveValue('Important')
  })

  it('signs out and goes to the login page when the session expired (401)', async () => {
    mockServer({ tasks: [base], patch: [{ status: 401, body: {} }] })
    renderDashboard()
    await addNote('Important')
    expect(await screen.findByText('Login page')).toBeInTheDocument()
    expect(supabase.auth.signOut).toHaveBeenCalled()
  })
})

describe('updateTask', () => {
  it.each([
    [404, 'This task no longer exists. Reload the page.'],
    [422, `A note can be up to ${MAX_NOTES_CHARS} characters.`],
    [500, 'Could not save. Please try again.'],
  ])('turns %i into a message for the student', async (status, message) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status, json: async () => ({}) }))
    await expect(updateTask('t', 'hw3', { notes: 'x' })).rejects.toMatchObject({ status, message })
  })

  it('says the note was not saved when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
    await expect(updateTask('t', 'hw3', { notes: 'x' })).rejects.toMatchObject({
      status: 0,
      message: 'Could not reach the server. Your note was not saved.',
    })
  })

  it('escapes the task id in the URL', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    vi.stubGlobal('fetch', fetch)
    await updateTask('t', 'a/b?c', { notes: 'x' })
    expect(fetch.mock.calls[0][0]).toBe('http://api.test/api/tasks/a%2Fb%3Fc')
  })
})

describe('a note that is being typed (Bug AB#656)', () => {
  it('is still there after a search, and the cursor stays in the search box', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => ({
      ok: true,
      status: 200,
      json: async () => (url.includes('/search') ? [] : { tasks: [base], summary: null }),
    })))
    render(
      <MemoryRouter>
        <DashboardPage token="student-token" />
      </MemoryRouter>,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Add note' }))
    await userEvent.type(screen.getByLabelText('My notes'), 'My plan')

    const search = screen.getByRole('searchbox')
    await userEvent.type(search, 'zzz')
    await screen.findByText('No tasks found')
    expect(screen.queryByLabelText('My notes')).not.toBeInTheDocument()
    await userEvent.clear(search)
    expect(await screen.findByLabelText('My notes')).toHaveValue('My plan')
    expect(search).toHaveFocus()

    // Cancel forgets it.
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.type(search, 'zzz')
    await screen.findByText('No tasks found')
    await userEvent.clear(search)
    await screen.findByRole('button', { name: 'Add note' })
    expect(screen.queryByLabelText('My notes')).not.toBeInTheDocument()
  })
})
