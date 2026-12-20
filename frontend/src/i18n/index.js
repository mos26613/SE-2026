// The app's language: English or Hebrew (Bug AB#626).
//
// Every text the app writes itself goes through t(): the English text is the key, and the Hebrew
// texts (i18n/he.js) are looked up by it, so English needs no dictionary and a missing Hebrew text
// falls back to English instead of showing a key. Placeholders are written {name}:
//   t('{n} tasks from {courses}', { n: 3, courses: '2 courses' })
// Moodle's own data (course names, titles, descriptions) is never translated.
//
// The choice is kept in this browser (localStorage). Without one, a browser set to Hebrew starts in
// Hebrew and every other one in English. The Hebrew texts are a chunk of their own, loaded before
// the first render only when Hebrew is chosen, so the English first load stays inside its budget
// (US 4.1.2). Choosing a language also sets <html lang dir>, which mirrors the layout: the CSS uses
// logical properties (margin-inline-start, inset-inline-end, …), so it follows the direction.
import { useSyncExternalStore } from 'react'

export const LANGUAGES = ['en', 'he']
export const STORAGE_KEY = 'taskhub.language'

let language = 'en'
let hebrew = null // the Hebrew texts, once loaded
const listeners = new Set()

/** The language saved in this browser, else Hebrew for a Hebrew browser, else English. */
export function preferredLanguage() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (LANGUAGES.includes(saved)) return saved
  } catch {
    // storage blocked: use the browser's language
  }
  const browser = typeof navigator === 'undefined' ? '' : navigator.language || ''
  return /^(he|iw)\b/i.test(browser) ? 'he' : 'en'
}

/** Loads the texts of `lang` if they are not loaded yet. English needs nothing. */
export async function loadLanguage(lang) {
  if (lang === 'he' && !hebrew) hebrew = (await import('./he.js')).default
}

/** The language now on screen: 'en' or 'he'. */
export function getLanguage() {
  return language
}

/** 'rtl' for Hebrew, 'ltr' for English. */
export function directionOf(lang = language) {
  return lang === 'he' ? 'rtl' : 'ltr'
}

/** The locale for dates: Hebrew dates in Hebrew, British English (day before month) otherwise. */
export function locale(lang = language) {
  return lang === 'he' ? 'he-IL' : 'en-GB'
}

/**
 * Shows the app in `lang` (call loadLanguage(lang) first for Hebrew) and remembers the choice.
 * `remember: false` changes the page only (the first render, from preferredLanguage()).
 */
export function setLanguage(lang, { remember = true } = {}) {
  const next = LANGUAGES.includes(lang) && (lang !== 'he' || hebrew) ? lang : 'en'
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next
    document.documentElement.dir = directionOf(next)
  }
  if (remember) {
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // storage blocked: the choice lasts for this page view
    }
  }
  if (next === language) return
  language = next
  for (const listener of listeners) listener()
}

/** `text` (the English) in the language now on screen, with its {placeholders} filled in. */
export function t(text, values) {
  let out = language === 'he' && hebrew ? hebrew[text] ?? text : text
  if (values) out = out.replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match))
  return out
}

/** One of two texts by a count: plural(n, '1 task', '{n} tasks'), translated, with {n} filled in. */
export function plural(n, one, many, values) {
  return t(n === 1 ? one : many, { n, ...values })
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * For components: the language now on screen. The component renders again when it changes, and so do
 * its children, so t() and the date helpers they call give the new language.
 */
export function useLanguage() {
  return useSyncExternalStore(subscribe, getLanguage, getLanguage)
}

/** For components: t(), and a new render when the language changes. */
export function useT() {
  useLanguage()
  return t
}

const formatters = new Map()

/** An Intl.DateTimeFormat with `options` in the language now on screen (one of each is kept). */
export function dateFormatter(options) {
  const key = `${locale()} ${JSON.stringify(options)}`
  if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat(locale(), options))
  return formatters.get(key)
}
