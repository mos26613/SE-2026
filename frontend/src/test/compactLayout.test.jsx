// User Story 4.1.7 (AB#672): the app-style layout of phones and tablets. The desktop layout has its own tests.
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: {
    auth: {
      getSession: vi.fn(async () => ({ data: { session: { access_token: 'tok' } } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      signOut: vi.fn().mockResolvedValue({}),
    },
  },
}))

import App from '../App'
import { COMPACT_QUERY } from '../compact/useCompact'
import { getLanguage, setLanguage } from '../i18n'
import { supabase } from '../supabase'

const HOUR = 60 * 60 * 1000
const inHours = (hours) => new Date(Date.now() + hours * HOUR).toISOString()
const TASKS = [
  { moodle_id: '1', title: 'Late quiz', course_name: 'Physics', due_date: inHours(-5), status: 'open' },
  { moodle_id: '2', title: 'Handed in', course_name: 'Physics', due_date: inHours(-30), status: 'done' },
  { moodle_id: '3', title: 'Lab report', course_name: 'Physics', due_date: inHours(6), status: 'open' },
  { moodle_id: '4', title: 'Homework 3', course_name: 'Algorithms', due_date: inHours(24 * 4), status: 'open' },
  { moodle_id: '5', title: 'Final project', course_name: 'Algorithms', due_date: inHours(24 * 20), status: 'open' },
]

