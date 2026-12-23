import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchTasks, updateTask } from '../api'
import BackLink from '../components/BackLink'
import Icon from '../components/Icon'
import PageTitle from '../components/PageTitle'
import { formatDeadline } from '../format'
import { useT } from '../i18n'
import { supabase } from '../supabase'
import { displayCourseName } from '../tasks/courseName'
import { inTrash } from '../tasks/sections'
import './TrashPage.css'
import '../lazyPages.css'

/**
 * The trash (User Story 4.1.6, AB#639): the tasks the student moved off the dashboard, the last one
 * moved first. Restore puts a task back as an open task. Delete asks first, then hides the task for
 * good: its row stays in the database (`hidden`), so the next sync does not add it again.
 * The server empties the trash once a semester (backend/app/trash.py).
 */
export default function TrashPage({ token }) {
  const t = useT()
  const [state, setState] = useState({ status: 'loading', tasks: [], error: '' })
  const [asking, setAsking] = useState(null) // the moodle_id whose Delete is waiting for a yes
  const [busy, setBusy] = useState(null) // the moodle_id being saved
  const [failed, setFailed] = useState({ id: null, message: '' })
  const [notice, setNotice] = useState('')
  const noticeBox = useRef(null)

  const load = useCallback(async () => {
    setState({ status: 'loading', tasks: [], error: '' })
    try {
      const tasks = (await fetchTasks(token)).filter(inTrash)
      tasks.sort((a, b) => (Date.parse(b.trashed_at) || 0) - (Date.parse(a.trashed_at) || 0))
      setState({ status: 'ready', tasks, error: '' })
    } catch (err) {
      if (err.status === 401) await supabase.auth.signOut()
      else setState({ status: 'error', tasks: [], error: err.message })
    }
  }, [token])

  useEffect(() => {
    load()
  }, [load])

  async function change(task, changes, message) {
    setBusy(task.moodle_id)
    setFailed({ id: null, message: '' })
    try {
      await updateTask(token, task.moodle_id, changes)
      setState((s) => ({ ...s, tasks: s.tasks.filter((other) => other.moodle_id !== task.moodle_id) }))
      setAsking(null)
      setNotice(message)
      noticeBox.current?.focus() // the button that was pressed is gone
    } catch (err) {
      if (err.status === 401) await supabase.auth.signOut()
      else setFailed({ id: task.moodle_id, message: err.message })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="dashboard trash-page">
      <header className="dashboard-header">
        <BackLink to="/">Back to my tasks</BackLink>
        <PageTitle icon="trash">Trash</PageTitle>
      </header>
      <main>
        <p className="hint">{t('Tasks here are not on your dashboard. The trash is emptied every semester.')}</p>
        <p className="trash-notice" role="status" tabIndex={-1} ref={noticeBox} dir="auto">{notice}</p>

        {state.status === 'loading' && <p className="status" role="status">{t('Loading the trash…')}</p>}
        {state.status === 'error' && (
          <div className="status error" role="alert">
            <p>{state.error}</p>
            <button type="button" onClick={load}>{t('Retry')}</button>
          </div>
        )}
        {state.status === 'ready' && state.tasks.length === 0 && (
          <div className="status empty">
            <h2>{t('The trash is empty')}</h2>
            <p>{t('A task that is not relevant to you can be moved here from the ⋯ menu on its card.')}</p>
          </div>
        )}
        {state.tasks.length > 0 && (
          <ul className="trash-list" aria-label={t('Tasks in the trash')}>
            {state.tasks.map((task) => (
              <li key={task.moodle_id}>
                <div className="trash-task">
                  <h2 dir="auto">{task.title}</h2>
                  <p dir="auto">{task.course_name ? displayCourseName(task.course_name) : t('No course')}</p>
                  <p>{t('Deadline:')} <time dateTime={task.due_date ?? undefined}>{formatDeadline(task.due_date)}</time></p>
                  {task.trashed_at && (
                    <p>{t('Moved to the trash:')} <time dateTime={task.trashed_at}>{formatDeadline(task.trashed_at)}</time></p>
                  )}
                </div>
                {asking === task.moodle_id ? (
                  <div className="trash-confirm" role="group" aria-label={t('Delete “{title}” for good?', { title: task.title })}>
                    <p>
                      <strong>{t('Delete “{title}” for good?', { title: task.title })}</strong>{' '}
                      {t('You will not be able to restore it, and it will not come back when Moodle syncs.')}
                    </p>
                    {/* The focus starts on Cancel, so a second Enter by mistake deletes nothing. */}
                    <button type="button" className="secondary-button" autoFocus onClick={() => setAsking(null)} disabled={busy !== null}>
                      {t('Cancel')}
                    </button>
                    <button
                      type="button"
                      className="danger-button"
                      onClick={() => change(task, { hidden: true }, t('“{title}” was deleted.', { title: task.title }))}
                      disabled={busy !== null}
                    >
                      {t('Delete for good')}
                    </button>
                  </div>
                ) : (
                  <div className="trash-actions">
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => change(task, { status: 'open' }, t('“{title}” is back on your dashboard.', { title: task.title }))}
                      disabled={busy !== null}
                    >
                      <Icon name="undo" />
                      {t('Restore')}
                    </button>
                    <button type="button" className="secondary-button trash-delete" onClick={() => setAsking(task.moodle_id)} disabled={busy !== null}>
                      <Icon name="trash" />
                      {t('Delete')}
                    </button>
                  </div>
                )}
                {failed.id === task.moodle_id && <p className="error-text" role="alert">{failed.message}</p>}
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  )
}
