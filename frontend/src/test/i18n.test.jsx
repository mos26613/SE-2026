// Bug AB#626: the app in English or Hebrew, with a language button at the top of every page.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase', () => ({
  supabase: { auth: { signOut: vi.fn().mockResolvedValue({}), signInWithPassword: vi.fn() } },
}))

import { askQuickQuestion } from '../api'
import { TONES } from '../components/AppealLetter'
import { QUICK_FILTERS } from '../compact/CompactTop'
import { CALENDAR_TABS } from '../components/CalendarTabs'
import { QUICK_QUESTIONS } from '../components/ChatPanel'
import { RESPONSIBILITY_STATEMENT } from '../components/ConfirmSend'
import LanguageToggle from '../components/LanguageToggle'
import { THEME_OPTIONS } from '../components/ThemeSwitch'
import { BLANK_LABELS } from '../appeal/letter'
import { END_BEFORE_START, MISSING_DATES, OUT_OF_RANGE, TOO_LONG } from '../calendar/semester'
import { formatDeadline } from '../format'
import HE from '../i18n/he'
import { STORAGE_KEY, getLanguage, loadLanguage, plural, preferredLanguage, setLanguage, t } from '../i18n'
import DashboardPage from '../pages/DashboardPage'
import LoginPage from '../pages/LoginPage'
import { RANGES } from '../tasks/filters'
import { SECTIONS } from '../tasks/sections'
import { URGENCY } from '../tasks/urgency'

const SRC = join(__dirname, '..')

/** Every English text the app passes to t() or plural() in its source, as written there. */
function textsInSource() {
  const files = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) {
        if (name !== 'test' && name !== 'i18n') walk(path)
      } else if (/\.jsx?$/.test(name)) files.push(path)
    }
  }
  walk(SRC)
  const STR = String.raw`'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"`
  const unquote = (a, b) => (a ?? b).replace(/\\(.)/g, '$1')
  const texts = new Set()
  for (const file of files) {
    const code = readFileSync(file, 'utf8')
    for (const m of code.matchAll(new RegExp(String.raw`\bt\(\s*(?:${STR})`, 'g'))) texts.add(unquote(m[1], m[2]))
    for (const m of code.matchAll(new RegExp(String.raw`\bplural\([^,]+,\s*(?:${STR})\s*,\s*(?:${STR})`, 'g'))) {
      texts.add(unquote(m[1], m[2]))
      texts.add(unquote(m[3], m[4]))
    }
    // Pages give BackLink and PageTitle their English text; the components translate it.
    for (const m of code.matchAll(/<(?:BackLink|PageTitle)[^>]*>([^<{]+)</g)) texts.add(m[1].trim())
  }
  return texts
}

// Texts kept in lists and constants, translated where they are shown.
const LISTED = [
  ...SECTIONS.map((s) => s.label),
  ...RANGES.map((r) => r.label),
  ...QUICK_FILTERS.map((f) => f.label),
  ...Object.values(URGENCY).map((u) => u.label).filter(Boolean),
  ...QUICK_QUESTIONS.map((q) => q.label),
  ...CALENDAR_TABS.map((tab) => tab.label),
  ...TONES.flatMap((tone) => [tone.label, tone.hint]),
  ...THEME_OPTIONS.flatMap((o) => [o.label, o.title]),
  ...Object.values(BLANK_LABELS),
  'Overdue', 'deadline passed', 'Next 24 hours', 'due within a day', 'This week', 'next 7 days', // SummaryWidgets
  'Export finished', 'Export stopped', 'Export stopped: Google needs your permission again', // BulkExportPage
  'Confirm these pages', 'Confirm this text', 'Send for analysis', 'Analyzing…', 'Back to edit', 'Back to marking', // ConfirmSend
  "The grader's comments", 'Why I think I deserve the points', 'In your own words, or quote what you wrote in the exam.', 'Paste the text, select a part to hide, and press "Hide selected text".', // TextMarker
  'the course', 'the assignment', "the grader's comments", 'your explanation', // appeal/validate.js
  RESPONSIBILITY_STATEMENT, MISSING_DATES, END_BEFORE_START, TOO_LONG, OUT_OF_RANGE,
  'Password must be at least 8 characters and contain at least one uppercase letter and one digit',
  'Your session has expired. Please sign in again.',
  'Could not reach the server. Check your connection and try again.',
]

