// User Story 5.4.4 (AB#50): edit the appeal letter, copy it with one button, and write it again as a
// formal or a brief letter. The blanks (names, ID, date) are filled in the browser and never sent.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import AppealLetter from '../components/AppealLetter'
import AppealPage from '../pages/AppealPage'
import { todayForLetter } from '../appeal/letter'

const BLANKS = ['[שם המרצה]', '[תאריך]', '[שם הסטודנט]', '[מספר זהות]']
const frame = (body) => ['תאריך: [תאריך]', 'לכבוד', '[שם המרצה]', 'שלום רב,', body, 'בכבוד רב,', '[שם הסטודנט]', 'ת.ז. [מספר זהות]'].join('\n')
const FORMAL = frame('1. טענה ארוכה ומפורטת.\n\n2. טענה שנייה.')
const BRIEF = frame('1. טענה קצרה.')
const NO_BLANKS = 'שלום רב,\nטענה.\nבכבוד רב,\nישראל'
const ANALYSIS = 'Ground 1: the proof is there.'

// The letter endpoint answers with `letters` in order (an { status, detail } is an error); the last one repeats.
// A Server-Sent Events body with one error event, as /letter/stream ends when it cannot write the letter.
function streamOf(error) {
  const bytes = new TextEncoder().encode(`event: error\ndata: ${JSON.stringify(error)}\n\n`)
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

function mockApi(...letters) {
  const queue = letters.length ? letters : [FORMAL]
  let release = null
  const fn = vi.fn(async (url, init) => {
    if (url.endsWith('/api/tasks')) return { ok: true, status: 200, json: async () => [] }
    if (url.endsWith('/api/appeals/analyze')) return { ok: true, status: 200, json: async () => ({ analysis: ANALYSIS }) }
    const next = queue.length > 1 ? queue.shift() : queue[0]
    if (next === 'hold') {
      await new Promise((resolve) => (release = resolve))
      return { ok: true, status: 200, json: async () => ({ letter: BRIEF, blanks: BLANKS }) }
    }
    if (next?.streamError) return { ok: true, status: 200, body: streamOf(next.streamError) }
    if (typeof next === 'object') return { ok: false, status: next.status, json: async () => ({ detail: next.detail }) }
    return { ok: true, status: 200, json: async () => ({ letter: next, blanks: BLANKS }) }
  })
  vi.stubGlobal('fetch', fn)
  const calls = () => fn.mock.calls.filter(([url]) => url.endsWith('/api/appeals/letter/stream'))
  return {
    calls,
    bodies: () => calls().map(([, init]) => JSON.parse(init.body)),
    release: () => act(async () => release()),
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

async function reachResult(user) {
  await user.type(screen.getByLabelText('Course'), 'מבני נתונים')
  await user.type(screen.getByLabelText('Assignment or exam'), 'תרגיל בית 3')
  await user.type(screen.getByLabelText("The grader's comments"), 'Missing proof.')
  await user.type(screen.getByLabelText('Why I think I deserve the points'), 'The proof is in line 4.')
  await user.click(screen.getByRole('button', { name: 'Review before sending' }))
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: 'Send for analysis' }))
  await screen.findByText(ANALYSIS)
}

async function writeFirst(user, { tone } = {}) {
  renderPage()
  await reachResult(user)
  if (tone) await user.click(screen.getByRole('radio', { name: new RegExp(tone) }))
  await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
  return screen.findByLabelText('Letter text')
}

async function fillIn(user, values) {
  const form = screen.getByRole('form', { name: 'Fill in the blanks' })
  for (const [label, value] of Object.entries(values)) {
    await user.clear(within(form).getByLabelText(label))
    await user.type(within(form).getByLabelText(label), value)
  }
  await user.click(within(form).getByRole('button', { name: 'Fill in' }))
}

const ALL = { "Lecturer's name": 'ד"ר כהן', 'Your name': 'ישראל ישראלי', 'Your ID number': '123456789' }
const letterText = () => screen.getByLabelText('Letter text')

