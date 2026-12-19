// User Story 4.1.5 (AB#628): choose light or dark mode.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ThemeSwitch from '../components/ThemeSwitch'
import { THEME_STORAGE_KEY, applyTheme, followSystemTheme, resolveTheme, saveTheme, storedTheme } from '../theme/colorScheme'

let prefersDark = false
let listeners = []
beforeEach(() => {
  prefersDark = false
  listeners = []
  window.localStorage.clear()
  delete document.documentElement.dataset.theme
  window.matchMedia = vi.fn(() => ({
    get matches() { return prefersDark },
    addEventListener: (_, fn) => listeners.push(fn),
    removeEventListener: (_, fn) => { listeners = listeners.filter((l) => l !== fn) },
  }))
})
afterEach(() => vi.restoreAllMocks())

describe('the theme setting', () => {
  it('is System when nothing (or nonsense) is saved', () => {
    expect(storedTheme()).toBe('system')
    window.localStorage.setItem(THEME_STORAGE_KEY, 'purple')
    expect(storedTheme()).toBe('system')
  })

  it('System follows the device; Light and Dark do not', () => {
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
  })

  it('saves the choice on this device and colours the page at once', () => {
    saveTheme('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    saveTheme('system') // System is the default: nothing is stored
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull()
    expect(document.documentElement.dataset.theme).toBe('light')
  })

  it('on System, switches when the device switches; on a fixed choice, stays', () => {
    applyTheme('system')
    let choice = 'system'
    const stop = followSystemTheme(() => choice)
    prefersDark = true
    listeners.forEach((fn) => fn())
    expect(document.documentElement.dataset.theme).toBe('dark')
    choice = 'light'
    applyTheme('light')
    prefersDark = true
    listeners.forEach((fn) => fn())
    expect(document.documentElement.dataset.theme).toBe('light')
    stop()
    expect(listeners).toHaveLength(0)
  })
})

describe('the Light / Dark / System buttons', () => {
  it('shows three named buttons with the saved choice pressed', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark')
    render(<ThemeSwitch />)
    const group = screen.getByRole('group', { name: 'Colour theme' })
    expect(group).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('pressing one applies and remembers it', async () => {
    render(<ThemeSwitch />)
    expect(screen.getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Dark' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(screen.getByRole('button', { name: 'Light' }))
    expect(document.documentElement.dataset.theme).toBe('light')
  })
})
