import { useEffect, useState } from 'react'
import { clearSemester, saveSemester } from '../api'
import { semesterError } from '../calendar/semester'

const dayFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' })
export const formatDay = (key) => dayFormat.format(new Date(`${key}T00:00:00Z`))

/**
 * The semester dates form (User Story 4.3.4, AB#30, task AB#88). Shows the saved range; "Edit"
 * opens two date fields. The dates are checked here with the server's rules (calendar/semester.js)
 * before they are sent, and the server's own message is shown if it still refuses them.
 */
export default function SemesterSettings({ token, semester, onChange }) {
  const [editing, setEditing] = useState(false)
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setStart(semester?.start ?? '')
    setEnd(semester?.end ?? '')
  }, [semester, editing])

  const run = async (action, next) => {
    setBusy(true)
    setError('')
    try {
      await action()
      onChange(next)
      setEditing(false)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const submit = (e) => {
    e.preventDefault()
    const problem = semesterError(start, end)
    if (problem) {
      setError(problem)
      return
    }
    run(() => saveSemester(token, start, end), { start, end })
  }

  if (!editing) {
    return (
      <section className="semester-settings" aria-label="Semester dates">
        <p>
          {semester
            ? <>Semester: <strong>{formatDay(semester.start)} – {formatDay(semester.end)}</strong>. The calendar shows only these days.</>
            : 'Set your semester dates to see only the semester in the calendar.'}
        </p>
        <button type="button" onClick={() => { setError(''); setEditing(true) }}>
          {semester ? 'Edit semester dates' : 'Set semester dates'}
        </button>
        {semester && (
          <button type="button" className="link-button" disabled={busy} onClick={() => run(() => clearSemester(token), null)}>
            Show all months
          </button>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
      </section>
    )
  }

  return (
    <section className="semester-settings" aria-label="Semester dates">
      <form onSubmit={submit} noValidate>
        <label>
          First day
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label>
          Last day
          <input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} required />
        </label>
        <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" onClick={() => { setError(''); setEditing(false) }} disabled={busy}>Cancel</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  )
}
