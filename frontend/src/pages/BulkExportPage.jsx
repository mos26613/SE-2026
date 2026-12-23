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
import { plural, t, useT } from '../i18n'
import '../lazyPages.css'

const deadlines = (n) => plural(n, '1 deadline', '{n} deadlines')

/**
 * Add many deadlines to Google Calendar at once (User Story 4.4.3, AB#454). Page: /google/export,
 * linked from /google.
 *
 *   1. choose: the upcoming deadlines, by course; "Select all" selects only the ones that are shown
 *   2. progress: one deadline after the other (calendar/bulkExport.js), with a Stop button
 *   3. summary: what was added, updated, failed and not exported; the last two can be tried again
 */
export default function BulkExportPage({ token, waitFor = wait, embedded = false }) {
  useT()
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
        {embedded ? <h2>{t('Export to Google Calendar')}</h2> : <h1>{t('Export to Google Calendar')}</h1>}
        {!embedded && <BackLink to="/google">Back to Google Calendar</BackLink>}
      </header>

      <main>
        {page.status === 'loading' && <p className="status" role="status">{t('Loading your deadlines…')}</p>}

        {page.status === 'error' && (
          <div className="status error" role="alert">
            <p>{page.error}</p>
            <button type="button" onClick={load}>{t('Retry')}</button>
          </div>
        )}

        {ready && !connected && (
          <div className="status">
            <p>{t('To export your deadlines, first connect your Google account.')}</p>
            <Link to="/google">{t('Connect Google Calendar')}</Link>
          </div>
        )}

        {choosing && tasks.length === 0 && (
          <p className="status empty">{t('You have no upcoming deadlines to export.')}</p>
        )}

        {choosing && tasks.length > 0 && (
          <>
            <div className="bulk-tools">
              {courses.length > 1 && (
                <label>
                  {t('Course')}{' '}
                  <select value={course} onChange={(e) => setCourse(e.target.value)}>
                    <option value={ALL_COURSES}>{t('All courses')}</option>
                    {courses.map((c) => (
                      <option key={c.key} value={c.key} dir="auto">{displayCourseName(c.name)} ({c.task_count})</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                <input type="checkbox" checked={allShownSelected} onChange={() => select(shown, !allShownSelected)} />{' '}
                {course ? t('Select all in this course ({n})', { n: shown.length }) : t('Select all ({n})', { n: shown.length })}
              </label>
            </div>

            <ul className="bulk-list" aria-label={t('Upcoming deadlines')}>
              {shown.map((task) => (
                <li key={task.moodle_id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.has(task.moodle_id)}
                      onChange={(e) => select([task], e.target.checked)}
                    />
                    <span className="bulk-title" dir="auto">{task.title}</span>
                    {inCalendar.has(task.moodle_id) && <span className="bulk-badge">✓ {t('In calendar')}</span>}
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
                {t('Export {deadlines}', { deadlines: deadlines(chosen.length) })}
              </button>
              {hiddenChosen > 0 && <span className="hint">{t('Including {n} you selected in other courses.', { n: hiddenChosen })}</span>}
            </div>
            <p className="hint">{t('A deadline that is already in your calendar is updated, not added again.')}</p>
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
  const text = t('Exported {done} of {deadlines}', { done: run.done, deadlines: deadlines(run.total) })
  return (
    <section className="bulk-panel" aria-label={t('Export progress')}>
      <p role="status">{text}</p>
      <progress aria-label={text} value={run.done} max={run.total} />
      <p className="hint">
        {run.stopping && t('Stopping after this one…')}
        {!run.stopping && run.waiting > 0 && t('Too many at once. Going on by itself in about {n} seconds.', { n: run.waiting })}
        {!run.stopping && !run.waiting && <>{t('Now:')} <span dir="auto">{run.title}</span></>}
      </p>
      <div className="bulk-actions">
        <button type="button" onClick={onStop} disabled={run.stopping}>{t('Stop')}</button>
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
    <section className="bulk-panel" aria-label={t('Export summary')}>
      <h2>{report.ended === 'finished' && left.length > 0 ? t('Some deadlines were not exported') : t(TITLES[report.ended])}</h2>
      <div role="status">
        <p>
          {t('{deadlines} of {total} exported: {added} added, {updated} updated.', {
            deadlines: deadlines(created.length + updated.length), total: report.tasks.length, added: created.length, updated: updated.length,
          })}
        </p>
        {failed.length > 0 && <p className="bulk-failed">{t('{n} failed.', { n: failed.length })}</p>}
        {left.length > 0 && <p>{t('{n} not exported.', { n: left.length })}</p>}
      </div>

      {failed.length > 0 && (
        <ul aria-label={t('Failed')}>
          {failed.map((task) => (
            <li key={task.moodle_id}>
              <span dir="auto">{task.title}</span>: {report.results[task.moodle_id].message}
            </li>
          ))}
        </ul>
      )}
      {left.length > 0 && (
        <details>
          <summary>{t('Not exported')}</summary>
          <ul aria-label={t('Not exported')}>
            {left.map((task) => <li key={task.moodle_id} dir="auto">{task.title}</li>)}
          </ul>
        </details>
      )}

      <div className="bulk-actions">
        {report.ended === 'google' && <Link to="/google">{t('Connect Google Calendar')}</Link>}
        {failed.length > 0 && (
          <button type="button" onClick={() => onRetry(failed)}>{t('Try the failed again ({n})', { n: failed.length })}</button>
        )}
        {left.length > 0 && (
          <button type="button" onClick={() => onRetry(left)}>{t('Export the rest ({n})', { n: left.length })}</button>
        )}
        <button type="button" className="link-button" onClick={onChooseAgain}>{t('Choose other deadlines')}</button>
      </div>
    </section>
  )
}
