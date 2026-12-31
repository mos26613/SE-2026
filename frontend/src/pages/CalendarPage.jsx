import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { deleteReminder, fetchReminders, fetchSemester, fetchTasks } from '../api'
import { supabase } from '../supabase'
import { formatDeadline } from '../format'
import SemesterSettings from '../components/SemesterSettings'
import { personalItems } from '../calendar/personal'
import { clampDay, inSemester, parseSemester, periodInSemester } from '../calendar/semester'
import BackLink from '../components/BackLink'
import { displayCourseName } from '../tasks/courseName'
import { plural, t, useT } from '../i18n'
import Icon from '../components/Icon'
import {
  addDays,
  addMonths,
  dayKey,
  dayNumber,
  eventsByDay,
  monthTitle,
  monthWeeks,
  sameMonth,
  weekDays,
  weekTitle,
  weekdayNames,
} from '../calendar/grid'
import '../lazyPages.css'

const BUSY_DAY = 3 // a day with this many deadlines or more is marked busy

/**
 * Semester calendar (User Story 4.3.3, AB#29): every deadline on a month or week calendar, so the
 * student sees busy weeks in advance. Clicking a deadline opens its details.
 * With semester dates saved (User Story 4.3.4, AB#30), the calendar shows only the semester: paging
 * stops at its first and last month or week, days outside it are faded and empty, and the
 * calendar opens on the nearest semester day.
 * Layout and decisions: docs/ui/calendar.md.
 */
