import { useCallback, useEffect, useState } from 'react'
import { fetchCalendarUpdates, markCalendarUpdatesSeen } from '../api'
import { formatDeadline } from '../format'
import { displayCourseName } from '../tasks/courseName'

/**
 * The Google Calendar status panel (User Story 4.4.4, AB#459), on the Google Calendar page for a
 * connected student:
 * - the "Moodle deadlines" calendar and when a sync last found it up to date with Moodle (AC 1);
 * - the events the sync updated because Moodle changed, until the student presses "Got it" (AC 2);
 * - the prompt to connect again when Google refused the access (AC 3) is shown by the page itself,
 *   next to its Connect button.
 *
 * `google` is GET /api/google/status. A failure to load the updates is shown in the panel and never
 * hides the rest of the page; a 401 goes to `onError`, which signs out.
 */
export default function CalendarStatusPanel({ token, google, onError }) {
  const [updates, setUpdates] = useState({ status: 'loading', items: [], error: '' })
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setUpdates({ status: 'ready', items: await fetchCalendarUpdates(token), error: '' })
    } catch (err) {
      if (err.status === 401) return onError(err)
      setUpdates({ status: 'error', items: [], error: err.message })
    }
  }, [token, onError])

  useEffect(() => {
    load()
  }, [load])

  async function dismiss() {
    setBusy(true)
    try {
      await markCalendarUpdatesSeen(token)
      setUpdates({ status: 'ready', items: [], error: '' })
    } catch (err) {
      if (err.status === 401) return onError(err)
      setUpdates((u) => ({ ...u, error: err.message }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="calendar-status" aria-label="Calendar sync status">
      <h2>Sync with Moodle</h2>
      {google.has_calendar ? (
        <p>
          {google.calendar_checked_at ? (
            <>
              Your &quot;Moodle deadlines&quot; calendar was last synced with Moodle on{' '}
              <time dateTime={google.calendar_checked_at}>{formatDeadline(google.calendar_checked_at)}</time>.
            </>
          ) : (
            <>Your &quot;Moodle deadlines&quot; calendar has not been synced with Moodle yet.</>
          )}
        </p>
      ) : (
        <p>No &quot;Moodle deadlines&quot; calendar yet. It is created when you add your first deadline.</p>
      )}

      {updates.status === 'ready' && updates.items.length > 0 && (
        <div className="calendar-updates" role="status">
          <p>
            <strong>
              {updates.items.length === 1 ? '1 event was' : `${updates.items.length} events were`} updated because
              Moodle changed:
            </strong>
          </p>
          <ul>
            {updates.items.map((u) => (
              <li key={u.moodle_id}>
                <span dir="auto">{u.title}</span>
                {u.course_name && (
                  <>
                    {' '}(<span dir="auto">{displayCourseName(u.course_name)}</span>)
                  </>
                )}
                {u.due_date && <> — now due {formatDeadline(u.due_date)}</>}
              </li>
            ))}
          </ul>
          <button type="button" onClick={dismiss} disabled={busy}>
            {busy ? 'Saving…' : 'Got it'}
          </button>
        </div>
      )}

      {updates.error && <p className="google-error" role="alert">{updates.error}</p>}
    </section>
  )
}
