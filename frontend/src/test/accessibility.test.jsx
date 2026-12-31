// User Story 4.1.4 (AB#22): responsive and accessible dashboard.
// Acceptance criteria: the layout works on mobile, tablet and desktop; it passes basic accessibility checks.
//   Task 55: breakpoints and grid       Task 56: responsive styles
//   Task 57: common screen sizes        Task 58: contrast, keyboard navigation, ARIA labels
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { auth: { signOut: vi.fn().mockResolvedValue({}) } } }))

import DashboardPage from '../pages/DashboardPage'
import { AA_NORMAL_TEXT, contrastRatio } from '../a11y/contrast'

// --- Reading the stylesheet (the tests run from frontend/) -------------------------------------------------------------------

// styles.css (layout) and theme.css (colours, Bug AB#616), in the order main.jsx loads them: later rules win.
// Then the CSS files of the pages and components that load after the dashboard (AB#634: their rules moved
// out of the first page), which the browser adds after those two.
const LATER_CSS = readdirSync(resolve(process.cwd(), 'src'), { recursive: true })
  .filter((file) => file.endsWith('.css') && !['styles.css', 'theme.css'].includes(file))
  .sort()
  .map((file) => `src/${file}`)
const CSS = ['src/styles.css', 'src/theme.css', ...LATER_CSS]
  .map((file) => readFileSync(resolve(process.cwd(), file), 'utf8'))
  .join('\n')
  .replace(/\/\*[\s\S]*?\*\//g, '')

/** Top-level blocks of the stylesheet: { media, selector, body }, media '' outside @media. */
function blocks(css) {
  const out = []
  const walk = (text, media) => {
    let i = 0
    while (i < text.length) {
      const open = text.indexOf('{', i)
      if (open < 0) break
      const head = text.slice(i, open).trim()
      let depth = 1
      let j = open + 1
      while (depth > 0 && j < text.length) {
        if (text[j] === '{') depth += 1
        if (text[j] === '}') depth -= 1
        j += 1
      }
      const body = text.slice(open + 1, j - 1)
      if (head.startsWith('@media')) walk(body, head)
      else if (!head.startsWith('@')) out.push({ media, selector: head, body })
      i = j
    }
  }
  walk(css, '')
  return out
}

// Dark mode (US 4.1.5, AB#628) is <html data-theme="dark">, set from the student's choice: its rules are
// `:root[data-theme="dark"]` (the colours) and `:where([data-theme="dark"]) <selector>` (everything else).
const DARK_ROOT = ':root[data-theme="dark"]'
const DARK_SCOPE = ':where([data-theme="dark"]) '

/** Marks the dark-mode blocks and gives them their plain selector, so light and dark rules compare. */
function withTheme(block) {
  const parts = block.selector.split(',').map((s) => s.trim())
  const dark = parts.every((s) => s === DARK_ROOT || s.startsWith(DARK_SCOPE))
  if (!dark) return { ...block, dark: false }
  const selector = parts.map((s) => (s === DARK_ROOT ? ':root' : s.slice(DARK_SCOPE.length))).join(', ')
  return { ...block, dark: true, selector }
}

const BLOCKS = blocks(CSS).map(withTheme)

function declarations(body) {
  return Object.fromEntries(
    body.split(';').map((d) => d.split(':')).filter((p) => p.length >= 2).map(([k, ...v]) => [k.trim(), v.join(':').trim()]),
  )
}

/** The theme variables (--bg, --text, ...) of the light or the dark theme. */
function themeVars(dark) {
  const vars = {}
  for (const b of BLOCKS) {
    if (b.selector !== ':root' || b.media || (dark === false && b.dark)) continue
    for (const [k, v] of Object.entries(declarations(b.body))) if (k.startsWith('--')) vars[k] = v
  }
  return vars
}
const THEMES = { light: themeVars(false), dark: themeVars(true) }

/** The value a property gets for a selector in a theme: later rules win, dark rules win in dark mode. */
function valueOf(selector, property, theme) {
  let value
  for (const b of BLOCKS) {
    if (b.media || (b.dark && theme !== 'dark')) continue
    if (!b.selector.split(',').map((s) => s.trim()).includes(selector)) continue
    const v = declarations(b.body)[property]
    if (v !== undefined) value = v
  }
  const resolved = value?.replace(/var\((--[\w-]+)\)/, (_, name) => THEMES[theme][name])
  return resolved?.split(/\s+/).find((part) => part.startsWith('#'))
}

// --- Task 58: contrast ------------------------------------------------------------------------

describe('colour contrast (task 58)', () => {
  it('has a separate dark theme, switched by data-theme and not only by the device setting (US 4.1.5)', () => {
    expect(THEMES.dark['--bg']).toBeTruthy()
    expect(THEMES.dark['--bg']).not.toBe(THEMES.light['--bg'])
    expect(THEMES.dark['--text']).not.toBe(THEMES.light['--text'])
    // A rule left inside @media (prefers-color-scheme: dark) would ignore the student's Light / Dark choice.
    expect(CSS).not.toMatch(/prefers-color-scheme/)
  })

  it('computes WCAG contrast ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21)
    expect(contrastRatio('#777', '#777')).toBeCloseTo(1)
    expect(contrastRatio('#2557d6', '#ffffff')).toBeGreaterThan(AA_NORMAL_TEXT)
  })

  const TOKEN_PAIRS = [
    ['--text', '--bg'], ['--text', '--card'], ['--muted', '--bg'], ['--muted', '--card'],
    ['--accent', '--card'], ['--accent', '--bg'], ['--danger', '--card'], ['--ok', '--card'],
    ['--on-accent', '--accent'],
  ]
  for (const theme of ['light', 'dark']) {
    it.each(TOKEN_PAIRS)(`${theme} theme: %s on %s is at least 4.5:1`, (fg, bg) => {
      expect(contrastRatio(THEMES[theme][fg], THEMES[theme][bg])).toBeGreaterThanOrEqual(AA_NORMAL_TEXT)
    })
  }

  // Elements with their own background colour: [selector, the text colour if the rule sets none].
  const OWN_BACKGROUND = [
    ['button'],
    ['.calendar-event'],
    ['.badge-overdue'],
    ['.badge-soon'],
    ['.skip-link'],
    ['.filter-range[aria-pressed="true"]'],
    ['.task-card.urgency-overdue', '--muted'],
    ['.calendar-day.busy', '--text'],
    // The pills and controls of the app's look (theme.css, Bug AB#616).
    ['.status-open'],
    ['.status-done'],
    ['.view-toggle button[aria-pressed="true"]'],
  ]
  for (const theme of ['light', 'dark']) {
    it.each(OWN_BACKGROUND)(`${theme} theme: text on %s is readable`, (selector, textToken) => {
      const bg = valueOf(selector, 'background', theme)
      const fg = textToken ? THEMES[theme][textToken] : valueOf(selector, 'color', theme)
      expect(bg, `${selector} background`).toBeTruthy()
      expect(fg, `${selector} colour`).toBeTruthy()
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT)
    })
  }

  it('white text reads on every colour of the brand gradient (the assistant button)', () => {
    const stops = THEMES.light['--brand'].match(/#[0-9a-f]{6}/gi)
    expect(stops.length).toBeGreaterThan(1)
    for (const stop of stops) expect(contrastRatio('#ffffff', stop)).toBeGreaterThanOrEqual(AA_NORMAL_TEXT)
  })

  it('no text is coloured with a fixed dark red, which is unreadable on the dark card', () => {
    const fixedRedText = BLOCKS.filter((b) => /(^|;)\s*color:\s*#c62828/.test(b.body)).map((b) => b.selector)
    expect(fixedRedText).toEqual([])
  })
})

// --- Tasks 55-57: breakpoints and screen sizes ------------------------------------------------

describe('responsive layout (tasks 55, 56, 57)', () => {
  const mediaFor = (query) => BLOCKS.filter((b) => b.media.includes(query))
  const rule = (query, selector) => mediaFor(query).find((b) => b.selector.split(',').map((s) => s.trim()).includes(selector))

  it('defines the three breakpoints: mobile up to 599px, tablet 600-1023px, desktop from 1024px', () => {
    expect(mediaFor('(max-width: 599px)').length).toBeGreaterThan(0)
    expect(mediaFor('(min-width: 600px) and (max-width: 1023px)').length).toBeGreaterThan(0)
    expect(mediaFor('(min-width: 1024px)').length).toBeGreaterThan(0)
  })

  it('shows two columns of task cards on a desktop, one on smaller screens', () => {
    expect(declarations(rule('(min-width: 1024px)', '.task-list').body)['grid-template-columns']).toMatch(/repeat\(auto-fill/)
    expect(BLOCKS.find((b) => !b.media && b.selector === '.task-list').body).not.toMatch(/grid-template-columns/)
  })

  it('lets the header links wrap instead of overflowing a phone screen', () => {
    const wraps = BLOCKS.filter((b) => !b.media && b.selector === '.header-links').map((b) => declarations(b.body)['flex-wrap'])
    expect(wraps).toContain('wrap')
  })

  it('opens the assistant full screen on a phone', () => {
    const chat = declarations(rule('(max-width: 599px)', '.chat-panel').body)
    expect(chat.width).toBe('100vw')
  })

  it('gives touch screens controls at least 44px high', () => {
    expect(mediaFor('(pointer: coarse)').some((b) => /min-height:\s*44px/.test(b.body))).toBe(true)
  })

  it("lines a task's texts up on the side of the app's language (Bug AB#671)", () => {
    const side = (dir) => BLOCKS
      .filter((b) => b.selector.startsWith(`[dir="${dir}"]`) && b.selector.includes('.task-card') && b.selector.endsWith('[dir="auto"]'))
      .map((b) => declarations(b.body)['text-align'])
    expect(side('ltr')).toEqual(['left'])
    expect(side('rtl')).toEqual(['right'])
  })

  it('respects "reduce motion"', () => {
    expect(mediaFor('prefers-reduced-motion: reduce').some((b) => b.selector.includes('*'))).toBe(true)
  })

  it('the page scales with the device width', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8')
    expect(html).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1.0"/)
    expect(html).toMatch(/<html lang="en">/)
  })
})

// --- Task 58: keyboard navigation and ARIA labels on the dashboard ----------------------------

// Bug AB#667: the sync dot is on the page all the time. An endless animation of its shadow made the browser repaint
// every frame, also while idle, which is heavy on a tablet. Endless animations are only for passing states.
describe('nothing makes the browser redraw the page all the time (Bug AB#667)', () => {
  it('only passing states (typing, syncing, adding) have endless animations', () => {
    const endless = BLOCKS
      .filter((b) => /animation(-iteration-count)?:[^;]*\binfinite\b/.test(b.body))
      .map((b) => b.selector)
    expect(endless.sort()).toEqual([
      '.chat-message.typing .dot',
      '.in-calendar-badge.adding',
      '.sync-now-button.syncing .icon',
    ])
  })

  // It redraws the whole screen for every frame of a scroll; a fixed element behind the page does not.
  it('no background is attached to the screen', () => {
    expect(BLOCKS.filter((b) => /background(-attachment)?:[^;]*\bfixed\b/.test(b.body)).map((b) => b.selector)).toEqual([])
  })
})

const TASKS = [
  { moodle_id: '1', title: 'Homework 3', course_name: 'Algorithms', due_date: '2026-12-10T23:59:00+02:00', status: 'open' },
  { moodle_id: '2', title: 'Lab report', course_name: 'Physics', due_date: '2026-12-20T12:00:00+02:00', status: 'done' },
]
const SUMMARY = { overdue: 0, due_today: 0, due_this_week: 1, as_of: '2026-12-09T10:00:00+02:00' }
const ok = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body })

