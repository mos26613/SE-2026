// Password reset pages (US 1.1.3, AB#189).
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut: vi.fn().mockResolvedValue({}),
    },
  },
}))

import ForgotPasswordPage from '../pages/ForgotPasswordPage'
import ResetPasswordPage from '../pages/ResetPasswordPage'
import { supabase } from '../supabase'

const ok = (body) => ({ ok: true, status: 200, json: async () => body })
const fail = (status, body = {}) => ({ ok: false, status, json: async () => body })

beforeEach(() => {
  vi.clearAllMocks()
  window.location.hash = ''
  globalThis.fetch = vi.fn()
})

describe('ForgotPasswordPage', () => {
  it('sends the email and shows the generic message', async () => {
    fetch.mockResolvedValue(ok({ message: 'If an account exists for this email, a password reset link has been sent.' }))
    render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>)
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.com')
    await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
    expect(await screen.findByRole('status')).toHaveTextContent('If an account exists')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ email: 'a@example.com' })
  })

  it('shows the wait message when rate limited', async () => {
    fetch.mockResolvedValue(fail(429, { detail: 'Too many attempts. Please wait a minute and try again.' }))
    render(<MemoryRouter><ForgotPasswordPage /></MemoryRouter>)
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.com')
    await userEvent.click(screen.getByRole('button', { name: 'Send reset link' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts')
  })
})

describe('ResetPasswordPage', () => {
  function withRecoverySession() {
    supabase.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'recovery-token' } } })
  }

  async function fill(password, repeat = password) {
    await userEvent.type(await screen.findByLabelText('New password'), password)
    await userEvent.type(screen.getByLabelText('Repeat new password'), repeat)
    await userEvent.click(screen.getByRole('button', { name: 'Change password' }))
  }

  it('sends the recovery token with the new password and signs out this browser', async () => {
    withRecoverySession()
    fetch.mockResolvedValue(ok({ message: 'Password changed.' }))
    render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>)
    await fill('NewSecret456')
    expect(await screen.findByText(/signed out on all devices/)).toBeInTheDocument()
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ access_token: 'recovery-token', password: 'NewSecret456' })
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('does not call the server when the two passwords differ', async () => {
    withRecoverySession()
    render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>)
    await fill('NewSecret456', 'Different789')
    expect(await screen.findByRole('alert')).toHaveTextContent('do not match')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shows the server reason when the link expired while typing', async () => {
    withRecoverySession()
    fetch.mockResolvedValue(fail(400, { detail: 'This reset link is invalid or has expired. Please request a new one.' }))
    render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>)
    await fill('NewSecret456')
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or has expired')
  })

  it('offers a new link when opened without a valid recovery link', async () => {
    supabase.auth.getSession.mockResolvedValue({ data: { session: null } })
    render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>)
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or has expired')
    expect(screen.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', '/forgot-password')
  })

  it('treats an expired link from Supabase (error in the address) as invalid', async () => {
    window.location.hash = '#error=access_denied&error_code=otp_expired'
    withRecoverySession() // even with a session the error in the address wins
    render(<MemoryRouter><ResetPasswordPage /></MemoryRouter>)
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or has expired')
  })
})
