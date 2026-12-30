import { Suspense, lazy, useRef, useState } from 'react'
import { MAX_NOTES_CHARS } from '../api'
import { formatDeadline } from '../format'
import { CalendarError, CalendarStatus, useCalendarAdd } from './CalendarButton'
import CountdownTimer from './CountdownTimer'
import Icon from './Icon'
import MoreMenu from './MoreMenu'
import { URGENCY, urgencyOf } from '../tasks/urgency'
import { deadlineOf } from '../tasks/sections'
import { containsMatch, highlight, snippet } from '../tasks/highlight'
import { displayCourseName } from '../tasks/courseName'
import { useT } from '../i18n'

// Reminders set from the task (US 4.4.5): loaded only when a card has one, or the student sets one.
const TaskReminders = lazy(() => import('./TaskReminders'))

/**
 * One task: title, course, deadline and status (task AB#109). The title opens the task on Moodle,
 * in a new tab, with a small arrow icon that says so (Bug AB#618).
 * A live countdown shows the time left (US 4.2.3, AB#25).
 * Urgent and overdue tasks get a coloured badge and border (US 4.2.4, AB#26, see tasks/urgency.js).
 *
 * The student's own notes, and the "deadline changed" notice (US 3.3.3, AB#418). The title, the
 * description and the deadline always come from Moodle; the student writes only the notes. When
 * Moodle moves the deadline of a task with notes, the card says from when to when, until the
 * student presses "Got it". A task that changed on Moodle says when it was updated (US 3.3.2, AB#413).
 *
 * `onSave(changes)` saves { notes } or { acknowledge_deadline_change: true } and throws an error
 * with a message for the student when it fails. Without it the card is read-only.
 *
 * `highlight` (optional) is the search text (US 4.3.1, AB#27): the searched words are marked in the
 * title, the course and the summary. When they are only in the description, which the card does not
 * show otherwise, a short piece of it is shown with the words marked, so it is clear why the task
 * was found.
 *
 * `calendar` (optional, US 4.4.2, AB#449): { connected, addedAt, onAdd }. When Google is connected and
 * the task has a deadline, the card has an "Add to calendar" button (components/CalendarButton.jsx),
 * and an "In calendar" badge once `addedAt` is set. A deadline that has passed is not offered for adding,
 * as on the bulk export screen (Bug 604); a task already in the calendar keeps its badge and "Update".
 *
 * `reminders` (optional, US 4.4.5, AB#668): { items, token, onChanged }, the task's upcoming reminders.
 * The ⋯ menu has "Set a reminder"; a task with a reminder lists it, asks whether to cancel it when it is
 * finished and whether to delete it when it goes to the trash, and offers to move it when the deadline moves
 * (components/TaskReminders.jsx).
 */
