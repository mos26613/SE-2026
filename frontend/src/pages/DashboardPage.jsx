import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { fetchSummary, fetchTasks, updateTask } from '../api'
import { supabase } from '../supabase'
import ChatPanel, { clearChatHistory } from '../components/ChatPanel'
import ExportMenu from '../components/ExportMenu'
import SummaryWidgets from '../components/SummaryWidgets'
import TaskCard from '../components/TaskCard'
import { useNow } from '../tasks/countdown'
import { groupIntoSections } from '../tasks/sections'

/**
 * User Story 4.1.1 (AB#19): all upcoming tasks from all synced courses on one screen.
 *
 * Layout (docs/ui/dashboard.md):
 *   header (title, links incl. Google Calendar (US 4.4.1, AB#31), export upcoming deadlines (US 3.4.2, AB#434), sign out)
 *   summary widgets: overdue / due today / this week (US 4.1.3, AB#21)
 *   task list, soonest deadline first, in date sections: Overdue, Today, Tomorrow,
 *     This week, Later, No deadline (US 4.2.1, AB#23, see tasks/sections.js); each task has the
 *     student's notes and the "deadline changed" notice (US 3.3.3, AB#418)
 *   study assistant chat, bottom corner (US 5.3.1, AB#43)
 */
export default function DashboardPage({ token }) {
  const navigate = useNavigate()
  const [state, setState] = useState({ status: 'loading', tasks: [], summary: null, error: '' })

  const signOut = useCallback(async () => {
    clearChatHistory() // the conversation belongs to this login session (US 5.3.1)
    await supabase.auth.signOut()
    navigate('/login', { replace: true })
  }, [navigate])

  const load = useCallback(async () => {
    setState((s) => ({ ...s, status: 'loading', error: '' }))
    try {
      // The list is required. The summary is extra: if it fails the widgets show a dash and
      // the list still works (a 401 on the summary also fails the list, which signs out below).
      const [tasks, summary] = await Promise.all([fetchTasks(token), fetchSummary(token).catch(() => null)])
      setState({ status: 'ready', tasks, summary, error: '' })
    } catch (err) {
      if (err.status === 401) {
        await signOut()
        return
      }
      setState({ status: 'error', tasks: [], summary: null, error: err.message })
    }
  }, [token, signOut])

  useEffect(() => {
    load()
  }, [load])

  // Notes and "Got it" on the deadline notice (US 3.3.3). The saved task replaces the old one in
  // the list. An expired session signs out like everywhere else; any other error goes back to the
  // card, which shows it.
  const saveTask = useCallback(async (moodleId, changes) => {
    try {
      const updated = await updateTask(token, moodleId, changes)
      setState((s) => ({ ...s, tasks: s.tasks.map((t) => (t.moodle_id === moodleId ? updated : t)) }))
    } catch (err) {
      if (err.status === 401) {
        await signOut()
        return
      }
      throw err
    }
  }, [token, signOut])

  // The shared clock of the countdowns (US 4.2.3): sections, badges and timers move together, and a
  // task that passes its deadline while the page is open moves to Overdue without a reload.
  // Ticks every 30 s here, which is enough for sections and badges (they don't show seconds).
  const now = new Date(useNow())
  const courseCount = new Set(state.tasks.map((t) => t.course_name ?? '')).size

  return (
    <div className="dashboard">
      <header className="dashboard-header">
        <h1>My tasks</h1>
        <nav className="header-links">
          <Link to="/calendar">Calendar</Link>
          <Link to="/google">Google Calendar</Link>
          <Link to="/appeal">Appeal a grade</Link>
          <Link to="/redact">Hide personal information</Link>
          <ExportMenu token={token} onUnauthorized={signOut} />
          <button type="button" className="link-button" onClick={signOut}>Sign out</button>
        </nav>
      </header>

      {state.status === 'ready' && <SummaryWidgets summary={state.summary} />}

      <main>
        {state.status === 'loading' && (
          <p className="status" role="status" aria-live="polite">Loading your tasks…</p>
        )}

        {state.status === 'error' && (
          <div className="status error" role="alert">
            <p>{state.error}</p>
            <button type="button" onClick={load}>Retry</button>
          </div>
        )}

        {state.status === 'ready' && state.tasks.length === 0 && (
          <div className="status empty">
            <h2>No tasks yet</h2>
            <p>Open Moodle in Chrome with the extension installed, and your assignments will appear here after the next sync.</p>
          </div>
        )}

        {state.status === 'ready' && state.tasks.length > 0 && (
          <>
            <p className="summary">
              {state.tasks.length} {state.tasks.length === 1 ? 'task' : 'tasks'} from {courseCount}{' '}
              {courseCount === 1 ? 'course' : 'courses'}
            </p>
            <section className="task-sections" aria-label="Tasks">
              {groupIntoSections(state.tasks, now).map((section) => (
                <section key={section.key} className={`task-section section-${section.key}`} aria-labelledby={`section-${section.key}`}>
                  <h2 id={`section-${section.key}`} className="section-title">
                    {section.label} <span className="section-count">({section.tasks.length})</span>
                  </h2>
                  <ul className="task-list" aria-label={section.label}>
                    {section.tasks.map((task) => (
                      <li key={task.moodle_id}>
                        <TaskCard task={task} now={now} onSave={(changes) => saveTask(task.moodle_id, changes)} />
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </section>
          </>
        )}
      </main>

      <ChatPanel token={token} onUnauthorized={signOut} />
    </div>
  )
}
