import { useState } from 'react'
import { Link } from 'react-router-dom'
import { dateFormatter, t, useT } from '../i18n'

const WHEN = { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }
const TIME = { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' }

export const formatWhen = (iso) => dateFormatter(WHEN).format(new Date(iso))

/**
 * A reminder or an event the assistant prepared (User Story 5.3.3, AB#45, task AB#157). Nothing is
 * created until the student presses Confirm: the card shows exactly what will be saved, in Israel
 * time, and says when no time was given and 09:00 was assumed. Cancel leaves nothing behind.
 *
 * `proposal.state`: pending (default), saving, added, cancelled. `onConfirm` saves it and throws
 * an error with a message for the student; the card then shows it and Confirm works again.
 *
 * User Story 4.4.5 (AB#668): once saved, "Add to calendar" puts it in the student's Google Calendar
 * (`onAddToCalendar`), so the phone alerts at its time. Nothing is added by itself: the student decides.
 * `proposal.calendar`: undefined, adding, added, not-connected (no Google account, or it expired: a link
 * to connect, and the calendar file through `onDownload`), error (with `calendarError`).
 */
export default function ProposalCard({ proposal, onConfirm, onCancel, onAddToCalendar, onDownload }) {
  useT()
  const [error, setError] = useState('')
  const state = proposal.state || 'pending'
  const label = proposal.kind === 'event' ? t('Event') : t('Reminder')

  async function confirm() {
    setError('')
    try {
      await onConfirm()
    } catch (err) {
      setError(err?.message || t('Could not save it. Please try again.'))
    }
  }

  return (
    <div className={`chat-proposal state-${state}`} role="group" aria-label={proposal.kind === 'event' ? t('Event to confirm') : t('Reminder to confirm')}>
      <p className="proposal-title">
        <strong>{label}:</strong> <span dir="auto">{proposal.title}</span>
      </p>
      <p className="proposal-when">
        <time dateTime={proposal.starts_at}>{formatWhen(proposal.starts_at)}</time>
        {proposal.ends_at && <> – <time dateTime={proposal.ends_at}>{dateFormatter(TIME).format(new Date(proposal.ends_at))}</time></>}
        {proposal.time_given === false && <span className="proposal-note"> {t('(no time was given, so 09:00)')}</span>}
      </p>
      {state === 'pending' || state === 'saving' ? (
        <div className="proposal-actions">
          <button type="button" onClick={confirm} disabled={state === 'saving'}>
            {state === 'saving' ? t('Adding…') : t('Confirm')}
          </button>
          <button type="button" className="link-button" onClick={onCancel} disabled={state === 'saving'}>{t('Cancel')}</button>
        </div>
      ) : (
        <p className="proposal-status" role="status">
          {state === 'added' ? t("✓ Added. You'll see it in the semester calendar.") : t('Cancelled: nothing was added.')}
        </p>
      )}
      {state === 'added' && proposal.reminderId && onAddToCalendar && (
        <ReminderCalendar proposal={proposal} onAdd={onAddToCalendar} onDownload={onDownload} />
      )}
      {error && <p className="proposal-error" role="alert">{error}</p>}
    </div>
  )
}

/** "Add to calendar" under a saved reminder, and what came of it (US 4.4.5). */
function ReminderCalendar({ proposal, onAdd, onDownload }) {
  const [downloadError, setDownloadError] = useState('')
  const calendar = proposal.calendar

  async function download() {
    setDownloadError('')
    try {
      await onDownload()
    } catch (err) {
      setDownloadError(err?.message || t('Could not export your deadlines. Please try again.'))
    }
  }

  if (calendar === 'added') {
    return (
      <p className="proposal-calendar" role="status">
        {t('Added to Google Calendar. Make sure notifications are on in the Google Calendar app.')}
      </p>
    )
  }
  if (calendar === 'not-connected') {
    return (
      <div className="proposal-calendar" role="alert">
        <p>{t('To get a notification, connect a Google calendar.')}</p>
        <p className="proposal-actions">
          <Link to="/calendar?tab=google">{t('Connect Google Calendar')}</Link>
          {onDownload && (
            <button type="button" className="link-button" onClick={download}>{t('Download a calendar file')}</button>
          )}
        </p>
        {downloadError && <p className="proposal-error">{downloadError}</p>}
      </div>
    )
  }
  return (
    <div className="proposal-actions">
      <button type="button" onClick={onAdd} disabled={calendar === 'adding'}>
        {calendar === 'adding' ? t('Adding…') : t('Add to calendar')}
      </button>
      {calendar === 'error' && proposal.calendarError && (
        <p className="proposal-error" role="alert">{proposal.calendarError}</p>
      )}
    </div>
  )
}
