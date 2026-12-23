import { useEffect, useState } from 'react'
import { clearSemester, saveSemester } from '../api'
import { semesterError } from '../calendar/semester'
import { dateFormatter, useT } from '../i18n'
import '../lazyPages.css'

const DAY = { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }
export const formatDay = (key) => dateFormatter(DAY).format(new Date(`${key}T00:00:00Z`))

/**
 * The semester dates form (User Story 4.3.4, AB#30, task AB#88). Shows the saved range; "Edit"
 * opens two date fields. The dates are checked here with the server's rules (calendar/semester.js)
 * before they are sent, and the server's own message is shown if it still refuses them.
 */
export default function SemesterSettings({ token, semester, onChange }) {
  const t = useT()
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
      setError(t(problem))
      return
    }
    run(() => saveSemester(token, start, end), { start, end })
  }

  if (!editing) {
    return (
      <section className="semester-settings" aria-label={t('Semester dates')}>
        <p>
          {semester
            ? <>{t('Semester:')} <strong>{formatDay(semester.start)} – {formatDay(semester.end)}</strong>. {t('The calendar shows only these days.')}</>
            : t('Set your semester dates to see only the semester in the calendar.')}
        </p>
        <button type="button" onClick={() => { setError(''); setEditing(true) }}>
          {semester ? t('Edit semester dates') : t('Set semester dates')}
        </button>
        {semester && (
          <button type="button" className="link-button" disabled={busy} onClick={() => run(() => clearSemester(token), null)}>
            {t('Show all months')}
          </button>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
      </section>
    )
  }

  return (
    <section className="semester-settings" aria-label={t('Semester dates')}>
      <form onSubmit={submit} noValidate>
        <label>
          {t('First day')}
          <input type="date" value={start} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label>
          {t('Last day')}
          <input type="date" value={end} min={start || undefined} onChange={(e) => setEnd(e.target.value)} required />
        </label>
        <button type="submit" disabled={busy}>{busy ? t('Saving…') : t('Save')}</button>
        <button type="button" onClick={() => { setError(''); setEditing(false) }} disabled={busy}>{t('Cancel')}</button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  )
}
