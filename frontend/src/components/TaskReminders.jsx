import { useState } from 'react'
import { Link } from 'react-router-dom'
import { addReminderToCalendar, createReminder, deleteReminder } from '../api'
import { dateFormatter, plural, useT } from '../i18n'
import Icon from './Icon'
import './TaskReminders.css'

/**
 * Reminders the student sets from a task (User Story 4.4.5, AB#668, part 2). The student decides: nothing
 * is set, moved or deleted by itself. Loaded only when a card needs it (TaskCard), with its own small code.
 *
 * - The card lists the task's upcoming reminders, each with its time and a delete button.
 * - mode 'new': "Set a reminder" from the card's ⋯ menu. It is saved with the task's id (moodle_id), and
 *   with Google connected it can go to Google Calendar too; without Google, the card says how to get a
 *   notification (connect Google Calendar).
 * - The deadline moved on Moodle (the server's "deadline changed" notice, previous_due_date): offers to move
 *   the reminders by as much, to choose another time, or to keep them. The answer closes the deadline notice
 *   first (`onAcknowledge`), also on a task with notes, so the question is asked once, on every device: a
 *   second "Move it" would move the reminder again (review of PR #179).
 * - mode 'done' (Finished): "Well done! Cancel the reminder?". mode 'trash' (Move to trash): "This task has
 *   a reminder. Delete it too?". Either way the task is then marked done or moved to the trash (`onDecided`).
 *
 * There is no edit endpoint: moving a reminder saves the new one first, then deletes the old one (whose
 * Google Calendar event the server deletes), and adds the new one to the calendar if the old one was there.
 * When the server could not delete an event (Google needs signing in again, or failed), the card says that it
 * is still in Google Calendar (review of PR #176).
 *
 *   items      the task's upcoming reminders (GET /api/reminders, this task's moodle_id)
 *   token      the student's access token
 *   connected  whether Google Calendar is connected (null: not known yet)
 *   onChanged  reload the reminders after a change
 *   onDecided  for 'done' and 'trash': go on with the status change
 *   onAcknowledge  close the deadline notice; resolves to false when that failed (then nothing is moved)
 *   onClose    close the form or the question
 */
