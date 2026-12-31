// User Story 5.4.1 (AB#47), task 166: the appeal form, its validation, and nothing sent before confirming.
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import AppealPage from '../pages/AppealPage'
import { loadLanguage, setLanguage, t, useLanguage } from '../i18n'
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
  await user.type(box('Why I think I deserve the points'), 'The proof is in line 4. Student 123456782.')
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
    for (const label of ['Course', 'Assignment or exam', "The grader's comments", 'Why I think I deserve the points']) {
      expect(box(label)).toBeInTheDocument()
    }
    await waitFor(() => expect(document.querySelectorAll('#appeal-courses option')).toHaveLength(2))
    const user = userEvent.setup()
    await user.type(box('Course'), 'Calculus 1')
    expect([...document.querySelectorAll('#appeal-assignments option')].map((o) => o.value)).toEqual(['Midterm'])
  })

  it('keeps a long paste whole and says on Review that it is too long, so nothing is cut without a word (Bug AB#640)', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await fillValid(user)
    const long = 'x'.repeat(5000)
    await user.clear(box("The grader's comments"))
    await user.click(box("The grader's comments"))
    await user.paste(long)
    expect(box("The grader's comments")).toHaveValue(long)
    expect(box("The grader's comments")).not.toHaveAttribute('maxlength')
    expect(screen.getByText('5,000 / 4,000 characters')).toHaveClass('error-text')
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    expect(screen.getByText("The grader's comments is too long: 5,000 characters, the limit is 4,000.")).toBeInTheDocument()
    expect(api.appealCalls()).toHaveLength(0)
  })

  it('shows what is missing and sends nothing', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await user.type(box('Course'), 'Algorithms')
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    expect(screen.getByText('Please fill in the assignment.')).toBeInTheDocument()
    expect(screen.getByText("Please fill in the grader's comments.")).toBeInTheDocument()
    expect(screen.getByText('Please fill in your explanation.')).toBeInTheDocument()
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
    await hide(user, 'Why I think I deserve the points', '123456782')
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

describe('the analysis, Bug AB#640', () => {
  async function analyse(user, body) {
    mockApi({ body })
    renderPage()
    await fillValid(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Send for analysis' }))
    return screen.findByRole('region', { name: 'Grounds for an appeal' })
  }

  it('shows each line in its own direction, with the headings in bold', async () => {
    const user = userEvent.setup()
    const result = await analyse(user, {
      analysis: 'עילות אפשריות לערעור:\nבסעיף 2 ההוכחה מופיעה, f(x) = 1/x.\n\nהמלצה:\nכדאי לערער.',
      has_grounds: true,
    })
    const lines = result.querySelectorAll('.analysis p')
    expect([...lines].map((p) => p.textContent)).toEqual([
      'עילות אפשריות לערעור:', 'בסעיף 2 ההוכחה מופיעה, f(x) = 1/x.', 'המלצה:', 'כדאי לערער.',
    ])
    expect([...lines].every((p) => p.getAttribute('dir') === 'auto')).toBe(true)
    expect([...lines].filter((p) => p.classList.contains('analysis-heading')).map((p) => p.textContent)).toEqual([
      'עילות אפשריות לערעור:', 'המלצה:',
    ])
  })

  it('without grounds offers no letter, and the analysis can be copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await analyse(user, { analysis: 'המלצה:\nלא כדאי לערער.', has_grounds: false })
    expect(screen.queryByRole('button', { name: 'Write the appeal letter' })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /Brief/ })).not.toBeInTheDocument()
    expect(screen.getByText(/continue with an AI assistant of your own/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Copy the analysis' }))
    expect(writeText).toHaveBeenCalledWith('המלצה:\nלא כדאי לערער.')
    // The button itself says so for a moment, then goes back; a screen reader hears "Copied." (review of PR 154).
    expect(await screen.findByRole('button', { name: 'Copied' })).toHaveClass('copied-button')
    expect(screen.getByRole('status')).toHaveTextContent('Copied.')
    expect(screen.getByRole('status')).toHaveClass('visually-hidden')
    expect(await screen.findByRole('button', { name: 'Copy the analysis' }, { timeout: 3000 })).not.toHaveClass('copied-button')
    expect(screen.getByRole('status')).toHaveTextContent('')
  })

  it('a blocked copy says so in the language shown now, also after the language changes (review of PR 154)', async () => {
    const user = userEvent.setup() // before the clipboard below: user-event puts in a clipboard of its own
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('no')) }, configurable: true })
    document.execCommand = vi.fn(() => false)
    mockApi({ body: { analysis: 'המלצה:\nלא כדאי לערער.', has_grounds: false } })
    function ShownInLanguage() {
      useLanguage()
      return <AppealPage token="tok" />
    }
    render(
      <MemoryRouter initialEntries={['/appeal']}>
        <Routes><Route path="/appeal" element={<ShownInLanguage />} /></Routes>
      </MemoryRouter>,
    )
    await fillValid(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: 'Send for analysis' }))
    await user.click(await screen.findByRole('button', { name: 'Copy the analysis' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Your browser blocked copying. Select the text and copy it.')
    try {
      await loadLanguage('he')
      act(() => setLanguage('he', { remember: false }))
      expect(screen.getByRole('status')).toHaveTextContent('הדפדפן חסם את ההעתקה')
    } finally {
      act(() => setLanguage('en', { remember: false }))
    }
  })

  it('without grounds, Back, New appeal and Copy the analysis are in one row (review of PR 154)', async () => {
    const user = userEvent.setup()
    const result = await analyse(user, { analysis: 'המלצה:\nלא כדאי לערער.', has_grounds: false })
    const rows = result.querySelectorAll('.marker-footer')
    expect(rows).toHaveLength(1)
    const buttons = within(rows[0]).getAllByRole('button')
    expect(buttons).toHaveLength(3)
    ;['Back', 'New appeal', 'Copy the analysis'].forEach((name, i) => expect(buttons[i]).toHaveAccessibleName(name))
  })

  it('an answer without has_grounds (an older server) still offers the letter', async () => {
    const user = userEvent.setup()
    await analyse(user, { analysis: 'Ground 1: the proof is there.' })
    expect(screen.getByRole('button', { name: 'Write the appeal letter' })).toBeInTheDocument()
  })
})

