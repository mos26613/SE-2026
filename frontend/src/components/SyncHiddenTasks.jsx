import { useEffect, useRef, useState } from 'react'
import { fetchTasks, updateTask } from '../api'
import { formatDeadline } from '../format'
import { useT } from '../i18n'
import { displayCourseName } from '../tasks/courseName'
import '../pages/TrashPage.css'

/**
 * The new tasks the AI hid (User Story AB#661), under the new and changed ones that "Show" on the "New from
 * Moodle" notice lists, so the student sees everything new in one place. As on the Trash page (Bug AB#655),
 * Restore puts a task back on the dashboard for good; `onRestored` loads the list again.
 * Loaded only when "Show" lists such tasks.
 */
export default function SyncHiddenTasks({ token, ids, onRestored, onUnauthorized }) {
  const t = useT()
  const [state, setState] = useState({ status: 'loading', tasks: [], error: '' })
  const [busy, setBusy] = useState(null)
  const [notice, setNotice] = useState('')
  const noticeBox = useRef(null)

  useEffect(() => {
    let current = true
    const wanted = new Set(ids)
    fetchTasks(token, { includeFiltered: true })
      .then((all) => {
        if (current) setState({ status: 'ready', tasks: all.filter((task) => wanted.has(task.moodle_id) && task.is_relevant === false), error: '' })
      })
      .catch((err) => {
        if (!current) return
        if (err.status === 401) onUnauthorized?.()
        else setState({ status: 'error', tasks: [], error: err.message })
      })
    return () => {
      current = false
    }
  }, [token, ids, onUnauthorized])

  async function restore(task) {
    setBusy(task.moodle_id)
    try {
      await updateTask(token, task.moodle_id, { is_relevant: true })
      setState((s) => ({ ...s, tasks: s.tasks.filter((other) => other.moodle_id !== task.moodle_id) }))
      setNotice(t('“{title}” is back on your dashboard.', { title: task.title }))
      noticeBox.current?.focus() // the button that was pressed is gone
      onRestored?.(task.moodle_id)
    } catch (err) {
      if (err.status === 401) onUnauthorized?.()
      else setState((s) => ({ ...s, error: err.message }))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="sync-hidden" aria-labelledby="sync-hidden-title">
      <h2 id="sync-hidden-title" className="section-title">
        {t('Hidden by the AI')} {state.status === 'ready' && <span className="section-count">({state.tasks.length})</span>}
      </h2>
      <p className="trash-notice" role="status" tabIndex={-1} ref={noticeBox}>{notice}</p>
      {state.status === 'loading' && <p className="hint">{t('Loading your tasks…')}</p>}
      {state.error && <p className="error-text" role="alert">{state.error}</p>}
      {state.status === 'ready' && state.tasks.length > 0 && (
        <>
          <p className="hint">{t('The AI marked these as not relevant, so they are not on your dashboard. If it is wrong, restore them.')}</p>
          <ul className="trash-list" aria-label={t('Tasks hidden by the AI')}>
            {state.tasks.map((task) => (
              <li key={task.moodle_id}>
                <div className="trash-task">
                  <h3 dir="auto">{task.title}</h3>
                  <p dir="auto">
                    {[displayCourseName(task.course_name ?? ''), task.due_date ? formatDeadline(task.due_date) : t('No deadline')].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <div className="trash-actions">
                  <button type="button" className="secondary-button" onClick={() => restore(task)} disabled={busy === task.moodle_id}>
                    {t('Restore')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
