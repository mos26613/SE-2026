import { useState } from 'react'
import { Link } from 'react-router-dom'
import { formatDeadline } from '../format'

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
        error: err?.message || 'Could not add the deadline to Google Calendar. Please try again.',
        reconnect: err?.status === 409,
      })
    }
  }

  return (
    <div className="calendar-export">
      {addedAt && (
        <span className="in-calendar-badge" title={`Added ${formatDeadline(addedAt)}`}>
          <span aria-hidden="true">✓ </span>In calendar
        </span>
      )}
      <button type="button" className="calendar-add" onClick={add} disabled={busy} aria-busy={busy}>
        {busy ? 'Adding…' : addedAt ? 'Update in calendar' : 'Add to calendar'}
      </button>
      {state.status === 'error' && (
        <p className="calendar-export-error" role="alert">
          {state.error}
          {state.reconnect && (
            <>
              {' '}
              <Link to="/google">Connect Google again</Link>
            </>
          )}
        </p>
      )}
    </div>
  )
}