// Bug AB#632 (review of PR 168): the daily AI quota and the per-minute limit are shared with the chat,
// and their 429 messages carry a number. In Hebrew the Appeal page shows them in Hebrew too.
describe('Appeal page in Hebrew', () => {
  afterEach(() => act(() => setLanguage('en', { remember: false })))

  it.each([
    [
      "You've used your 20 AI requests for today. They reset at midnight. The quick questions in a new chat still work.",
      "נוצלו כל 20 בקשות ה-AI של היום. הן מתחדשות בחצות. השאלות המהירות עדיין עובדות בשיחה חדשה.",
    ],
    ['Too many requests. Please wait 12 seconds and try again.', 'יותר מדי בקשות. כדאי לחכות 12 שניות ולנסות שוב.'],
  ])('a 429 with "%s" is shown in Hebrew', async (detail, hebrew) => {
    mockApi({ status: 429, body: { detail } })
    const user = userEvent.setup()
    function ShownInLanguage() {
      useLanguage()
      return <AppealPage token="tok" />
    }
    render(
      <MemoryRouter initialEntries={['/appeal']}>
        <Routes><Route path="/appeal" element={<ShownInLanguage />} /></Routes>
      </MemoryRouter>,
    )
    await fillValid(user)
    await user.click(screen.getByRole('button', { name: 'Review before sending' }))
    await user.click(screen.getByRole('checkbox'))
    await loadLanguage('he')
    act(() => setLanguage('he', { remember: false }))
    await user.click(screen.getByRole('button', { name: t('Send for analysis') }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(hebrew)
    expect(alert.textContent).not.toMatch(/[A-Za-z]{3}/) // no English words left (AI is not a word)
  })
})
