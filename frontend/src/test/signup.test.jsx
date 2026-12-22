// Sign-up page (US 1.1.5, AB#580).
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signInWithPassword: vi.fn() } } }))

import { PASSWORD_RULES, emailProblem, passwordProblem } from '../api'
import LoginPage from '../pages/LoginPage'
import SignupPage from '../pages/SignupPage'

const created = (email) => ({
  ok: true,
  status: 201,
  json: async () => ({ message: 'Account created. Check your email and click the verification link to finish.', email }),
})
const fail = (status, body = {}) => ({ ok: false, status, json: async () => body })

async function fillIn({ email = 'new@student.ac.il', password = 'Secret123', confirm = password } = {}) {
  render(<MemoryRouter><SignupPage /></MemoryRouter>)
  if (email) await userEvent.type(screen.getByLabelText('Email'), email)
  if (password) await userEvent.type(screen.getByLabelText('Password'), password)
  if (confirm) await userEvent.type(screen.getByLabelText('Repeat password'), confirm)
  await userEvent.click(screen.getByRole('button', { name: 'Create account' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  globalThis.fetch = vi.fn()
})

describe('SignupPage', () => {
  it('is linked from the sign-in page', () => {
    render(<MemoryRouter><LoginPage /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'Create account' })).toHaveAttribute('href', '/signup')
  })

  it('creates the account, then asks to confirm the email and links back to sign in', async () => {
    fetch.mockResolvedValue(created('new@student.ac.il'))
    await fillIn()

    expect(await screen.findByRole('heading', { name: 'Confirm your email' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('new@student.ac.il')
    expect(screen.getByRole('link', { name: 'Back to sign in' })).toHaveAttribute('href', '/login')

    const [url, init] = fetch.mock.calls[0]
    expect(url).toMatch(/\/api\/auth\/signup$/)
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ email: 'new@student.ac.il', password: 'Secret123' })
  })

  it('opens the form step by step: email, then password, then repeat, then Create account (review of #116)', async () => {
    render(<MemoryRouter><SignupPage /></MemoryRouter>)
    const pw = screen.getByLabelText('Password')
    const repeat = screen.getByLabelText('Repeat password')
    const create = screen.getByRole('button', { name: 'Create account' })
    expect(pw).toBeDisabled()
    expect(repeat).toBeDisabled()
    expect(create).toBeDisabled()
    expect(screen.getByText('Enter a valid email first.')).toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('Email'), 'new@student.ac.il')
    expect(pw).toBeEnabled()
    expect(repeat).toBeDisabled()
    expect(screen.getByText('First choose a password that meets every rule.')).toBeInTheDocument()

    await userEvent.type(pw, 'Secret123')
    expect(repeat).toBeEnabled()
    expect(create).toBeDisabled()

    await userEvent.type(repeat, 'Secret123')
    expect(screen.getByText('The passwords match.')).toBeInTheDocument()
    expect(create).toBeEnabled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ticks the password rules while typing', async () => {
    render(<MemoryRouter><SignupPage /></MemoryRouter>)
    await userEvent.type(screen.getByLabelText('Email'), 'new@student.ac.il')
    const rules = () => screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(rules()).toEqual(['○ At least 8 characters(missing)', '○ An uppercase letter (A-Z)(missing)', '○ A digit (0-9)(missing)'])
    await userEvent.type(screen.getByLabelText('Password'), 'secret1')
    expect(rules()).toEqual(['○ At least 8 characters(missing)', '○ An uppercase letter (A-Z)(missing)', '✓ A digit (0-9)(done)'])
    await userEvent.type(screen.getByLabelText('Password'), 'S')
    expect(rules().every((r) => r.startsWith('✓'))).toBe(true)
  })

  it('shows the email message under the email box while typing or after leaving it, and clears it when fixed', async () => {
    render(<MemoryRouter><SignupPage /></MemoryRouter>)
    const box = screen.getByLabelText('Email')
    await userEvent.type(box, 'student')
    expect(screen.queryByText('Please enter a valid email address.')).not.toBeInTheDocument() // still typing
    await userEvent.tab()
    expect(screen.getByText('Please enter a valid email address.')).toBeInTheDocument()
    expect(box).toHaveAttribute('aria-invalid', 'true')
    await userEvent.type(box, '@campus.ac.il')
    expect(screen.queryByText('Please enter a valid email address.')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Password')).toBeEnabled()
  })

  it('says at once when the two passwords differ, and locks Create account', async () => {
    render(<MemoryRouter><SignupPage /></MemoryRouter>)
    await userEvent.type(screen.getByLabelText('Email'), 'new@student.ac.il')
    await userEvent.type(screen.getByLabelText('Password'), 'Secret123')
    await userEvent.type(screen.getByLabelText('Repeat password'), 'Secret12')
    expect(screen.getByText('The two passwords do not match.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Repeat password'), '3')
    expect(screen.queryByText('The two passwords do not match.')).not.toBeInTheDocument()
    expect(screen.getByText('The passwords match.')).toBeInTheDocument()
  })

  it('never shows two messages for one field, and no message stays behind after a change (review of #116)', async () => {
    render(<MemoryRouter><SignupPage /></MemoryRouter>)
    const messages = () => screen.queryAllByText((_, el) => el?.classList?.contains('field-message')).map((el) => el.textContent)
    const steps = [
      ['Email', 'bad'], ['Email', '{Tab}'], ['Email', '@x.co'],
      ['Password', 'abc'], ['Password', 'DEFGH1'], ['Repeat password', 'abcDEF'],
      ['Password', '{Backspace}'], ['Password', '1'], ['Repeat password', 'GH1'],
    ]
    for (const [label, keys] of steps) {
      await userEvent.click(screen.getByLabelText(label))
      await userEvent.keyboard(keys)
      const shown = messages()
      expect(new Set(shown).size).toBe(shown.length) // the same message never twice
      expect(shown.length).toBeLessThanOrEqual(3) // at most one per field
      expect(screen.queryByText(PASSWORD_RULES)).not.toBeInTheDocument() // the long rule text is now the checklist
      expect(screen.queryByRole('alert')).not.toBeInTheDocument() // the alert is only for the server
    }
    expect(screen.getByText('The passwords match.')).toBeInTheDocument()
  })

  it("clears the server's message when a field changes", async () => {
    fetch.mockResolvedValue(fail(400, { detail: 'An account with this email already exists. Try logging in instead.' }))
    await fillIn()
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Email'), 'x')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it("shows the server's message when the server finds the password weak", async () => {
    fetch.mockResolvedValue(fail(422, { detail: [{ loc: ['body', 'password'], msg: 'Value error, ...' }] }))
    await fillIn()
    expect(await screen.findByRole('alert')).toHaveTextContent(PASSWORD_RULES)
  })

  it("shows the server's message for an email that is already registered, and keeps the form", async () => {
    fetch.mockResolvedValue(fail(400, { detail: 'An account with this email already exists. Try logging in instead.' }))
    await fillIn()
    expect(await screen.findByRole('alert')).toHaveTextContent('An account with this email already exists. Try logging in instead.')
    expect(screen.getByLabelText('Email')).toHaveValue('new@student.ac.il')
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled()
  })

  it("shows the server's message after too many attempts", async () => {
    fetch.mockResolvedValue(fail(429, { detail: 'Too many attempts. Please wait a minute and try again.' }))
    await fillIn()
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts. Please wait a minute and try again.')
  })

  it('shows a clear message for a server error or no connection', async () => {
    fetch.mockResolvedValueOnce(fail(502, { detail: 'Bad gateway' }))
    await fillIn()
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not create the account. Please try again later.')

    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server.')
  })
})

describe('sign-up checks in the browser, same rules as the server', () => {
  it.each([
    ['Secret123', ''],
    ['secret123', PASSWORD_RULES], // no uppercase letter
    ['SecretABC', PASSWORD_RULES], // no digit
    ['Sec123', PASSWORD_RULES], // shorter than 8
    ['A1' + 'א'.repeat(36), 'Password must be at most 72 bytes long'], // 38 characters, 74 bytes
  ])('password %j', (password, message) => {
    expect(passwordProblem(password)).toBe(message)
  })

  it.each([
    ['student@campus.ac.il', ''],
    ['  student@campus.ac.il ', ''],
    ['student', 'Please enter a valid email address.'],
    ['student@campus', 'Please enter a valid email address.'],
    ['a b@campus.ac.il', 'Please enter a valid email address.'],
  ])('email %j', (email, message) => {
    expect(emailProblem(email)).toBe(message)
  })
})
