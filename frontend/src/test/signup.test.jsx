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

  it('checks a weak password in the browser and sends nothing', async () => {
    await fillIn({ password: 'secret12' })
    expect(await screen.findByRole('alert')).toHaveTextContent(PASSWORD_RULES)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shows the password rule once: as a hint, or as the error instead of it (Bug 605)', async () => {
    render(<MemoryRouter><SignupPage /></MemoryRouter>)
    expect(screen.getAllByText(PASSWORD_RULES)).toHaveLength(1) // the hint, before any error
    await userEvent.type(screen.getByLabelText('Email'), 'new@student.ac.il')
    await userEvent.type(screen.getByLabelText('Password'), 'abc')
    await userEvent.type(screen.getByLabelText('Repeat password'), 'abc')
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(PASSWORD_RULES)
    expect(screen.getAllByText(PASSWORD_RULES)).toHaveLength(1) // the error only

    // Another error (the passwords differ) brings the hint back next to it.
    await userEvent.clear(screen.getByLabelText('Password'))
    await userEvent.type(screen.getByLabelText('Password'), 'Secret123')
    await userEvent.click(screen.getByRole('button', { name: 'Create account' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The two passwords do not match.')
    expect(screen.getAllByText(PASSWORD_RULES)).toHaveLength(1)
  })

  it('checks the email in the browser and sends nothing', async () => {
    await fillIn({ email: 'not-an-email' })
    expect(await screen.findByRole('alert')).toHaveTextContent('Please enter a valid email address.')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('asks for the same password twice', async () => {
    await fillIn({ confirm: 'Secret124' })
    expect(await screen.findByRole('alert')).toHaveTextContent('The two passwords do not match.')
    expect(fetch).not.toHaveBeenCalled()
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
