// Light or dark mode (User Story 4.1.5, AB#628).
//
// The student picks Light, Dark or System (follow the device). The choice is kept in localStorage on this
// device; System is the default and is stored as "no choice". The page's colours follow
// <html data-theme="light|dark">, which applyTheme sets. index.html runs the same steps before the page is
// drawn, so a dark-mode student never sees a flash of the light theme.

export const THEME_STORAGE_KEY = 'theme'
export const THEME_CHOICES = ['light', 'dark', 'system']

const darkQuery = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null)

/** The saved choice: 'light', 'dark' or 'system'. */
export function storedTheme() {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY)
    return THEME_CHOICES.includes(value) ? value : 'system'
  } catch {
    return 'system' // storage blocked (private mode): follow the device
  }
}

/** 'light' or 'dark': what a choice means on this device right now. */
export function resolveTheme(choice, prefersDark = Boolean(darkQuery()?.matches)) {
  if (choice === 'light' || choice === 'dark') return choice
  return prefersDark ? 'dark' : 'light'
}

/** Colours the page for a choice. */
export function applyTheme(choice) {
  document.documentElement.dataset.theme = resolveTheme(choice)
}

/** Saves a choice and applies it. */
export function saveTheme(choice) {
  try {
    if (choice === 'system') window.localStorage.removeItem(THEME_STORAGE_KEY)
    else window.localStorage.setItem(THEME_STORAGE_KEY, choice)
  } catch {
    // not saved, but still applied for this visit
  }
  applyTheme(choice)
}

/** While the choice is System, follows the device when it switches between light and dark. Returns a stop function. */
export function followSystemTheme(currentChoice) {
  const query = darkQuery()
  if (!query?.addEventListener) return () => {}
  const onChange = () => {
    if (currentChoice() === 'system') applyTheme('system')
  }
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
