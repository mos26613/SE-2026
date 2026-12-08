// Routing: signed-out students see the sign-in page, signed-in students the dashboard.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const session = { current: null }
vi.mock('../supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: session.current } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut: vi.fn(),
      signInWithPassword: vi.fn(),
    },
  },
}))

import App from '../App'

afterEach(() => vi.unstubAllGlobals())

describe('App routing', () => {
  it('sends a signed-out student to the sign-in page', async () => {
    session.current = null
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument()
  })

  it('shows the dashboard to a signed-in student', async () => {
    session.current = { access_token: 'tok' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ tasks: [], summary: null }) }))
    render(<MemoryRouter initialEntries={['/login']}><App /></MemoryRouter>)
    expect(await screen.findByRole('heading', { name: 'My tasks' })).toBeInTheDocument()
    expect(await screen.findByText('No tasks yet')).toBeInTheDocument()
  })

  // US 4.1.2: these pages are not in the first download, and still open when the student goes there.
  it.each([
    ['/redact', 'heading', /Hide personal information/i],
    ['/forgot-password', 'button', /send/i],
  ])('loads %s when it is opened', async (path, role, name) => {
    session.current = { access_token: 'tok' }
    render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
    expect(await screen.findByRole(role, { name })).toBeInTheDocument()
  })

  // US 1.1.5: the sign-up page is for signed-out students; a signed-in one goes to the dashboard.
  it('opens the sign-up page for a signed-out student', async () => {
    session.current = null
    render(<MemoryRouter initialEntries={['/signup']}><App /></MemoryRouter>)
    expect(await screen.findByRole('heading', { name: 'Create account' })).toBeInTheDocument()
  })

  it('sends a signed-in student from the sign-up page to the dashboard', async () => {
    session.current = { access_token: 'tok' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ tasks: [], summary: null }) }))
    render(<MemoryRouter initialEntries={['/signup']}><App /></MemoryRouter>)
    expect(await screen.findByRole('heading', { name: 'My tasks' })).toBeInTheDocument()
  })
})