function renderDashboard() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<DashboardPage token="student-token" />} />
      </Routes>
    </MemoryRouter>,
  )
}

const accessibleName = (el) => {
  const labelledBy = el.getAttribute('aria-labelledby')
  if (labelledBy) return labelledBy.split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim()
  return (el.getAttribute('aria-label') || [...(el.labels ?? [])].map((l) => l.textContent).join(' ') || el.textContent || '').trim()
}

describe('keyboard and screen reader basics on the dashboard (task 58)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-09T10:00:00+02:00'))
    sessionStorage.clear()
    vi.stubGlobal('fetch', vi.fn((url) => (url.endsWith('/api/dashboard') ? ok({ tasks: TASKS, summary: SUMMARY }) : ok([]))))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('the first Tab reaches "Skip to tasks", which moves the focus to the tasks', async () => {
    const user = userEvent.setup()
    renderDashboard()
    await screen.findByRole('region', { name: 'Tasks' })
    await user.tab()
    const skip = screen.getByRole('link', { name: 'Skip to tasks' })
    expect(skip).toHaveFocus()
    expect(skip).toHaveAttribute('href', '#main-content')
    const main = screen.getByRole('main')
    expect(main).toHaveAttribute('id', 'main-content')
    expect(main).toHaveAttribute('tabindex', '-1') // can take the focus when the link is followed
  })

  it('has one h1, a labelled navigation and a main region', async () => {
    renderDashboard()
    await screen.findByRole('region', { name: 'Tasks' })
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.getByRole('navigation', { name: 'Dashboard' })).toBeInTheDocument()
    expect(screen.getByRole('main')).toBeInTheDocument()
  })

  it('every button, link and form field has a name a screen reader can say', async () => {
    renderDashboard()
    await screen.findByRole('region', { name: 'Tasks' })
    const controls = [
      ...screen.getAllByRole('button'), ...screen.getAllByRole('link'),
      ...document.querySelectorAll('input, select, textarea'),
    ]
    const unnamed = controls.filter((el) => accessibleName(el) === '').map((el) => el.outerHTML.slice(0, 80))
    expect(unnamed).toEqual([])
  })

  it('task cards are named by their title, and headings go h2 (section) then h3 (task)', async () => {
    renderDashboard()
    const tasks = await screen.findByRole('region', { name: 'Tasks' })
    expect(within(tasks).getByRole('article', { name: 'Homework 3' })).toBeInTheDocument()
    expect(within(tasks).getAllByRole('heading', { level: 2 }).length).toBeGreaterThan(0)
    expect(within(tasks).getByRole('heading', { level: 3, name: 'Homework 3' })).toBeInTheDocument()
  })

  it('the deadline filter and the search can be reached with the keyboard', async () => {
    const user = userEvent.setup()
    renderDashboard()
    await screen.findByRole('region', { name: 'Tasks' })
    const reached = []
    for (let i = 0; i < 40 && reached.length < 60; i += 1) {
      await user.tab()
      reached.push(document.activeElement)
    }
    expect(reached).toContain(screen.getByRole('searchbox', { name: 'Search tasks' }))
    expect(reached).toContain(within(screen.getByRole('group', { name: 'Filter by deadline' })).getAllByRole('button')[0])
  })
})
