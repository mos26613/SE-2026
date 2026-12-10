import { useState } from 'react'

const WHEN = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
})
const TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' })

export const formatWhen = (iso) => WHEN.format(new Date(iso))

/**
 * A reminder or an event the assistant prepared (User Story 5.3.3, AB#45, task AB#157). Nothing is
 * created until the student presses Confirm: the card shows exactly what will be saved, in Israel
 * time, and says when no time was given and 09:00 was assumed. Cancel leaves nothing behind.
 *
 * `proposal.state`: pending (default), saving, added, cancelled. `onConfirm` saves it and throws
 * an error with a message for the student; the card then shows it and Confirm works again.
 */
export default function ProposalCard({ proposal, onConfirm, onCancel }) {
  const [error, setError] = useState('')
  const state = proposal.state || 'pending'
  const label = proposal.kind === 'event' ? 'Event' : 'Reminder'

  async function confirm() {
    setError('')
    try {
      await onConfirm()
    } catch (err) {
      setError(err?.message || 'Could not save it. Please try again.')
    }
  }

  return (
    <div className={`chat-proposal state-${state}`} role="group" aria-label={`${label} to confirm`}>
      <p className="proposal-title">
        <strong>{label}:</strong> <span dir="auto">{proposal.title}</span>
      </p>
      <p className="proposal-when">
        <time dateTime={proposal.starts_at}>{formatWhen(proposal.starts_at)}</time>
        {proposal.ends_at && <> – <time dateTime={proposal.ends_at}>{TIME.format(new Date(proposal.ends_at))}</time></>}
        {proposal.time_given === false && <span className="proposal-note"> (no time was given, so 09:00)</span>}
      </p>
      {state === 'pending' || state === 'saving' ? (
        <div className="proposal-actions">
          <button type="button" onClick={confirm} disabled={state === 'saving'}>
            {state === 'saving' ? 'Adding…' : 'Confirm'}
          </button>
          <button type="button" className="link-button" onClick={onCancel} disabled={state === 'saving'}>Cancel</button>
        </div>
      ) : (
        <p className="proposal-status" role="status">
          {state === 'added' ? `✓ Added. You'll see it in the semester calendar.` : 'Cancelled: nothing was added.'}
        </p>
      )}
      {error && <p className="proposal-error" role="alert">{error}</p>}
    </div>
  )
}