let writeText
let clipboard // what navigator.clipboard is during a test
beforeEach(() => {
  vi.clearAllMocks()
  writeText = vi.fn().mockResolvedValue(undefined)
  clipboard = { writeText }
})
// user-event puts its own clipboard in place on setup(): ours goes in after it.
function setup(options) {
  const user = userEvent.setup(options)
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
  return user
}
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  delete document.execCommand
})

describe('edit and copy (AB#175, AB#176)', () => {
  it('copies exactly the letter as edited, and says so', async () => {
    mockApi()
    const user = setup()
    await writeFirst(user)
    await fillIn(user, ALL)
    await user.clear(letterText())
    await user.type(letterText(), 'מכתב שכתבתי בעצמי')
    await user.click(screen.getByRole('button', { name: 'Copy letter' }))
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith('מכתב שכתבתי בעצמי')
    expect(screen.getByText('Copied. You can paste it into an email or Moodle.')).toBeInTheDocument()
  })

  it('copies the filled-in letter at once when no blanks are left', async () => {
    mockApi()
    const user = setup()
    await writeFirst(user)
    await fillIn(user, ALL)
    await user.click(screen.getByRole('button', { name: 'Copy letter' }))
    const copied = writeText.mock.calls[0][0]
    expect(copied).toContain('ישראל ישראלי')
    expect(copied).toContain(todayForLetter())
    expect(copied).not.toMatch(/\[[^\]]+\]/)
    expect(screen.queryByRole('button', { name: 'Copy anyway' })).not.toBeInTheDocument()
  })

  it('with blanks left, asks before copying', async () => {
    mockApi()
    const user = setup()
    await writeFirst(user)
    await user.click(screen.getByRole('button', { name: 'Copy letter' }))
    expect(writeText).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent("Not filled in yet: Lecturer's name, Date, Your name, Your ID number. Copy the letter anyway?")

    await user.click(screen.getByRole('button', { name: 'Fill them in first' }))
    expect(writeText).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(within(screen.getByRole('form', { name: 'Fill in the blanks' })).getByLabelText("Lecturer's name")).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Copy letter' }))
    await user.click(screen.getByRole('button', { name: 'Copy anyway' }))
    expect(writeText).toHaveBeenCalledWith(FORMAL)
  })

  it('says clearly when the browser blocks copying, and selects the letter', async () => {
    writeText.mockRejectedValue(new DOMException('denied', 'NotAllowedError'))
    document.execCommand = vi.fn(() => false)
    render(<AppealLetter letter={NO_BLANKS} blanks={BLANKS} />)
    const user = setup()
    await user.click(screen.getByRole('button', { name: 'Copy letter' }))
    const message = screen.getByText(/Your browser blocked copying/)
    expect(message).toHaveTextContent('The letter is selected: press Ctrl+C (⌘C on a Mac) to copy it.')
    expect(message).toHaveClass('error-text')
    const box = letterText()
    expect(box).toHaveFocus()
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, NO_BLANKS.length])
  })

  it('without the Clipboard API (not a secure page), falls back to the copy command', async () => {
    clipboard = undefined
    document.execCommand = vi.fn(() => true)
    render(<AppealLetter letter={NO_BLANKS} blanks={BLANKS} />)
    await setup().click(screen.getByRole('button', { name: 'Copy letter' }))
    expect(document.execCommand).toHaveBeenCalledWith('copy')
    expect(screen.getByText(/^Copied\./)).toBeInTheDocument()
  })

  it('with no way to copy at all, still says so instead of failing silently', async () => {
    clipboard = undefined
    render(<AppealLetter letter={NO_BLANKS} blanks={BLANKS} />)
    await setup().click(screen.getByRole('button', { name: 'Copy letter' }))
    expect(screen.getByText(/Your browser blocked copying/)).toBeInTheDocument()
  })

  it('"Copied." goes away after a few seconds, and when the letter changes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    render(<AppealLetter letter={NO_BLANKS} blanks={BLANKS} />)
    const user = setup({ advanceTimers: vi.advanceTimersByTime })
    await user.click(screen.getByRole('button', { name: 'Copy letter' }))
    expect(screen.getByText(/^Copied\./)).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(4000))
    expect(screen.queryByText(/^Copied\./)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Copy letter' }))
    fireEvent.change(letterText(), { target: { value: 'אחר' } })
    expect(screen.queryByText(/^Copied\./)).not.toBeInTheDocument()
  })
})

