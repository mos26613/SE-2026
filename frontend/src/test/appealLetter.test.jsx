// User Story 5.4.2 (AB#48): the appeal letter on the appeal page. The blanks for names, ID and date
// are filled in the browser and never sent.
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import AppealPage from '../pages/AppealPage'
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
  return { letterCalls: () => fn.mock.calls.filter(([url]) => url.endsWith('/api/appeals/letter')) }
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
  await user.type(screen.getByLabelText('My answer'), 'The proof is in line 4.')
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
    expect(writeText).toHaveBeenCalledWith(`${LETTER}\nתודה מראש.`)
    expect(screen.getByText('Copied.')).toBeInTheDocument()
  })

  it('shows the server message when the letter fails, and lets me try again', async () => {
    mockApi({ letterStatus: 503, letterBody: { detail: 'The letter could not be written right now. Please try again.' } })
    const user = userEvent.setup()
    renderPage()
    await reachResult(user)
    await user.click(screen.getByRole('button', { name: 'Write the appeal letter' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The letter could not be written right now.')
    expect(screen.getByRole('button', { name: 'Write the appeal letter' })).toBeEnabled()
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
