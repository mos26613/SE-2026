import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDeadline } from '../format'
import { t, useT } from '../i18n'
import Icon from './Icon'

/**
 * "Add to calendar" on a task card (User Story 4.4.2, AB#449). Adds the deadline to the student's
 * Google Calendar with US 3.4.1's export (POST /api/tasks/calendar), in one click.
 *
 * Since Bug AB#631 the action is an item of the card's ⋯ menu ("Add to calendar", or "Update in
 * calendar" once added: the export updates the event if the deadline moved). This file keeps what the
 * card shows around it:
 * - useCalendarAdd(onAdd): the action, and its state while it works and when it fails;
 * - CalendarStatus: the green "In calendar" calendar icon once added, "Adding…" while it works, and
 *   the reason when it fails. If Google's access has expired (409), a link to connect again.
 */
export function useCalendarAdd(onAdd) {
  const [state, setState] = useState({ status: 'idle', error: '', reconnect: false })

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

  return { ...state, busy: state.status === 'adding', add }
}

/** The badge and the progress of "Add to calendar", next to the card's other icons. */
export function CalendarStatus({ addedAt, busy }) {
  useT()
  if (busy) {
    return (
      <span className="in-calendar-badge adding" role="status" title={t('Adding…')}>
        <Icon name="calendarPlus" />
        <span className="visually-hidden">{t('Adding…')}</span>
      </span>
    )
  }
  if (!addedAt) return null
  // A small green calendar with a tick (Bug AB#631); the words are for screen readers and the tooltip.
  return (
    <span className="in-calendar-badge" title={t('Added {date}', { date: formatDeadline(addedAt) })}>
      <Icon name="calendarCheck" />
      <span className="visually-hidden">{t('In calendar')}</span>
    </span>
  )
}

/** Why adding failed, under the card's buttons. */
export function CalendarError({ error, reconnect }) {
  useT()
  if (!error) return null
  return (
    <p className="calendar-export-error" role="alert">
      {error}
      {reconnect && (
        <>
          {' '}
          <Link to="/google">{t('Connect Google again')}</Link>
        </>
      )}
    </p>
  )
}
