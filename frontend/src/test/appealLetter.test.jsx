// User Story 5.4.2 (AB#48): the appeal letter on the appeal page. The blanks for names, ID and date
// are filled in the browser and never sent.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import AppealPage from '../pages/AppealPage'
import { AI_TIMEOUT_MESSAGE, NO_ARGUMENTS_CODE, parseServerEvent, writeAppealLetter } from '../api'
import { fillBlanks, remainingBlanks, todayForLetter } from '../appeal/letter'

const BLANKS = ['[שם המרצה]', '[תאריך]', '[שם הסטודנט]', '[מספר זהות]']
const LETTER = [
  'תאריך: [תאריך]',
  '',
  'לכבוד',
  '[שם המרצה]',
  'הקורס: מבני נתונים',
  '',
  'שלום רב,',
  '',
  'אני מבקש בדיקה חוזרת.',
  '',
  '1. בסעיף 2 ההוכחה קיימת.',
  '',
  'בכבוד רב,',
  '[שם הסטודנט]',
  'ת.ז. [מספר זהות]',
].join('\n')
const ANALYSIS = 'Ground 1: the proof is there.'

function mockApi({ letterStatus = 200, letterBody } = {}) {
  const fn = vi.fn((url) => {
    if (url.endsWith('/api/tasks')) return Promise.resolve({ ok: true, status: 200, json: async () => [] })
    if (url.endsWith('/api/appeals/analyze')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ analysis: ANALYSIS }) })
    return Promise.resolve({
      ok: letterStatus < 400,
      status: letterStatus,
      json: async () => letterBody ?? { letter: LETTER, blanks: BLANKS },
    })
  })
  vi.stubGlobal('fetch', fn)
  return { letterCalls: () => fn.mock.calls.filter(([url]) => url.endsWith('/api/appeals/letter/stream')) }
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

beforeEach(() => vi.clearAllMocks())
afterEach(() => vi.unstubAllGlobals())

describe('letter helpers', () => {
  it('fills only the blanks that have a value, everywhere they appear', () => {
    const text = '[שם המרצה] ... [שם המרצה] ... [תאריך]'
    expect(fillBlanks(text, { '[שם המרצה]': ' ד"ר כהן ', '[תאריך]': '  ' })).toBe('ד"ר כהן ... ד"ר כהן ... [תאריך]')
    expect(remainingBlanks('x [תאריך] y', BLANKS)).toEqual(['[תאריך]'])
  })

  it('writes the date the Israeli way', () => {
    expect(todayForLetter(new Date(2026, 11, 2))).toBe('2.12.2026')
  })
})

describe('AppealPage letter (US 5.4.2)', () => {
  it('writes the letter from the same confirmed text and the analysis', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await reachResult(user)
    expect(api.letterCalls()).toHaveLength(0) // only on request

    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
    const text = await screen.findByLabelText('Letter text')
    expect(text).toHaveValue(LETTER)

    const [[, init]] = api.letterCalls()
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body)).toEqual({
      course: 'מבני נתונים',
      assignment: 'תרגיל בית 3',
      grader_comments: 'Missing proof.',
      my_answer: 'The proof is in line 4.',
      analysis: ANALYSIS,
      tone: 'formal',
      confirmed: true,
    })
    expect(screen.queryByRole('button', { name: 'Write the appeal letter' })).not.toBeInTheDocument()
  })

  it('fills the blanks on the page and never sends them', async () => {
    const api = mockApi()
    const user = userEvent.setup()
    renderPage()
    await reachResult(user)
    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
    await screen.findByLabelText('Letter text')

    const blanks = screen.getByRole('form', { name: 'Fill in the blanks' })
    expect(within(blanks).getByLabelText('Date')).toHaveValue(todayForLetter())
    await user.type(within(blanks).getByLabelText("Lecturer's name"), 'ד"ר כהן')
    await user.type(within(blanks).getByLabelText('Your name'), 'ישראל ישראלי')
    await user.click(within(blanks).getByRole('button', { name: 'Fill in' }))

    const value = screen.getByLabelText('Letter text').value
    expect(value).toContain('ד"ר כהן')
    expect(value).toContain('ישראל ישראלי')
    expect(value).toContain(todayForLetter())
    expect(value).toContain('[מספר זהות]') // left empty, so still a blank
    expect(screen.getByText(/Still to fill in: \[מספר זהות\]/)).toBeInTheDocument()

    // One request in total, made before anything was filled in.
    expect(api.letterCalls()).toHaveLength(1)
    expect(api.letterCalls()[0][1].body).not.toContain('ישראל ישראלי')
  })

  it('lets me edit the letter and copy it', async () => {
    mockApi()
    const writeText = vi.fn().mockResolvedValue(undefined)
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    renderPage()
    await reachResult(user)
    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
    const text = await screen.findByLabelText('Letter text')
    await user.type(text, '\nתודה מראש.')
    await user.click(screen.getByRole('button', { name: 'Copy letter' }))
    await user.click(screen.getByRole('button', { name: 'Copy anyway' })) // the blanks are still there (US 5.4.4)
    expect(writeText).toHaveBeenCalledWith(`${LETTER}\nתודה מראש.`)
    expect(screen.getByText(/^Copied\./)).toBeInTheDocument()
  })

  it('shows the server message when the letter fails, and lets me try again', async () => {
    mockApi({ letterStatus: 503, letterBody: { detail: 'The letter could not be written right now. Please try again.' } })
    const user = userEvent.setup()
    renderPage()
    await reachResult(user)
    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The letter could not be written right now.')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled() // US 5.1.3
  })

  it('an expired login goes to the sign-in page', async () => {
    mockApi({ letterStatus: 401 })
    const user = userEvent.setup()
    renderPage()
    await reachResult(user)
    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
    expect(await screen.findByText('Login page')).toBeInTheDocument()
  })
})

