// The results of the dashboard's search box (User Story 4.3.1, AB#27).
//
// Every new search text cancels the request of the previous one (AbortController), so an older,
// slower answer can never replace the results of what the student typed last. While a new search
// runs, the previous results stay on screen. A text with no letters or digits (searchWords is
// empty) sends no request and finds nothing.
import { useCallback, useEffect, useState } from 'react'
import { searchTasks } from '../api'
import { searchWords } from './highlight'

const IDLE = { status: 'idle', query: '', tasks: [], error: '' }

/**
 * `query` is the text from the search box ('' = not searching). Returns
 * { status: 'idle' | 'searching' | 'done' | 'error', query, tasks, error, replaceTask }.
 * `onUnauthorized` is called when the session has expired.
 */
export function useTaskSearch(token, query, onUnauthorized) {
  const [state, setState] = useState(IDLE)
  const text = String(query ?? '').trim()

  useEffect(() => {
    if (!text) {
      setState(IDLE)
      return undefined
    }
    if (searchWords(text).length === 0) {
      setState({ status: 'done', query: text, tasks: [], error: '' })
      return undefined
    }
    const controller = new AbortController()
    setState((s) => ({ ...s, status: 'searching', query: text, error: '' }))
    searchTasks(token, text, { signal: controller.signal })
      .then((tasks) => {
        if (!controller.signal.aborted) setState({ status: 'done', query: text, tasks, error: '' })
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.name === 'AbortError') return
        if (err.status === 401) {
          onUnauthorized?.()
          return
        }
        setState({ status: 'error', query: text, tasks: [], error: err.message })
      })
    return () => controller.abort()
  }, [token, text, onUnauthorized])

  // A task saved from the results (notes, "Got it") replaces the old copy there too.
  const replaceTask = useCallback((updated) => {
    setState((s) => ({ ...s, tasks: s.tasks.map((t) => (t.moodle_id === updated.moodle_id ? updated : t)) }))
  }, [])

  return { ...state, replaceTask }
}
