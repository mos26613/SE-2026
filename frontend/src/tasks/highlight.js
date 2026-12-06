// Free-text search (User Story 4.3.1, AB#27): which words are searched for, and the matching text
// in the results shown with <mark>.
//
// searchWords() follows the backend's search_terms() (backend/app/search.py): letters and digits
// only, lower case, niqqud removed, no repeats, at most 8 words. So the words highlighted here are
// the same words the server searched for, and a text of only punctuation sends no request.
//
// highlight() returns React nodes, never HTML: the task text is put on the page as text, so a
// title like "<img onerror=...>" stays text. No dangerouslySetInnerHTML anywhere.
import { createElement } from 'react'

/** The longest search text the server accepts (backend MAX_QUERY_CHARS). */
export const MAX_QUERY_CHARS = 100
const MAX_WORDS = 8

// Combining marks (niqqud, cantillation, accents as separate characters).
const MARKS = /\p{Mn}/gu
// A run of letters or digits, in any language.
const WORD = /[\p{L}\p{N}]+/gu

/** The words to search for: lower case, letters and digits only, no niqqud, no repeats, at most 8. */
export function searchWords(query) {
  const text = String(query ?? '').normalize('NFKC').replace(MARKS, '').toLowerCase()
  const words = []
  for (const [word] of text.matchAll(WORD)) {
    if (!words.includes(word)) words.push(word)
    if (words.length === MAX_WORDS) break
  }
  return words
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
}

// One case-insensitive pattern for all the words, longest first, so "homework" wins over "home".
function patternFor(query) {
  const words = searchWords(query).sort((a, b) => b.length - a.length)
  return words.length ? new RegExp(words.map(escapeRegExp).join('|'), 'giu') : null
}

/**
 * `text` with every searched word wrapped in <mark>, as an array of strings and elements.
 * Returns `text` unchanged when there is nothing to highlight.
 */
export function highlight(text, query) {
  if (text === null || text === undefined || text === '') return text
  const value = String(text)
  const pattern = patternFor(query)
  if (!pattern) return value

  const parts = []
  let last = 0
  for (const match of value.matchAll(pattern)) {
    if (match.index > last) parts.push(value.slice(last, match.index))
    parts.push(createElement('mark', { key: `${match.index}-${parts.length}` }, match[0]))
    last = match.index + match[0].length
  }
  if (parts.length === 0) return value
  if (last < value.length) parts.push(value.slice(last))
  return parts
}

/** True when `text` contains at least one of the searched words. */
export function containsMatch(text, query) {
  const pattern = patternFor(query)
  return Boolean(pattern && text && pattern.test(String(text)))
}

/**
 * A short piece of `text` around the first searched word, with "…" where it was cut. Used to show
 * why a task was found when the word is only in its description, which the card does not show.
 * null when no word is in the text.
 */
export function snippet(text, query, radius = 60) {
  const pattern = patternFor(query)
  if (!pattern || !text) return null
  const value = String(text)
  const match = pattern.exec(value)
  if (!match) return null
  const start = Math.max(0, match.index - radius)
  const end = Math.min(value.length, match.index + match[0].length + radius)
  return `${start > 0 ? '…' : ''}${value.slice(start, end).trim()}${end < value.length ? '…' : ''}`
}