export default function TaskCard({ task, now, onSave, highlight: query = '', calendar = null, drafts = null, reminders = null }) {
  const t = useT()
  const done = task.status === 'done'
  const urgency = urgencyOf(task, now)
  const deadline = deadlineOf(task)
  const deadlinePassed = Boolean(deadline) && deadline < (now ?? new Date())
  // The card is made again when a search starts or ends, or the task moves to another section. The page
  // keeps the note that is being typed in `drafts` (moodle_id -> text), so it is not lost (Bug AB#656).
  const [editing, setEditing] = useState(() => Boolean(drafts?.has(task.moodle_id)))
  const [draft, setDraftText] = useState(() => drafts?.get(task.moodle_id) ?? '')
  const pressedEdit = useRef(false) // only then does the cursor jump to the note, never out of the search box
  function setDraft(text) {
    setDraftText(text)
    drafts?.set(task.moodle_id, text)
  }
  function stopEditing() {
    drafts?.delete(task.moodle_id)
    setEditing(false)
  }
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // Google Calendar (US 4.4.2): offered for a task with a deadline that has not passed, or that is
  // already in the calendar (then "Update in calendar"). Not connected: the menu offers to connect.
  const canAddToCalendar = Boolean(calendar?.connected && task.due_date && (calendar.addedAt || !deadlinePassed))
  const calendarAdd = useCalendarAdd(calendar?.onAdd ?? (async () => {}))
  // US 4.4.5: 'new' (the form), 'done' or 'trash' (the question first). Once opened, the reminders part
  // stays on the card, so "Reminder saved" is still shown after the form closes.
  const [reminderMode, setReminderMode] = useState(null)
  const [reminderOpened, setReminderOpened] = useState(false)
  const reminderItems = reminders?.items ?? []
  function openReminder(mode) {
    setReminderOpened(true)
    setReminderMode(mode)
  }
  const finish = () => (reminderItems.length ? openReminder('done') : save({ status: 'done' }))
  const moveToTrash = () => (reminderItems.length ? openReminder('trash') : save({ status: 'dismissed' }))

  // The title reads in its own direction, and the arrow follows it in the page's direction (Bug AB#671).
  const titleText = <span dir="auto">{highlight(task.title, query)}</span>
  const title = task.moodle_url ? (
    <a href={task.moodle_url} target="_blank" rel="noreferrer">
      {titleText}
      <Icon name="external" className="title-external" />
    </a>
  ) : (
    titleText
  )
  const foundOnlyInDescription =
    query &&
    !containsMatch(task.title, query) &&
    !containsMatch(task.course_name, query) &&
    !containsMatch(task.ai_summary, query)
  const descriptionMatch = foundOnlyInDescription ? snippet(task.description, query) : null

  async function save(changes) {
    setSaving(true)
    setError('')
    try {
      await onSave(changes)
      return true
    } catch (err) {
      setError(err?.message || t('Could not save. Please try again.'))
      return false
    } finally {
      setSaving(false)
    }
  }

  function startEditing() {
    setDraft(task.notes ?? '')
    setError('')
    pressedEdit.current = true
    setEditing(true)
  }

  async function saveNotes(event) {
    event.preventDefault()
    if (await save({ notes: draft })) stopEditing()
  }

  return (
    <article className={`task-card urgency-${urgency}${done ? ' done' : ''}`} aria-label={task.title}>
      {/* Bug AB#623: title, course, deadline, status and badge on top; the buttons in a footer at the
          bottom of the card, so cards side by side end the same way. */}
      <div className="task-main">
      <h3 className="task-title">{title}</h3>
      <p className="task-course" dir="auto">{task.course_name ? highlight(displayCourseName(task.course_name), query) : t('No course')}</p>
      <p className="task-deadline">
        <span className="visually-hidden">{t('Deadline:')} </span>
        <time dateTime={task.due_date ?? undefined}>{formatDeadline(task.due_date)}</time>
        {!done && task.due_date && (
          <>
            {' · '}
            <CountdownTimer dueDate={task.due_date} />
          </>
        )}
      </p>
      <span className={`task-status ${done ? 'status-done' : 'status-open'}`}>
        {done ? t('Done') : t('Open')}
      </span>
      {urgency !== 'normal' && (
        <span className={`urgency-badge badge-${urgency}`}>
          {t(URGENCY[urgency].label)}
        </span>
      )}
      </div>

      {task.deadline_change_pending && (
        <div className="deadline-notice" aria-label={t('Deadline changed')}>
          <p>
            <strong>{t('The deadline changed on Moodle:')}</strong> {t('from')}{' '}
            <time dateTime={task.previous_due_date ?? undefined}>{formatDeadline(task.previous_due_date)}</time> {t('to')}{' '}
            <time dateTime={task.due_date ?? undefined}>{formatDeadline(task.due_date)}</time>.{task.notes ? ` ${t('Check your notes.')}` : ''}
          </p>
          {onSave && (
            <button type="button" onClick={() => save({ acknowledge_deadline_change: true })} disabled={saving}>
              {t('Got it')}
            </button>
          )}
        </div>
      )}

      {task.is_modified && task.synced_at && (
        <p className="task-updated">
          {t('Updated on Moodle')} <time dateTime={task.synced_at}>{formatDeadline(task.synced_at)}</time>
        </p>
      )}

      {task.ai_summary && <p className="task-summary" dir="auto">{highlight(task.ai_summary, query)}</p>}

      {descriptionMatch && (
        <p className="task-match" dir="auto">
          <span className="visually-hidden">{t('Found in the description:')} </span>
          {highlight(descriptionMatch, query)}
        </p>
      )}

      {editing ? (
        <form className="task-notes-form" onSubmit={saveNotes}>
          <label htmlFor={`notes-${task.moodle_id}`}>{t('My notes')}</label>
          <textarea
            id={`notes-${task.moodle_id}`}
            dir={draft ? 'auto' : undefined} // empty: the cursor starts on the page's side, right in Hebrew (Bug AB#626)
            rows={3}
            maxLength={MAX_NOTES_CHARS}
            // The student pressed "Add note" or "Edit notes" to type: put the cursor in the box,
            // after the saved text (Bug 606).
            autoFocus={pressedEdit.current}
            onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            disabled={saving}
          />
          <span className="notes-count">{draft.length}/{MAX_NOTES_CHARS}</span>
          <button type="submit" disabled={saving}>{saving ? t('Saving…') : t('Save')}</button>
          <button type="button" className="link-button" onClick={() => { stopEditing(); setError('') }} disabled={saving}>
            {t('Cancel')}
          </button>
        </form>
      ) : (
        <>
          {task.notes && (
            // The note's own pencil and trash, in its corner (Bug AB#631).
            <div className="task-notes">
              <div className="task-notes-head">
                <h4>{t('My notes')}</h4>
                {onSave && (
                  <span className="task-notes-actions">
                    <button type="button" className="icon-button small" title={t('Edit notes')} onClick={startEditing}>
                      <Icon name="note" />
                      <span className="visually-hidden">{t('Edit notes')}</span>
                    </button>
                    <button type="button" className="icon-button small danger" title={t('Delete note')} onClick={() => save({ notes: '' })} disabled={saving}>
                      <Icon name="trash" />
                      <span className="visually-hidden">{t('Delete note')}</span>
                    </button>
                  </span>
                )}
              </div>
              <p dir="auto">{task.notes}</p>
            </div>
          )}
        </>
      )}

      {reminders && onSave && (reminderOpened || reminderItems.length > 0) && (
        <Suspense fallback={null}>
          <TaskReminders
            task={task}
            mode={reminderMode}
            items={reminderItems}
            token={reminders.token}
            connected={calendar ? Boolean(calendar.connected) : null}
            onChanged={reminders.onChanged}
            onClose={() => setReminderMode(null)}
            onDecided={() => {
              const status = reminderMode === 'trash' ? 'dismissed' : 'done'
              setReminderMode(null)
              save({ status })
            }}
            // The student's answer about the reminder closes the deadline notice, also on a task with notes: the
            // notice stood right above the question ("Check your notes"), and keeping it would ask again (PR #179).
            onAcknowledge={() => save({ acknowledge_deadline_change: true })}
          />
        </Suspense>
      )}

      {error && <p className="status error task-save-error" role="alert">{error}</p>}

      {/* The card's buttons, at its bottom (Bug AB#623), with icons (Bug AB#631): a note and the calendar
          on the left; Finished / Not finished and the ⋯ menu (calendar, Move to trash) on the right.
          The title already opens Moodle, so the menu doesn't repeat it. "Add note", "Finished" and
          "Not finished" show a short word beside the icon (the icons alone were not clear enough).
          A done task gets no "Add note"; a note that is already there keeps its pencil and trash.
          Bug AB#597: the sync never changes the status, so a task stays done or in the trash (US 4.1.6). */}
      {onSave && !editing && (
        <div className="task-footer">
          <div className="task-footer-start">
            {!task.notes && !done && (
              <button type="button" className="labeled-button add-note" onClick={startEditing}>
                <Icon name="notePlus" />
                {t('Add note')}
              </button>
            )}
            {canAddToCalendar && <CalendarStatus addedAt={calendar.addedAt} busy={calendarAdd.busy} />}
          </div>
          <div className="task-footer-end">
            {done && (
              <button type="button" className="labeled-button" onClick={() => save({ status: 'open' })} disabled={saving}>
                <Icon name="undo" />
                {t('Not finished')}
              </button>
            )}
            {!done && (
              <>
                <button type="button" className="labeled-button done-toggle" onClick={finish} disabled={saving}>
                  <Icon name="checkCircle" />
                  {t('Finished')}
                </button>
                <MoreMenu
                  label={t('More actions')}
                  disabled={saving}
                  items={[
                    ...(canAddToCalendar
                      ? [{
                          key: 'calendar',
                          label: calendar.addedAt ? t('Update in calendar') : t('Add to calendar'),
                          icon: calendar.addedAt ? 'refresh' : 'calendarPlus',
                          onClick: calendarAdd.add,
                          disabled: calendarAdd.busy,
                        }]
                      : []),
                    ...(calendar && !calendar.connected && task.due_date && !deadlinePassed
                      ? [{ key: 'connect', label: t('Connect Google Calendar'), icon: 'calendarPlus', to: '/calendar?tab=google' }]
                      : []),
                    ...(reminders && !deadlinePassed
                      ? [{ key: 'reminder', label: t('Set a reminder'), icon: 'clock', onClick: () => openReminder('new') }]
                      : []),
                    { key: 'trash', label: t('Move to trash'), icon: 'trash', danger: true, onClick: moveToTrash },
                  ]}
                />
              </>
            )}
          </div>
        </div>
      )}
      {onSave && !editing && <CalendarError error={calendarAdd.error} reconnect={calendarAdd.reconnect} />}
      {!onSave && canAddToCalendar && calendar.addedAt && (
        <div className="task-footer">
          <CalendarStatus addedAt={calendar.addedAt} />
        </div>
      )}
    </article>
  )
}