describe('write again in another tone (AB#177)', () => {
  it('sends the tone chosen before the first letter', async () => {
    const api = mockApi(BRIEF)
    const user = setup()
    expect(await writeFirst(user, { tone: 'Brief' })).toHaveValue(BRIEF)
    expect(api.bodies()[0].tone).toBe('brief')
  })

  it('is formal unless the student picks brief', async () => {
    const api = mockApi()
    const user = setup()
    await writeFirst(user)
    expect(api.bodies()[0].tone).toBe('formal')
  })

  it('writes the letter again as a brief one, keeping the filled blanks and never sending them', async () => {
    const api = mockApi(FORMAL, BRIEF)
    const user = setup()
    await writeFirst(user)
    await fillIn(user, ALL)
    await user.click(screen.getByRole('radio', { name: /Brief/ }))
    await user.click(screen.getByRole('button', { name: 'Write again' }))

    await waitFor(() => expect(letterText().value).toContain('טענה קצרה'))
    const value = letterText().value
    expect(value).toContain('ישראל ישראלי')
    expect(value).toContain('123456789')
    expect(value).toContain('ד"ר כהן')
    expect(value).toContain(todayForLetter())
    expect(screen.queryByRole('form', { name: 'Fill in the blanks' })).not.toBeInTheDocument()

    const [first, second] = api.bodies()
    expect(second).toEqual({ ...first, tone: 'brief' })
    for (const body of api.calls().map(([, init]) => init.body)) {
      expect(body).not.toContain('ישראל ישראלי')
      expect(body).not.toContain('123456789')
      expect(body).not.toContain('כהן')
    }
  })

  it('asks before replacing a letter the student changed, and keeps it on "Keep my letter"', async () => {
    const api = mockApi(FORMAL, BRIEF)
    const user = setup()
    await writeFirst(user)
    await user.type(letterText(), '\nתוספת שלי')
    await user.click(screen.getByRole('button', { name: 'Write again' }))
    expect(screen.getByRole('alert')).toHaveTextContent('You changed this letter. A new letter replaces your changes')
    await user.click(screen.getByRole('button', { name: 'Keep my letter' }))
    expect(api.calls()).toHaveLength(1)
    expect(letterText()).toHaveValue(`${FORMAL}\nתוספת שלי`)

    await user.click(screen.getByRole('button', { name: 'Write again' }))
    await user.click(screen.getByRole('button', { name: 'Write a new letter' }))
    await waitFor(() => expect(letterText()).toHaveValue(BRIEF))
    expect(api.calls()).toHaveLength(2)
  })

  it('filling in the blanks alone is not a change to ask about', async () => {
    const api = mockApi(FORMAL, BRIEF)
    const user = setup()
    await writeFirst(user)
    await fillIn(user, ALL)
    await user.click(screen.getByRole('button', { name: 'Write again' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await waitFor(() => expect(api.calls()).toHaveLength(2))
  })

  it('when writing again fails, the edited letter is still there with the error', async () => {
    mockApi(FORMAL, { status: 503, detail: 'The letter could not be written right now. Please try again.' })
    const user = setup()
    await writeFirst(user)
    await user.type(letterText(), '\nתוספת שלי')
    await user.click(screen.getByRole('button', { name: 'Write again' }))
    await user.click(screen.getByRole('button', { name: 'Write a new letter' }))
    expect(await screen.findByText('The letter could not be written right now. Please try again.')).toBeInTheDocument()
    expect(letterText()).toHaveValue(`${FORMAL}\nתוספת שלי`)
    expect(screen.getByRole('button', { name: 'Write again' })).toBeEnabled()
  })

  it('when writing again fails, the style goes back to the letter on the page and the error is next to the button (Bug AB#640)', async () => {
    mockApi(FORMAL, { status: 503, detail: 'The letter could not be written right now. Please try again.' })
    const user = setup()
    await writeFirst(user)
    await user.click(screen.getByRole('radio', { name: /Brief/ }))
    await user.click(screen.getByRole('button', { name: 'Write again' }))
    const error = await screen.findByText('The letter could not be written right now. Please try again.')
    expect(screen.getByRole('radio', { name: /Formal/ })).toBeChecked() // the letter shown is the formal one
    // The error is inside the letter's section, after the "Write again" button.
    const letter = screen.getByRole('region', { name: 'Appeal letter' })
    expect(letter).toContainElement(error)
    const button = within(letter).getByRole('button', { name: 'Write again' })
    expect(button.compareDocumentPosition(error) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a letter with no argument is not offered again: the analysis can be copied instead (Bug AB#640)', async () => {
    // As the real server answers: the stream ends with an error event that has the no_arguments code.
    mockApi({
      streamError: {
        detail: 'No point worth arguing was found, so there is no appeal letter to write.',
        retryable: false,
        code: 'no_arguments',
      },
    })
    const user = setup()
    renderPage()
    await reachResult(user)
    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
    expect(await screen.findByText('No point worth arguing was found, so there is no appeal letter to write.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Write the appeal letter' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Copy the analysis' })).toBeInTheDocument()
  })

  it('a 422 is a check of the form, not "no argument": the letter stays on offer (Bug AB#640)', async () => {
    mockApi({ status: 422, detail: 'The analysis is too long.' })
    const user = setup()
    renderPage()
    await reachResult(user)
    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
    expect(await screen.findByText('The analysis is too long.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Copy the analysis' })).not.toBeInTheDocument()
  })

  it('"New appeal" asks first, and "Keep this appeal" keeps the letter (Bug AB#640)', async () => {
    mockApi()
    const user = setup()
    await writeFirst(user)
    await user.type(letterText(), '\nתוספת שלי')
    await user.click(screen.getByRole('button', { name: 'New appeal' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Start a new appeal?')
    await user.click(screen.getByRole('button', { name: 'Keep this appeal' }))
    expect(letterText()).toHaveValue(`${FORMAL}\nתוספת שלי`)
    expect(screen.queryByText(/Start a new appeal\?/)).not.toBeInTheDocument()
  })

  it('while the new letter is written, nothing can be sent twice', async () => {
    const api = mockApi(FORMAL, 'hold')
    const user = setup()
    await writeFirst(user)
    await user.click(screen.getByRole('button', { name: 'Write again' }))
    expect(await screen.findByText('Writing the letter…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Write again' })).toBeDisabled()
    for (const radio of screen.getAllByRole('radio')) expect(radio).toBeDisabled()
    await api.release()
    await waitFor(() => expect(letterText()).toHaveValue(BRIEF))
    expect(api.calls()).toHaveLength(2)
  })

  it('an expired login while writing again goes to the sign-in page', async () => {
    mockApi(FORMAL, { status: 401 })
    const user = setup()
    await writeFirst(user)
    await user.click(screen.getByRole('button', { name: 'Write again' }))
    expect(await screen.findByText('Login page')).toBeInTheDocument()
  })

  it('"New appeal" forgets the filled blanks and the tone', async () => {
    const api = mockApi()
    const user = setup()
    await writeFirst(user, { tone: 'Brief' })
    await fillIn(user, ALL)
    await user.click(screen.getByRole('button', { name: 'New appeal' }))
    await user.click(screen.getByRole('button', { name: 'Start a new appeal' })) // it asks first (Bug AB#640)
    await reachResult(user)
    expect(screen.getByRole('radio', { name: /Formal/ })).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
    expect(await screen.findByLabelText('Letter text')).toHaveValue(FORMAL)
    expect(api.bodies()[1].tone).toBe('formal')
  })
})
