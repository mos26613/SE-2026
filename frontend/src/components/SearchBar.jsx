import { useEffect, useRef, useState } from 'react'
import { MAX_QUERY_CHARS } from '../tasks/highlight'
import Icon from './Icon'
import { useT } from '../i18n'

/** How long to wait after the last key press before searching (US 4.3.1, AB#76). */
export const SEARCH_DELAY_MS = 250

/**
 * The dashboard's search box (User Story 4.3.1, AB#27).
 *
 * Calls `onSearch(text)` 250 ms after the student stops typing (debounce), so typing "homework"
 * sends one search, not eight. Clearing the box (the × button, or Escape) calls `onSearch('')` at
 * once. Cancelling a search that is already on its way is done by tasks/useTaskSearch.js.
 * `onSearch` should keep the same identity between renders (a useCallback or a state setter).
 *
 * Bug AB#621: it starts as a round magnifier button and opens into the full box when it gets the
 * focus (a click, a tap or Tab), and stays open while it has text. The box is always the same
 * <input>, so typing, the label and the tests work as before.
 */
export default function SearchBar({ onSearch, delay = SEARCH_DELAY_MS }) {
  const t = useT()
  const [text, setText] = useState('')
  const input = useRef(null)

  useEffect(() => {
    const wait = text.trim() === '' ? 0 : delay
    const timer = setTimeout(() => onSearch(text), wait)
    return () => clearTimeout(timer)
  }, [text, delay, onSearch])

  function clear() {
    setText('')
    input.current?.focus()
  }

  return (
    <form className="search-bar" role="search" onSubmit={(e) => e.preventDefault()}>
      <label htmlFor="task-search" className="visually-hidden">{t('Search tasks')}</label>
      <Icon name="search" className="search-icon" />
      <input
        ref={input}
        id="task-search"
        type="search"
        // Typed text takes its own direction; while empty, the placeholder follows the page (Bug AB#626),
        // so in Hebrew "חיפוש משימות…" ends with its "…" on the left.
        dir={text ? 'auto' : undefined}
        autoComplete="off"
        placeholder={t('Search tasks…')}
        title={t('Search tasks')}
        maxLength={MAX_QUERY_CHARS}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && text) {
            e.preventDefault()
            clear()
          }
        }}
      />
      {text && (
        <button type="button" className="search-clear" aria-label={t('Clear search')} onClick={clear}>
          ×
        </button>
      )}
    </form>
  )
}
