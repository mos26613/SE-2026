import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDeadline } from '../format'
import { t, useT } from '../i18n'

/**
 * "Add to calendar" on a task card (User Story 4.4.2, AB#449). Adds the deadline to the student's
 * Google Calendar with US 3.4.1's export (POST /api/tasks/calendar), in one click.
 *
 * - Shown only when a Google account is connected and the task has a deadline (the card hides it otherwise).
 * - While it works: "Adding…", disabled. After it worked: the "In calendar" badge, and the button
 *   becomes "Update in calendar" (the export updates the event if the deadline moved).
 * - When it fails: the reason, and the button can be clicked again. If Google's access has expired
 *   (409), a link to reconnect.
 */
export default function CalendarButton({ addedAt, onAdd }) {
  useT()
  const [state, setState] = useState({ status: 'idle', error: '', reconnect: false })
  const busy = state.status === 'adding'

  async function add() {
    setState({ status: 'adding', error: '', reconnect: false })
    try {
      await onAdd()
      setState({ status: 'idle', error: '', reconnect: false })
    } catch (err) {
      setState({
        status: 'error',
        error: err?.message || t('Could not add the deadline to Google Calendar. Please try again.'),
        reconnect: err?.status === 409,
      })
    }
  }

  return (
    <div className="calendar-export">
      {addedAt && (
        <span className="in-calendar-badge" title={t('Added {date}', { date: formatDeadline(addedAt) })}>
          <span aria-hidden="true">✓ </span>{t('In calendar')}
        </span>
      )}
      <button type="button" className="calendar-add" onClick={add} disabled={busy} aria-busy={busy}>
        {busy ? t('Adding…') : addedAt ? t('Update in calendar') : t('Add to calendar')}
      </button>
      {state.status === 'error' && (
        <p className="calendar-export-error" role="alert">
          {state.error}
          {state.reconnect && (
            <>
              {' '}
              <Link to="/google">{t('Connect Google again')}</Link>
            </>
          )}
        </p>
      )}
    </div>
  )
}