/** A screen for which the compact media query answers `compact`; every other query answers no. */
function screenIs(compact) {
  vi.stubGlobal('matchMedia', (query) => ({
    matches: query === COMPACT_QUERY && compact,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

function open(path = '/') {
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
}

const menu = () => screen.findByRole('navigation', { name: 'Main menu' })
const chip = (name) => screen.getByRole('button', { name })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  screenIs(true)
  vi.stubGlobal('scrollTo', vi.fn())
  vi.stubGlobal('fetch', vi.fn(async (url) => ({
    ok: true,
    status: 200,
    json: async () => (String(url).includes('/search')
      ? TASKS.filter((task) => task.title === 'Lab report')
      : { tasks: TASKS, summary: null, trash: [] }),
  })))
})
afterEach(() => {
  setLanguage('en', { remember: false })
  vi.unstubAllGlobals()
})

describe('the menu bar', () => {
  it('replaces the desktop header, and marks the current page', async () => {
    open()
    const bar = await menu()
    expect(within(bar).getAllByRole('link').map((a) => a.textContent)).toEqual(['Tasks', 'Calendar', 'Appeal', 'Trash'])
    expect(within(bar).getByRole('link', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByText('Late quiz')).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Dashboard' })).not.toBeInTheDocument()
    expect(document.documentElement.dataset.compact).toBe('page')
  })

  it('is not there on a computer, where nothing changes', async () => {
    screenIs(false)
    open()
    expect(await screen.findByRole('navigation', { name: 'Dashboard' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Main menu' })).not.toBeInTheDocument()
    expect(document.documentElement.dataset.compact).toBeUndefined()
  })

  it('goes to another page, where it stays', async () => {
    open()
    await userEvent.click(within(await menu()).getByRole('link', { name: 'Trash' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Trash' })).toBeInTheDocument()
    expect(within(await menu()).getByRole('link', { name: 'Trash' })).toHaveAttribute('aria-current', 'page')
  })

  it('opens and closes the assistant on every page, with no corner button', async () => {
    open('/appeal')
    const button = within(await menu()).getByRole('button', { name: 'AI Assistant' })
    expect(screen.queryByRole('button', { name: 'Open the study assistant' })).not.toBeInTheDocument()
    await userEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(document.documentElement.dataset.compact).toBe('chat')
    // The keyboard would cover half of the screen: it waits for a tap on the box.
    expect(document.activeElement?.tagName).not.toBe('TEXTAREA')
    await userEvent.click(screen.getByRole('button', { name: 'Close the study assistant' }))
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(document.documentElement.dataset.compact).toBe('page')
  })
})

// User Story 4.1.8 (AB#674). jsdom does not load compact.css, which shows this button only on a tablet.
describe('the round menu button of the tablet', () => {
  it('opens the links, and a link or a tap outside closes them', async () => {
    const { container } = open()
    const bar = await menu()
    expect(bar).not.toHaveAttribute('data-open')
    await userEvent.click(chip('Open the menu'))
    expect(bar).toHaveAttribute('data-open')
    await userEvent.click(container.querySelector('.nav-shade'))
    expect(bar).not.toHaveAttribute('data-open')
    await userEvent.click(chip('Open the menu'))
    await userEvent.click(within(bar).getByRole('link', { name: 'Trash' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Trash' })).toBeInTheDocument()
    expect(await menu()).not.toHaveAttribute('data-open')
  })

  it('closes with Escape and gives the focus back to the button', async () => {
    open()
    await menu()
    await userEvent.click(chip('Open the menu'))
    await userEvent.keyboard('{Escape}')
    expect(chip('Open the menu')).toHaveFocus()
    expect(await menu()).not.toHaveAttribute('data-open')
  })

  it('makes room for the assistant, and comes back when it closes', async () => {
    open()
    const bar = await menu()
    await userEvent.click(chip('Open the menu'))
    await userEvent.click(within(bar).getByRole('button', { name: 'AI Assistant' }))
    expect(screen.queryByRole('button', { name: /the menu$/ })).not.toBeInTheDocument()
    await userEvent.click(chip('Close the study assistant'))
    expect(chip('Open the menu')).toBeInTheDocument()
  })
})

describe('the filters', () => {
  it('shows the counts as filters: open tasks only', async () => {
    open()
    await screen.findByText('Late quiz')
    const row = screen.getByRole('group', { name: 'Filter' })
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'All 4 open', 'Overdue 1', '24 hours 1', 'This week 2', 'This month 3',
    ])
    await userEvent.click(chip('Overdue 1'))
    expect(chip('Overdue 1')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Late quiz')).toBeInTheDocument()
    expect(screen.queryByText('Lab report')).not.toBeInTheDocument()
    expect(screen.queryByText('Handed in')).not.toBeInTheDocument()
  })

  it('chooses a course in the panel, and a tap on its tag removes it', async () => {
    open()
    await screen.findByText('Late quiz')
    await userEvent.click(chip('All filters'))
    const panel = screen.getByRole('dialog', { name: 'Filter' })
    await userEvent.click(within(panel).getByRole('button', { name: 'Algorithms' }))
    await userEvent.click(within(panel).getByRole('button', { name: 'Show 2 open tasks' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByText('Late quiz')).not.toBeInTheDocument()
    await userEvent.click(chip('Remove the filter: Algorithms'))
    expect(screen.getByText('Late quiz')).toBeInTheDocument()
    expect(chip('All 4 open')).toHaveAttribute('aria-pressed', 'true')
  })

  it('clears everything from the panel', async () => {
    open('/?due=today')
    await screen.findByRole('button', { name: 'Remove the filter: Today' })
    await userEvent.click(chip('All filters'))
    await userEvent.click(chip('Clear'))
    expect(chip('Show 4 open tasks')).toBeInTheDocument()
    expect(chip('All 4 open')).toBeInTheDocument()
  })
})

describe('Overdue and 24 hours in the filter buttons', () => {
  const when = () => within(screen.getByRole('group', { name: 'Filter by deadline' })).getAllByRole('button')
  const pressed = () => when().filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent)

  it('are in the panel, with the chosen one marked', async () => {
    open()
    await screen.findByText('Late quiz')
    await userEvent.click(chip('24 hours 1'))
    await userEvent.click(chip('All filters'))
    expect(when().map((b) => b.textContent)).toEqual(['All', 'Overdue', '24 hours', 'Today', 'This week', 'This month', 'Custom'])
    expect(pressed()).toEqual(['24 hours'])
  })

  it('are on a computer only while a link turns one on', async () => {
    screenIs(false)
    open('/?due=overdue')
    await screen.findByText('Late quiz')
    expect(pressed()).toEqual(['Overdue'])
    await userEvent.click(when()[0])
    expect(when().map((b) => b.textContent)).toEqual(['All', 'Today', 'This week', 'This month', 'Custom'])
  })
})

describe('the search and the settings', () => {
  it('opens the search over the title, and closing it brings the whole list back', async () => {
    open()
    await screen.findByText('Late quiz')
    await userEvent.click(chip('Search tasks'))
    expect(document.activeElement?.tagName).toBe('INPUT')
    await userEvent.keyboard('Lab')
    await waitFor(() => expect(screen.queryByText('Late quiz')).not.toBeInTheDocument())
    await userEvent.click(chip('Close the search'))
    expect(await screen.findByText('Late quiz')).toBeInTheDocument()
    expect(chip('Search tasks')).toBeInTheDocument()
  })

  it('keeps the sync, the language, the theme and signing out behind one button', async () => {
    open()
    await screen.findByText('Late quiz')
    expect(screen.queryByRole('button', { name: /Sign out/ })).not.toBeInTheDocument()
    await userEvent.click(chip('Settings'))
    const panel = screen.getByRole('dialog', { name: 'Settings' })
    expect(within(panel).getByText('Sync from Moodle')).toBeInTheDocument()
    await userEvent.click(within(panel).getByRole('button', { name: 'Dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    await userEvent.click(within(panel).getByRole('button', { name: 'עברית' }))
    await waitFor(() => expect(getLanguage()).toBe('he'))
    await userEvent.click(within(panel).getByRole('button', { name: 'התנתקות' }))
    expect(supabase.auth.signOut).toHaveBeenCalled()
  })
})