// US 5.4.3 (AB#49): the letter streams in, with a progress line, and only the finished one is editable.
function sseBody(blocks, { hold } = {}) {
  const encoder = new TextEncoder()
  let release
  const held = new Promise((resolve) => (release = resolve))
  const stream = new ReadableStream({
    async start(controller) {
      for (const [i, block] of blocks.entries()) {
        if (hold && i === hold) await held
        controller.enqueue(encoder.encode(block))
      }
      controller.close()
    },
  })
  return { stream, release }
}

const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
const BODY = { course: 'c', assignment: 'a', grader_comments: 'g', my_answer: 'm', confirmed: true }

describe('writeAppealLetter streaming (US 5.4.3)', () => {
  it('reports each part and resolves with the finished letter, even when events are split across reads', async () => {
    const whole = event('partial', { letter: 'L1' }) + event('partial', { letter: 'L12' }) + event('done', { letter: LETTER, blanks: BLANKS })
    const { stream } = sseBody([whole.slice(0, 15), whole.slice(15, 40), whole.slice(40)])
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, body: stream }))
    const parts = []
    const result = await writeAppealLetter('tok', BODY, { onPartial: (t) => parts.push(t) })
    expect(parts).toEqual(['L1', 'L12'])
    expect(result).toEqual({ letter: LETTER, blanks: BLANKS })
    expect(fetch.mock.calls[0][0]).toMatch(/\/api\/appeals\/letter\/stream$/)
  })

  it('an error event becomes a retryable error with the server message', async () => {
    const { stream } = sseBody([event('partial', { letter: 'L' }), event('error', { detail: 'Busy.', retryable: true })])
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, body: stream }))
    await expect(writeAppealLetter('tok', BODY)).rejects.toMatchObject({ message: 'Busy.', retryable: true })
  })

  it('an error event with no argument keeps its code and is not retryable (Bug AB#640)', async () => {
    const { stream } = sseBody([
      event('partial', { letter: 'L' }),
      event('error', { detail: 'No point worth arguing was found, so there is no appeal letter to write.', retryable: false, code: 'no_arguments' }),
    ])
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, body: stream }))
    await expect(writeAppealLetter('tok', BODY)).rejects.toMatchObject({ code: NO_ARGUMENTS_CODE, retryable: false })
  })

  it('a stream that ends without the letter is a retryable error', async () => {
    const { stream } = sseBody([event('partial', { letter: 'L' })])
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, body: stream }))
    await expect(writeAppealLetter('tok', BODY)).rejects.toMatchObject({ retryable: true })
  })

  it('gives up after the time limit, reading included', async () => {
    const { stream } = sseBody([event('partial', { letter: 'L' }), 'never'], { hold: 1 })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, body: stream }))
    await expect(writeAppealLetter('tok', BODY, { timeoutMs: 20 })).rejects.toMatchObject({
      message: AI_TIMEOUT_MESSAGE,
      retryable: true,
    })
  })

  it('a 429 before the stream keeps its message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429, json: async () => ({ detail: 'Daily limit.' }) }))
    await expect(writeAppealLetter('tok', BODY)).rejects.toMatchObject({ status: 429, message: 'Daily limit.' })
  })

  it('reads one event', () => {
    expect(parseServerEvent('event: done\ndata: {"a":1}')).toEqual({ name: 'done', data: { a: 1 } })
    expect(parseServerEvent(': comment')).toBeNull()
  })
})

describe('AppealPage letter progress (US 5.4.3)', () => {
  it('shows the seconds and the letter filling in, then the editable letter', async () => {
    const { stream, release } = sseBody(
      [event('partial', { letter: 'שלום רב, אני מבקש' }), event('done', { letter: LETTER, blanks: BLANKS })],
      { hold: 1 },
    )
    const fn = vi.fn((url) => {
      if (url.endsWith('/api/tasks')) return Promise.resolve({ ok: true, status: 200, json: async () => [] })
      if (url.endsWith('/api/appeals/analyze')) return Promise.resolve({ ok: true, status: 200, json: async () => ({ analysis: ANALYSIS }) })
      return Promise.resolve({ ok: true, status: 200, body: stream })
    })
    vi.stubGlobal('fetch', fn)
    const user = userEvent.setup()
    renderPage()
    await reachResult(user)
    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))

    expect(screen.getByText('Writing the letter…').closest('p')).toHaveTextContent(/Writing the letter… \d+ s/)
    const preview = await screen.findByRole('region', { name: 'Letter being written' })
    expect(preview).toHaveTextContent('שלום רב, אני מבקש')
    expect(screen.queryByLabelText('Letter text')).not.toBeInTheDocument() // not editable yet

    release()
    expect(await screen.findByLabelText('Letter text')).toHaveValue(LETTER)
    expect(screen.queryByRole('region', { name: 'Letter being written' })).not.toBeInTheDocument()
    expect(screen.queryByText('Writing the letter…')).not.toBeInTheDocument()
  })
})
