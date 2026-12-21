import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDeadline } from '../format'
import { t, useT } from '../i18n'
import Icon from './Icon'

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
        // A small green calendar with a tick (Bug AB#631); the words are for screen readers and the tooltip.
        <span className="in-calendar-badge" title={t('Added {date}', { date: formatDeadline(addedAt) })}>
          <Icon name="calendarCheck" />
          <span className="visually-hidden">{t('In calendar')}</span>
        </span>
      )}
      {/* An icon button with a tooltip (Bug AB#631); its name stays the text below. */}
      <button
        type="button"
        className="icon-button calendar-add"
        title={addedAt ? t('Update in calendar') : t('Add to calendar')}
        onClick={add}
        disabled={busy}
        aria-busy={busy}
      >
        <Icon name={addedAt ? 'refresh' : 'calendarPlus'} />
        <span className="visually-hidden">{busy ? t('Adding…') : addedAt ? t('Update in calendar') : t('Add to calendar')}</span>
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
