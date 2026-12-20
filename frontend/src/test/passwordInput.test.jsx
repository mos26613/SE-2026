// Bug AB#620: the eye button next to every password box.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import PasswordInput from '../components/PasswordInput'
import LoginPage from '../pages/LoginPage'

describe('PasswordInput', () => {
  it('starts hidden, and the eye button shows and hides the password', async () => {
    render(<PasswordInput label="Password" defaultValue="secret-1" />)
    const box = screen.getByLabelText('Password')
    expect(box).toHaveAttribute('type', 'password')

    await userEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(box).toHaveAttribute('type', 'text')
    expect(box).toHaveValue('secret-1')
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(box).toHaveAttribute('type', 'password')
  })

  it('does not submit the form', async () => {
    let submitted = false
    render(<form onSubmit={(e) => { e.preventDefault(); submitted = true }}><PasswordInput label="Password" /></form>)
    await userEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(submitted).toBe(false)
  })

  it('is on the sign-in page', () => {
    render(<MemoryRouter><LoginPage /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Show password' })).toBeInTheDocument()
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password')
  })
})
