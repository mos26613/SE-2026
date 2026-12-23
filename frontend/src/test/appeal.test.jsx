// User Story 5.4.1 (AB#47), task 166: the appeal form, its validation, and nothing sent before confirming.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import AppealPage from '../pages/AppealPage'
import { LIMITS, validateAppeal } from '../appeal/validate'

const TASKS = [
  { moodle_id: '1', title: 'תרגיל בית 3', course_name: 'מבני נתונים' },
  { moodle_id: '2', title: 'Midterm', course_name: 'Calculus 1' },
  { moodle_id: '3', title: 'Old forum task', course_name: 'Trashed course', status: 'dismissed' },
]

// GET /api/tasks answers the task list; POST /api/appeals/analyze answers `analysis` (or a status).
function mockApi({ analysis = 'Ground 1: the proof is there.', status = 200, body } = {}) {
  const fn = vi.fn((url, init) => {
    if (url.endsWith('/api/tasks')) return Promise.resolve({ ok: true, status: 200, json: async () => TASKS })
    return Promise.resolve({ ok: status < 400, status, json: async () => body ?? { analysis } })
  })
  vi.stubGlobal('fetch', fn)
  return {
    fn,
    appealCalls: () => fn.mock.calls.filter(([url]) => url.includes('/api/appeals/')),
  }
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/appeal']}>
      <Routes>
        <Route path="/appeal" element={<AppealPage token="tok" />} />
        <Route path="/login" element={<p>Login page</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

const box = (label) => screen.getByLabelText(label)

/** Selects `word` inside the textarea labelled `label` and presses that box's "Hide selected text". */
async function hide(user, label, word) {
  const area = box(label)
  const start = area.value.indexOf(word)
  area.setSelectionRange(start, start + word.length)
  const field = area.closest('.text-marker')
  await user.click(within(field).getByRole('button', { name: 'Hide selected text' }))
}

async function fillValid(user) {
  await user.type(box('Course'), 'מבני נתונים')
  await user.type(box('Assignment or exam'), 'תרגיל בית 3')
  await user.type(box("The grader's comments"), 'Missing proof. Graded by Dana Levi.')
  await user.type(box('My answer'), 'The proof is in line 4. Student 123456782.')
}

beforeEach(() => vi.clearAllMocks())
afterEach(() => vi.unstubAllGlobals())

it('suggests the synced tasks, but not the ones in the trash (Bug AB#656)', async () => {
  mockApi()
  const { container } = renderPage()
  await waitFor(() => expect(container.querySelector('option[value="Midterm"]')).toBeInTheDocument())
  expect(container.querySelector('option[value="Old forum task"]')).not.toBeInTheDocument()
  expect(container.querySelector('option[value="Trashed course"]')).not.toBeInTheDocument()
})

describe('validateAppeal (task 164)', () => {
  it('requires every field and accepts a complete appeal', () => {
    expect(Object.keys(validateAppeal({}))).toEqual(['course', 'assignment', 'graderComments', 'myAnswer'])
    expect(validateAppeal({ course: ' ', assignment: 'a', graderComments: 'c', myAnswer: 'm' })).toEqual({
      course: 'Please fill in the course.',
    })
    expect(validateAppeal({ course: 'c', assignment: 'a', graderComments: 'c', myAnswer: 'm' })).toEqual({})
  })

  it('checks the length of what will be sent', () => {
    const ok = { course: 'c', assignment: 'a', graderComments: 'c', myAnswer: 'x'.repeat(LIMITS.myAnswer) }
    expect(validateAppeal(ok)).toEqual({})
    expect(validateAppeal({ ...ok, myAnswer: 'x'.repeat(LIMITS.myAnswer + 1) }).myAnswer).toMatch(/too long: 8,001 characters, the limit is 8,000/)
  })
})

describe('AppealPage (tasks 163, 165)', () => {
  it('shows the four fields and suggests my synced courses and assignments', async () => {
    mockApi()
    renderPage()
    for (const label of ['Course', 'Assignment or exam', "The grader's comments", 'My answer']) {
      expect(box(label)).toBeInTheDocument()
    }
    await waitFor(() => expect(document.querySelectorAll('#appeal-courses option')).toHaveLength(2))
    const user = userEvent.setup()
    await user.type(box('Course'), 'Calculus 1')
    expect([...document.querySelectorAll('#appeal-assignments option')].map((o) => o.value)).toEqual(['Midterm'])
  })

  it('shows what is missing and sends nothing', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await user.type(box('Course'), 'Algorithms')
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    expect(screen.getByText('Please fill in the assignment.')).toBeInTheDocument()
    expect(screen.getByText("Please fill in the grader's comments.")).toBeInTheDocument()
    expect(screen.getByText('Please fill in your answer.')).toBeInTheDocument()
    expect(box('Assignment or exam')).toHaveFocus()
    expect(box('Assignment or exam')).toHaveAttribute('aria-invalid', 'true')
    expect(api.appealCalls()).toHaveLength(0)
  })

  it('review shows exactly what will be sent, with marked parts as [hidden]', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await fillValid(user)
    await hide(user, "The grader's comments", 'Dana Levi')
    await hide(user, 'My answer', '123456782')
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))

    const review = screen.getByRole('region', { name: 'Review before sending' })
    expect(within(review).getByText('Missing proof. Graded by [hidden].')).toBeInTheDocument()
    expect(within(review).getByText('The proof is in line 4. Student [hidden].')).toBeInTheDocument()
    expect(review.textContent).not.toContain('Dana Levi')
    expect(review.textContent).not.toContain('123456782')
    expect(api.appealCalls()).toHaveLength(0)
  })

  it('nothing is sent before I confirm, then exactly the reviewed text is sent', async () => {
    const api = mockApi({ analysis: 'סעיף 2: יש עילה לערעור.' })
    const user = userEvent.setup()
    renderPage()
    await fillValid(user)
    await hide(user, "The grader's comments", 'Dana Levi')
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))

    const send = screen.getByRole('button', { name: 'Send for analysis' })
    expect(send).toBeDisabled()
    await user.click(send)
    expect(api.appealCalls()).toHaveLength(0)

    await user.click(screen.getByRole('checkbox'))
    await user.click(send)
    expect(await screen.findByText('סעיף 2: יש עילה לערעור.')).toBeInTheDocument()

    const [[url, init]] = api.appealCalls()
    expect(url).toMatch(/\/api\/appeals\/analyze$/)
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body)).toEqual({
      course: 'מבני נתונים',
      assignment: 'תרגיל בית 3',
      grader_comments: 'Missing proof. Graded by [hidden].',
      my_answer: 'The proof is in line 4. Student 123456782.',
      confirmed: true,
    })
  })

  it('going back to edit clears the confirmation', async () => {
    mockApi()
    const user = userEvent.setup()
    renderPage()
    await fillValid(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Back to edit' }))
    expect(box('Course')).toHaveValue('מבני נתונים') // nothing typed is lost
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    expect(screen.getByRole('checkbox')).not.toBeChecked()
  })

  it('shows the server message when the analysis fails, and lets me try again', async () => {
    mockApi({ status: 503, body: { detail: 'The appeal assistant is not available right now.' } })
    const user = userEvent.setup()
    renderPage()
    await fillValid(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Send for analysis' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The appeal assistant is not available right now.')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled() // US 5.1.3: the same confirmed text
  })

  it('an expired login goes to the sign-in page', async () => {
    mockApi({ status: 401 })
    const user = userEvent.setup()
    renderPage()
    await fillValid(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Send for analysis' }))
    expect(await screen.findByText('Login page')).toBeInTheDocument()
  })

  it('still works when my tasks cannot be loaded (no suggestions)', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('offline'))))
    renderPage()
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(box('Course')).toBeEnabled()
    expect(document.querySelectorAll('#appeal-courses option')).toHaveLength(0)
  })
})