export default function CalendarPage({ token, initialDay, embedded = false }) {
  useT()
  const navigate = useNavigate()
  const [state, setState] = useState({ status: 'loading', tasks: [], error: '' })
  const [view, setView] = useState('month')
  const [day, setDay] = useState(() => initialDay ?? dayKey(new Date()))
  const [selected, setSelected] = useState(null)
  const [semester, setSemesterState] = useState(null)
  const [semesterNote, setSemesterNote] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [deleteNote, setDeleteNote] = useState('') // a deleted reminder whose calendar event is still there
  const today = dayKey(new Date())

  const load = useCallback(async () => {
    setState({ status: 'loading', tasks: [], error: '' })
    try {
      // The semester dates are optional: if they cannot be read, the calendar still works, unlimited.
      // The student's reminders and events (US 5.3.3) are optional too: without them, deadlines only.
      const [tasks, saved, personal] = await Promise.all([
        fetchTasks(token),
        fetchSemester(token).then(
          (data) => ({ semester: parseSemester(data), note: '' }),
          (err) => ({
            semester: null,
            note: err.status === 401 ? '' : t('Could not load your semester dates, so every month is shown.'),
            err,
          }),
        ),
        fetchReminders(token).then(personalItems, () => []),
      ])
      if (saved.err?.status === 401) throw saved.err
      setSemesterState(saved.semester)
      setSemesterNote(saved.note)
      setDay((d) => clampDay(d, saved.semester))
      // A task the student removed (Bug AB#597) is not on the calendar.
      setState({ status: 'ready', tasks: [...tasks.filter((t) => t.status !== 'dismissed'), ...personal], error: '' })
    } catch (err) {
      if (err.status === 401) {
        await supabase.auth.signOut()
        navigate('/login', { replace: true })
        return
      }
      setState({ status: 'error', tasks: [], error: err.message })
    }
  }, [token, navigate])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!selected) return undefined
    const close = (e) => e.key === 'Escape' && setSelected(null)
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [selected])

  // US 5.3.3: delete one of the student's own reminders or events from its details.
  const removePersonal = async (item) => {
    setDeleteError('')
    setDeleteNote('')
    try {
      const answer = await deleteReminder(token, item.reminder_id)
      // Review of PR #176: deleted here, but its Google Calendar event could not be deleted and may still alert.
      if (answer?.calendar_event_left) {
        setDeleteNote(t('The reminder is deleted, but its event is still in Google Calendar. Delete it there, or connect Google again.'))
      }
    } catch (err) {
      if (err.status !== 404) {
        setDeleteError(err.message)
        return
      }
    }
    setState((s) => ({ ...s, tasks: s.tasks.filter((t) => t.moodle_id !== item.moodle_id) }))
    setSelected(null)
  }

  const setSemester = (next) => {
    setSemesterState(next)
    setSemesterNote('')
    setDay((d) => clampDay(d, next))
  }

  const events = eventsByDay(state.tasks)
  const target = (direction) => (view === 'month' ? addMonths(day, direction) : addDays(day, 7 * direction))
  const canStep = (direction) => periodInSemester(view, target(direction), semester)
  const step = (direction) => setDay(clampDay(target(direction), semester))
  const hiddenCount = semester
    ? Object.entries(events).filter(([key]) => !inSemester(key, semester)).reduce((n, [, list]) => n + list.length, 0)
    : 0
  const rows = view === 'month' ? monthWeeks(day) : [weekDays(day)]

  return (
    <div className="calendar-page">
      {/* Inside the Calendar page's tabs (US 4.3.5) the page header is the tabs' one. */}
      {!embedded && (
        <header className="dashboard-header">
          <BackLink to="/">Back to my tasks</BackLink>
          <h1>{t('Semester calendar')}</h1>
        </header>
      )}

      <div className="calendar-toolbar">
        <div className="calendar-nav">
          <button type="button" onClick={() => step(-1)} disabled={!canStep(-1)} aria-label={view === 'month' ? t('Previous month') : t('Previous week')}><Icon name="chevronLeft" /></button>
          <button
            type="button"
            onClick={() => setDay(clampDay(today, semester))}
            title={inSemester(today, semester) ? undefined : t('Today is outside the semester')}
          >
            {t('Today')}
          </button>
          <button type="button" onClick={() => step(1)} disabled={!canStep(1)} aria-label={view === 'month' ? t('Next month') : t('Next week')}><Icon name="chevronRight" /></button>
          <h2 className="calendar-title" aria-live="polite">{view === 'month' ? monthTitle(day) : weekTitle(day)}</h2>
        </div>
        <div className="view-toggle" role="group" aria-label={t('Calendar view')}>
          <button type="button" aria-pressed={view === 'month'} onClick={() => setView('month')}>{t('Month')}</button>
          <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>{t('Week')}</button>
        </div>
      </div>

      {state.status === 'ready' && (
        <>
          <SemesterSettings token={token} semester={semester} onChange={setSemester} />
          {semesterNote && <p className="hint">{semesterNote}</p>}
          {deleteNote && <p className="hint" role="status">{deleteNote}</p>}
          {hiddenCount > 0 && (
            <p className="hint">
              {plural(hiddenCount, '1 deadline is outside the semester and not shown.', '{n} deadlines are outside the semester and not shown.')}
            </p>
          )}
        </>
      )}

      {state.status === 'loading' && <p className="status" role="status">{t('Loading your deadlines…')}</p>}
      {state.status === 'error' && (
        <div className="status error" role="alert">
          <p>{state.error}</p>
          <button type="button" onClick={load}>{t('Retry')}</button>
        </div>
      )}

      {state.status === 'ready' && (
        <table className={`calendar-grid view-${view}`} aria-label={view === 'month' ? monthTitle(day) : weekTitle(day)}>
          <thead>
            <tr>{weekdayNames().map((w) => <th key={w} scope="col">{w}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((week) => (
              <tr key={week[0]}>
                {week.map((key) => {
                  const outside = !inSemester(key, semester)
                  const dayEvents = outside ? [] : events[key] || []
                  const classes = ['calendar-day']
                  if (outside) classes.push('outside-semester')
                  if (view === 'month' && !sameMonth(key, day)) classes.push('other-month')
                  if (key === today) classes.push('today')
                  const deadlines = dayEvents.filter((e) => !e.task.personal).length
                  const own = dayEvents.length - deadlines
                  if (deadlines >= BUSY_DAY) classes.push('busy') // only deadlines make a day busy
                  return (
                    <td key={key} className={classes.join(' ')} data-day={key}>
                      <span className="day-number">{dayNumber(key)}</span>
                      {dayEvents.length > 0 && (
                        <ul
                          className="day-events"
                          aria-label={[
                            deadlines ? plural(deadlines, '1 deadline', '{n} deadlines') : '',
                            own ? plural(own, '1 reminder or event', '{n} reminders and events') : '',
                          ].filter(Boolean).join(t(' and ')) + t(' on {day}', { day: key })}
                        >
                          {dayEvents.map(({ task, time }) => (
                            <li key={task.moodle_id}>
                              <button
                                type="button"
                                className={`calendar-event${task.status === 'done' ? ' done' : ''}${task.personal ? ' personal' : ''}`}
                                onClick={() => { setDeleteError(''); setSelected(task) }}
                                title={`${time} ${task.title}`}
                              >
                                <span className="event-time">{time}</span> <span className="event-title" dir="auto">{task.title}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selected && (
        <div className="dialog-backdrop" onClick={() => setSelected(null)}>
          <div
            className="task-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="task-dialog-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="task-dialog-title" dir="auto">{selected.title}</h2>
            {selected.personal ? (
              <dl>
                <dt>{t('Type')}</dt>
                <dd>{selected.personal === 'event' ? t('Event') : t('Reminder')} {t('(added from the assistant)')}</dd>
                <dt>{t('When')}</dt>
                <dd>{formatDeadline(selected.due_date)}{selected.ends_at && ` – ${formatDeadline(selected.ends_at)}`}</dd>
              </dl>
            ) : (
            <dl>
              <dt>{t('Course')}</dt>
              <dd dir="auto">{selected.course_name ? displayCourseName(selected.course_name) : t('No course')}</dd>
              <dt>{t('Deadline')}</dt>
              <dd>{formatDeadline(selected.due_date)}</dd>
              <dt>{t('Status')}</dt>
              <dd>{selected.status === 'done' ? t('Done') : t('Open')}</dd>
              {selected.ai_summary && (
                <>
                  <dt>{t('Summary')}</dt>
                  <dd dir="auto">{selected.ai_summary}</dd>
                </>
              )}
            </dl>
            )}
            {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
            <div className="dialog-actions">
              {selected.personal && (
                <button type="button" className="link-button" onClick={() => removePersonal(selected)}>
                  {t('Delete')}
                </button>
              )}
              {selected.moodle_url && (
                <a href={selected.moodle_url} target="_blank" rel="noreferrer">{t('Open in Moodle')}</a>
              )}
              <button type="button" onClick={() => setSelected(null)} autoFocus>{t('Close')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