const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  await loadLanguage('he')
})
afterEach(() => {
  setLanguage('en', { remember: false })
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('the Hebrew texts', () => {
  it('cover every text the app writes itself', () => {
    const missing = [...textsInSource(), ...LISTED].filter((text) => !HE[text])
    expect(missing).toEqual([])
  })

  it('keep the placeholders of the English, and are really Hebrew', () => {
    for (const [english, hebrew] of Object.entries(HE)) {
      expect(placeholders(hebrew), english).toEqual(placeholders(english))
      if (/[A-Za-z]{3}/.test(english.replace(/\{\w+\}/g, '')) && english !== ' tab.') {
        expect(hebrew, english).toMatch(/[\u0590-\u05FF]/)
      }
    }
  })
})

describe('t() and the language', () => {
  it('starts in English, and Hebrew only for a saved choice or a Hebrew browser', () => {
    expect(preferredLanguage()).toBe('en')
    localStorage.setItem(STORAGE_KEY, 'he')
    expect(preferredLanguage()).toBe('he')
    localStorage.clear()
    vi.stubGlobal('navigator', { language: 'he-IL' })
    expect(preferredLanguage()).toBe('he')
  })

  it('translates, fills in placeholders, and falls back to the English for an unknown text', () => {
    setLanguage('he')
    expect(t('My tasks')).toBe('המטלות שלי')
    expect(t('Added {date}', { date: '1/1' })).toBe('נוסף ב-1/1')
    expect(plural(3, '1 course', '{n} courses')).toBe('3 קורסים')
    expect(plural(1, '1 course', '{n} courses')).toBe('קורס אחד')
    expect(t('A message from the server')).toBe('A message from the server')
  })

  it('sets the page direction and remembers the choice', () => {
    setLanguage('he')
    expect(document.documentElement.dir).toBe('rtl')
    expect(document.documentElement.lang).toBe('he')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('he')
    setLanguage('en')
    expect(document.documentElement.dir).toBe('ltr')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('en')
  })

  it('shows dates in Hebrew, still in Israel time', () => {
    setLanguage('he', { remember: false })
    const text = formatDeadline('2026-12-17T21:10:00Z')
    expect(text).toMatch(/[\u0590-\u05FF]/)
    expect(text).toContain('23:10')
  })

  it('asks the server for the quick answers in Hebrew only when the app is in Hebrew', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    vi.stubGlobal('fetch', fetch)
    await askQuickQuestion('tok', 'week', 'he')
    await askQuickQuestion('tok', 'week')
    expect(fetch.mock.calls[0][0]).toMatch(/\/api\/chat\/quick\?q=week&lang=he$/)
    expect(fetch.mock.calls[1][0]).toMatch(/\/api\/chat\/quick\?q=week$/)
  })
})

describe('the language button', () => {
  it('offers Hebrew in English and English in Hebrew, and switches the whole page', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter><LoginPage /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: 'Smart Student Task Hub' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'עברית' }))
    expect(getLanguage()).toBe('he')
    expect(document.documentElement.dir).toBe('rtl')
    expect(screen.getByRole('heading', { name: 'מרכז המטלות החכם' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'התחברות' })).toBeInTheDocument()
    expect(screen.getByLabelText('סיסמה')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'English' }))
    expect(getLanguage()).toBe('en')
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
  })

  it('names the other language in its own language', () => {
    render(<LanguageToggle />)
    expect(screen.getByRole('button', { name: 'עברית' }).querySelector('[lang="he"]')).not.toBeNull()
  })
})

describe('the dashboard in Hebrew', () => {
  it('translates the app\'s own text and leaves Moodle\'s course names and titles as they are', async () => {
    setLanguage('he', { remember: false })
    const tasks = [
      { moodle_id: '1', title: 'Homework 3', course_name: '151131.2.5787 - קומפיילרים ומתרגמים', due_date: '2030-12-05T23:59:00+02:00', status: 'open' },
    ]
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ tasks, summary: { overdue: 0, due_today: 0, due_this_week: 0 } }),
    }))
    render(
      <MemoryRouter>
        <Routes><Route path="/" element={<DashboardPage token="tok" />} /></Routes>
      </MemoryRouter>,
    )
    expect(await screen.findByRole('heading', { name: 'המטלות שלי' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'English' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /התנתקות/ })).toBeInTheDocument()
    const card = await screen.findByRole('article', { name: 'Homework 3' })
    expect(within(card).getByText('קומפיילרים ומתרגמים')).toBeInTheDocument()
    expect(within(card).getByText('פתוח')).toBeInTheDocument()
    expect(within(card).getByText(/^נותרו /)).toBeInTheDocument()
    expect(screen.getByText('מטלה אחת · קורס אחד')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('link', { name: /לוח שנה/ })).toBeInTheDocument())
  })
})