const WHEN = { timeZone: 'Asia/Jerusalem', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

/** A Date as the value of <input type="datetime-local">, in the browser's time zone. */
export function inputValue(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}

/** The first time offered for a new reminder: a day before the deadline, or in an hour when that has passed. */
export function suggestedTime(task, now = new Date()) {
  const soon = new Date(Math.ceil((now.getTime() + HOUR) / (15 * 60000)) * 15 * 60000)
  const due = task.due_date ? new Date(task.due_date) : null
  const dayBefore = due ? new Date(due.getTime() - DAY) : null
  return dayBefore && dayBefore > soon ? dayBefore : soon
}

/** How far the deadline moved, in days when whole days, otherwise in hours: "2 days", "5 hours". */
export function describeShift(ms) {
  const size = Math.abs(ms)
  if (size % DAY === 0) return plural(size / DAY, 'one day', '{n} days')
  return plural(Math.max(1, Math.round(size / HOUR)), 'one hour', '{n} hours')
}

export default function TaskReminders({
  task, mode = null, items = [], token, connected = null, onChanged, onDecided, onAcknowledge, onClose,
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(null) // after saving: 'calendar' | 'connect' | 'saved'; 'left' after deleting
  const [answered, setAnswered] = useState(false) // the student answered the moved-deadline question
  const [choosing, setChoosing] = useState(null) // the reminder whose new time the student is choosing
  const [when, setWhen] = useState(() => inputValue(suggestedTime(task)))
  const [toCalendar, setToCalendar] = useState(true)

  const shift = task.deadline_change_pending && task.previous_due_date && task.due_date
    ? new Date(task.due_date) - new Date(task.previous_due_date)
    : 0

  async function run(action) {
    setBusy(true)
    setError('')
    try {
      return await action()
    } catch (err) {
      setError(err?.message || t('Could not save the reminder. Please try again.'))
      return undefined
    } finally {
      setBusy(false)
    }
  }

  /** Save a reminder for this task at `startsAt`, like `like` (its kind and length) when moving one. */
  async function save(startsAt, like = null, calendar = false) {
    if (startsAt <= new Date()) throw new Error(t('This time has already passed. Choose a later one.'))
    const length = like?.ends_at ? new Date(like.ends_at) - new Date(like.starts_at) : null
    const saved = await createReminder(token, {
      kind: like?.kind ?? 'reminder',
      title: like?.title ?? task.title.slice(0, 200),
      starts_at: startsAt.toISOString(),
      ends_at: length ? new Date(startsAt.getTime() + length).toISOString() : null,
      moodle_id: task.moodle_id,
    })
    let inCalendar = false
    if (calendar && saved?.id) {
      try {
        await addReminderToCalendar(token, saved.id)
        inCalendar = true
      } catch {
        // The reminder is saved; the card shows it without the calendar badge, and it can be set again.
      }
    }
    return { saved, inCalendar }
  }

  /** Delete a reminder. True when its Google Calendar event could not be deleted and is still there. */
  async function drop(item) {
    const answer = await deleteReminder(token, item.id)
    return Boolean(answer?.calendar_event_left)
  }

  /** Move one reminder: the new one first, then delete the old one. True when the old event was left. */
  async function move(item, startsAt) {
    await save(startsAt, item, Boolean(item.calendar_added_at && connected))
    return drop(item)
  }

  /** Close the deadline notice before anything is moved, so the question is never asked twice. */
  async function answer() {
    setAnswered(true)
    if (onAcknowledge && (await onAcknowledge()) === false) {
      setAnswered(false)
      return false
    }
    return true
  }

  async function addNew(event) {
    event.preventDefault()
    const done = await run(async () => {
      const { inCalendar } = await save(new Date(when), null, Boolean(connected && toCalendar))
      return inCalendar ? 'calendar' : connected ? 'saved' : 'connect'
    })
    if (done) {
      setNotice(done)
      onChanged?.()
      onClose?.()
    }
  }

  async function moveAll() {
    const moves = items.map((item) => [item, new Date(new Date(item.starts_at).getTime() + shift)])
    if (!(await answer())) return
    let left = false
    await run(async () => {
      for (const [item, startsAt] of moves) left = (await move(item, startsAt)) || left
    })
    // Also after a failure: the list then shows which reminders moved, and nothing is moved twice.
    if (left) setNotice('left')
    onChanged?.()
  }

  async function moveChosen(event) {
    event.preventDefault()
    const item = choosing
    if (!(await answer())) return
    let saved = false
    const left = await run(async () => {
      await save(new Date(when), item, Boolean(item.calendar_added_at && connected))
      saved = true
      return drop(item)
    })
    if (left === undefined) {
      // The error is shown. Not saved (a time that has passed): the form stays to choose again. Saved, but the
      // old one was not deleted: the list shows both, and the form closes, so a second try adds no copy.
      if (saved) {
        setChoosing(null)
        onChanged?.()
      }
      return
    }
    setChoosing(null)
    if (left) setNotice('left')
    onChanged?.()
  }

  async function keep() {
    await answer()
  }

  async function remove(item) {
    const left = await run(() => drop(item))
    if (left === undefined) return
    if (left) setNotice('left')
    onChanged?.()
  }

  async function decide(deleteThem) {
    let left = false
    const done = await run(async () => {
      if (deleteThem) for (const item of items) left = (await drop(item)) || left
      return true
    })
    if (!done) return
    if (left) setNotice('left')
    if (deleteThem) onChanged?.()
    onDecided?.()
  }

  const format = (iso) => dateFormatter(WHEN).format(new Date(iso))
  const shiftText = shift ? describeShift(shift) : ''

  return (
    <div className="task-reminders">
      {items.length > 0 && (
        <ul className="task-reminder-list" aria-label={t('Reminders for this task')}>
          {items.map((item) => (
            <li key={item.id}>
              <Icon name="clock" />
              <span className="visually-hidden">{t('Reminder')}: </span>
              <time dateTime={item.starts_at}>{format(item.starts_at)}</time>
              {item.calendar_added_at && <span className="task-reminder-calendar"> · {t('In Google Calendar')}</span>}
              <button type="button" className="icon-button small danger" onClick={() => remove(item)} disabled={busy}
                title={t('Delete reminder')}>
                <Icon name="close" />
                <span className="visually-hidden">{t('Delete reminder')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {shift !== 0 && items.length > 0 && !answered && !choosing && (
        <div className="task-reminder-question" role="group" aria-label={t('The deadline moved')}>
          <p>
            {shift > 0
              ? t('The deadline moved {shift} later. Move the reminder too?', { shift: shiftText })
              : t('The deadline moved {shift} earlier. Move the reminder too?', { shift: shiftText })}
          </p>
          <div className="proposal-actions">
            <button type="button" onClick={moveAll} disabled={busy}>{t('Move it by {shift}', { shift: shiftText })}</button>
            <button type="button" className="link-button" disabled={busy} onClick={() => {
              setChoosing(items[0])
              setWhen(inputValue(new Date(new Date(items[0].starts_at).getTime() + shift)))
            }}>
              {t('Choose another time')}
            </button>
            <button type="button" className="link-button" onClick={keep} disabled={busy}>{t('Keep it')}</button>
          </div>
        </div>
      )}

      {choosing && (
        <form className="task-reminder-form" onSubmit={moveChosen}>
          <label htmlFor={`reminder-move-${task.moodle_id}`}>{t('New time for the reminder')}</label>
          <input id={`reminder-move-${task.moodle_id}`} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required disabled={busy} />
          <div className="proposal-actions">
            <button type="submit" disabled={busy}>{t('Save reminder')}</button>
            <button type="button" className="link-button" onClick={() => setChoosing(null)} disabled={busy}>{t('Cancel')}</button>
          </div>
        </form>
      )}

      {mode === 'new' && (
        <form className="task-reminder-form" onSubmit={addNew}>
          <label htmlFor={`reminder-${task.moodle_id}`}>{t('Remind me at')}</label>
          <input id={`reminder-${task.moodle_id}`} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required disabled={busy} />
          {connected && (
            <label className="task-reminder-check">
              <input type="checkbox" checked={toCalendar} onChange={(e) => setToCalendar(e.target.checked)} disabled={busy} />
              {t('Also add to Google Calendar')}
            </label>
          )}
          <div className="proposal-actions">
            <button type="submit" disabled={busy}>{busy ? t('Saving…') : t('Save reminder')}</button>
            <button type="button" className="link-button" onClick={onClose} disabled={busy}>{t('Cancel')}</button>
          </div>
        </form>
      )}

      {mode === 'done' && (
        <div className="task-reminder-question" role="group" aria-label={t('Cancel the reminder?')}>
          <p>{t('Well done! Cancel the reminder?')}</p>
          <div className="proposal-actions">
            <button type="button" onClick={() => decide(true)} disabled={busy}>{t('Cancel the reminder')}</button>
            <button type="button" className="link-button" onClick={() => decide(false)} disabled={busy}>{t('Keep it')}</button>
          </div>
        </div>
      )}

      {mode === 'trash' && (
        <div className="task-reminder-question" role="group" aria-label={t('Delete the reminder too?')}>
          <p>{t('This task has a reminder. Delete it too?')}</p>
          <div className="proposal-actions">
            <button type="button" onClick={() => decide(true)} disabled={busy}>{t('Delete it too')}</button>
            <button type="button" className="link-button" onClick={() => decide(false)} disabled={busy}>{t('Keep the reminder')}</button>
            <button type="button" className="link-button" onClick={onClose} disabled={busy}>{t('Cancel')}</button>
          </div>
        </div>
      )}

      {notice && (
        <p className="task-reminder-notice" role="status">
          {notice === 'calendar' && t('Added to Google Calendar. Make sure notifications are on in the Google Calendar app.')}
          {notice === 'saved' && t('Reminder saved.')}
          {notice === 'left' && (
            <>
              {t('The reminder is deleted, but its event is still in Google Calendar. Delete it there, or connect Google again.')}{' '}
              <Link to="/calendar?tab=google">{t('Connect Google Calendar')}</Link>
            </>
          )}
          {notice === 'connect' && (
            <>
              {t('Reminder saved.')} {t('To get a notification, connect a Google calendar.')}{' '}
              <Link to="/calendar?tab=google">{t('Connect Google Calendar')}</Link>
            </>
          )}
        </p>
      )}
      {error && <p className="proposal-error" role="alert">{error}</p>}
    </div>
  )
}
