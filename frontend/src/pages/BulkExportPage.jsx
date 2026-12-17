import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { exportTaskToGoogle, fetchGoogleStatus, fetchTasks, fetchTasksInCalendar } from '../api'
import { runExport, summarize, upcomingTasks, wait } from '../calendar/bulkExport'
import { formatDeadline } from '../format'
import { supabase } from '../supabase'
import { ALL_COURSES, coursesFromTasks, filterByCourse } from '../tasks/courseFilter'
import './BulkExportPage.css'
import BackLink from '../components/BackLink'
import { displayCourseName } from '../tasks/courseName'

const deadlines = (n) => `${n} ${n === 1 ? 'deadline' : 'deadlines'}`

/**
 * Add many deadlines to Google Calendar at once (User Story 4.4.3, AB#454). Page: /google/export,
 * linked from /google.
 *
 *   1. choose: the upcoming deadlines, by course; "Select all" selects only the ones that are shown
 *   2. progress: one deadline after the other (calendar/bulkExport.js), with a Stop button
 *   3. summary: what was added, updated, failed and not exported; the last two can be tried again
 */
export default function BulkExportPage({ token, waitFor = wait, embedded = false }) {
  const navigate = useNavigate()
  const [page, setPage] = useState({ status: 'loading', google: null, tasks: [], error: '' })
  const [inCalendar, setInCalendar] = useState(() => new Set())
  const [course, setCourse] = useState(ALL_COURSES)
  const [selected, setSelected] = useState(() => new Set())
  // The export running now: { done, total, title, waiting (seconds), stopping }
  const [run, setRun] = useState(null)
  // What was exported: { tasks (all that were chosen), results by moodle_id, ended (why the last run ended) }
  const [report, setReport] = useState(null)
  const stopper = useRef(null)
  // A long export can outlive the login token: always send the newest one, and don't load again for it.
  const tokenRef = useRef(token)
  useEffect(() => {
    tokenRef.current = token
  }, [token])

  const signOut = useCallback(async () => {
    await supabase.auth.signOut()
    navigate('/login', { replace: true })
  }, [navigate])

  const load = useCallback(async () => {
    setPage({ status: 'loading', google: null, tasks: [], error: '' })
    try {
      const [google, tasks, exported] = await Promise.all([
        fetchGoogleStatus(tokenRef.current),
        fetchTasks(tokenRef.current),
        fetchTasksInCalendar(tokenRef.current),
      ])
      setInCalendar(new Set(exported.map((e) => e.moodle_id)))
      setPage({ status: 'ready', google, tasks: upcomingTasks(tasks), error: '' })
    } catch (err) {
      if (err.status === 401) await signOut()
      else setPage({ status: 'error', google: null, tasks: [], error: err.message })
    }
  }, [signOut])

  useEffect(() => {
    load()
  }, [load])

  // Leaving the page stops the export.
  useEffect(() => () => stopper.current?.abort(), [])

  const { tasks } = page
  const courses = useMemo(() => coursesFromTasks(tasks), [tasks])
  const shown = filterByCourse(tasks, course)
  const chosen = tasks.filter((t) => selected.has(t.moodle_id))
  const hiddenChosen = chosen.length - shown.filter((t) => selected.has(t.moodle_id)).length
  const allShownSelected = shown.length > 0 && shown.every((t) => selected.has(t.moodle_id))

  // Selects or clears these tasks only; the others stay as they were.
  function select(list, on) {
    setSelected((before) => {
      const after = new Set(before)
      for (const t of list) {
        if (on) after.add(t.moodle_id)
        else after.delete(t.moodle_id)
      }
      return after
    })
  }

  // `list` are the tasks to send now; `all` and `results` what the summary covers so far.
  async function start(list, all = list, results = {}) {
    const controller = new AbortController()
    stopper.current = controller
    let done = 0
    let now = results
    const progress = (changes) => setRun((r) => ({ ...r, ...changes }))
    setRun({ done: 0, total: list.length, title: list[0].title, waiting: 0, stopping: false })
    const ended = await runExport({
      tasks: list,
      signal: controller.signal,
      waitFor,
      exportOne: (task) => {
        progress({ title: task.title })
        return exportTaskToGoogle(tokenRef.current, task.moodle_id)
      },
      onWaiting: (seconds) => progress({ waiting: seconds }),
      onResult: (task, result) => {
        done += 1
        now = { ...now, [task.moodle_id]: result }
        progress({ done })
      },
    })
    if (stopper.current !== controller) return
    if (ended === 'signed-out') {
      await signOut()
      return
    }
    setInCalendar((before) => {
      const after = new Set(before)
      for (const [id, result] of Object.entries(now)) if (result.status !== 'failed') after.add(id)
      return after
    })
    setReport({ tasks: all, results: now, ended })
    setRun(null)
  }

  function stop() {
    stopper.current?.abort()
    setRun((r) => ({ ...r, stopping: true }))
  }

  function chooseAgain() {
    setReport(null)
    setSelected(new Set())
  }

  const ready = page.status === 'ready'
  const connected = ready && page.google.connected
  const choosing = connected && !run && !report

  return (
    <div className={embedded ? 'bulk-export' : 'dashboard bulk-export'}>
      {/* Inside the Calendar page's Google tab (US 4.3.5) the title is a section heading. */}
      <header className={embedded ? 'section-header' : 'dashboard-header'}>
        {embedded ? <h2>Export to Google Calendar</h2> : <h1>Export to Google Calendar</h1>}
        {!embedded && <BackLink to="/google">Back to Google Calendar</BackLink>}
      </header>

      <main>
        {page.status === 'loading' && <p className="status" role="status">Loading your deadlines…</p>}

        {page.status === 'error' && (
          <div className="status error" role="alert">
            <p>{page.error}</p>
            <button type="button" onClick={load}>Retry</button>
          </div>
        )}

        {ready && !connected && (
          <div className="status">
            <p>To export your deadlines, first connect your Google account.</p>
            <Link to="/google">Connect Google Calendar</Link>
          </div>
        )}

        {choosing && tasks.length === 0 && (
          <p className="status empty">You have no upcoming deadlines to export.</p>
        )}

        {choosing && tasks.length > 0 && (
          <>
            <div className="bulk-tools">
              {courses.length > 1 && (
                <label>
                  Course{' '}
                  <select value={course} onChange={(e) => setCourse(e.target.value)}>
                    <option value={ALL_COURSES}>All courses</option>
                    {courses.map((c) => (
                      <option key={c.key} value={c.key} dir="auto">{displayCourseName(c.name)} ({c.task_count})</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                <input type="checkbox" checked={allShownSelected} onChange={() => select(shown, !allShownSelected)} />{' '}
                Select all {course ? 'in this course' : ''} ({shown.length})
              </label>
            </div>

            <ul className="bulk-list" aria-label="Upcoming deadlines">
              {shown.map((task) => (
                <li key={task.moodle_id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.has(task.moodle_id)}
                      onChange={(e) => select([task], e.target.checked)}
                    />
                    <span className="bulk-title" dir="auto">{task.title}</span>
                    {inCalendar.has(task.moodle_id) && <span className="bulk-badge">✓ In calendar</span>}
                    <span className="bulk-details">
                      {task.course_name && <><span dir="auto">{displayCourseName(task.course_name)}</span> · </>}
                      {formatDeadline(task.due_date)}
                    </span>
                  </label>
                </li>
              ))}
            </ul>

            <div className="bulk-actions">
              <button type="button" disabled={chosen.length === 0} onClick={() => start(chosen)}>
                Export {deadlines(chosen.length)}
              </button>
              {hiddenChosen > 0 && <span className="hint">Including {hiddenChosen} you selected in other courses.</span>}
            </div>
            <p className="hint">A deadline that is already in your calendar is updated, not added again.</p>
          </>
        )}

        {run && <Progress run={run} onStop={stop} />}

        {report && !run && (
          <Summary
            report={report}
            onRetry={(list) => start(list, report.tasks, report.results)}
            onChooseAgain={chooseAgain}
          />
        )}
      </main>
    </div>
  )
}

function Progress({ run, onStop }) {
  const text = `Exported ${run.done} of ${deadlines(run.total)}`
  return (
    <section className="bulk-panel" aria-label="Export progress">
      <p role="status">{text}</p>
      <progress aria-label={text} value={run.done} max={run.total} />
      <p className="hint">
        {run.stopping && 'Stopping after this one…'}
        {!run.stopping && run.waiting > 0 && `Too many at once. Going on by itself in about ${run.waiting} seconds.`}
        {!run.stopping && !run.waiting && <>Now: <span dir="auto">{run.title}</span></>}
      </p>
      <div className="bulk-actions">
        <button type="button" onClick={onStop} disabled={run.stopping}>Stop</button>
      </div>
    </section>
  )
}

const TITLES = {
  finished: 'Export finished',
  stopped: 'Export stopped',
  google: 'Export stopped: Google needs your permission again',
}

function Summary({ report, onRetry, onChooseAgain }) {
  const { created, updated, failed, left } = summarize(report.tasks, report.results)
  return (
    <section className="bulk-panel" aria-label="Export summary">
      <h2>{report.ended === 'finished' && left.length > 0 ? 'Some deadlines were not exported' : TITLES[report.ended]}</h2>
      <div role="status">
        <p>
          {deadlines(created.length + updated.length)} of {report.tasks.length} exported: {created.length} added,{' '}
          {updated.length} updated.
        </p>
        {failed.length > 0 && <p className="bulk-failed">{failed.length} failed.</p>}
        {left.length > 0 && <p>{left.length} not exported.</p>}
      </div>

      {failed.length > 0 && (
        <ul aria-label="Failed">
          {failed.map((task) => (
            <li key={task.moodle_id}>
              <span dir="auto">{task.title}</span>: {report.results[task.moodle_id].message}
            </li>
          ))}
        </ul>
      )}
      {left.length > 0 && (
        <details>
          <summary>Not exported</summary>
          <ul aria-label="Not exported">
            {left.map((task) => <li key={task.moodle_id} dir="auto">{task.title}</li>)}
          </ul>
        </details>
      )}

      <div className="bulk-actions">
        {report.ended === 'google' && <Link to="/google">Connect Google Calendar</Link>}
        {failed.length > 0 && (
          <button type="button" onClick={() => onRetry(failed)}>Try the failed again ({failed.length})</button>
        )}
        {left.length > 0 && (
          <button type="button" onClick={() => onRetry(left)}>Export the rest ({left.length})</button>
        )}
        <button type="button" className="link-button" onClick={onChooseAgain}>Choose other deadlines</button>
      </div>
    </section>
  )
}
