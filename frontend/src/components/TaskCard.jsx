import { useState } from 'react'
import { MAX_NOTES_CHARS } from '../api'
import { formatDeadline } from '../format'
import CalendarButton from './CalendarButton'
import CountdownTimer from './CountdownTimer'
import Icon from './Icon'
import { URGENCY, urgencyOf } from '../tasks/urgency'
import { deadlineOf } from '../tasks/sections'
import { containsMatch, highlight, snippet } from '../tasks/highlight'
import { displayCourseName } from '../tasks/courseName'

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
 */
export default function TaskCard({ task, now, onSave, highlight: query = '', calendar = null }) {
  const done = task.status === 'done'
  const urgency = urgencyOf(task, now)
  const deadline = deadlineOf(task)
  const deadlinePassed = Boolean(deadline) && deadline < (now ?? new Date())
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const titleText = highlight(task.title, query)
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
      setError(err?.message || 'Could not save. Please try again.')
      return false
    } finally {
      setSaving(false)
    }
  }

  function startEditing() {
    setDraft(task.notes ?? '')
    setError('')
    setEditing(true)
  }

  async function saveNotes(event) {
    event.preventDefault()
    if (await save({ notes: draft })) setEditing(false)
  }

  return (
    <article className={`task-card urgency-${urgency}${done ? ' done' : ''}`} aria-label={task.title}>
      {/* Bug AB#623: title, course, deadline, status and badge on top; the buttons in a footer at the
          bottom of the card, so cards side by side end the same way. */}
      <div className="task-main">
      <h3 className="task-title" dir="auto">{title}</h3>
      <p className="task-course" dir="auto">{task.course_name ? highlight(displayCourseName(task.course_name), query) : 'No course'}</p>
      <p className="task-deadline">
        <span className="visually-hidden">Deadline: </span>
        <time dateTime={task.due_date ?? undefined}>{formatDeadline(task.due_date)}</time>
        {!done && task.due_date && (
          <>
            {' · '}
            <CountdownTimer dueDate={task.due_date} />
          </>
        )}
      </p>
      <span className={`task-status ${done ? 'status-done' : 'status-open'}`}>{done ? 'Done' : 'Open'}</span>
      {urgency !== 'normal' && (
        <span className={`urgency-badge badge-${urgency}`}>
          {URGENCY[urgency].label}
        </span>
      )}
      </div>

      {task.deadline_change_pending && (
        <div className="deadline-notice" aria-label="Deadline changed">
          <p>
            <strong>The deadline changed on Moodle:</strong> from{' '}
            <time dateTime={task.previous_due_date ?? undefined}>{formatDeadline(task.previous_due_date)}</time> to{' '}
            <time dateTime={task.due_date ?? undefined}>{formatDeadline(task.due_date)}</time>. Check your notes.
          </p>
          {onSave && (
            <button type="button" onClick={() => save({ acknowledge_deadline_change: true })} disabled={saving}>
              Got it
            </button>
          )}
        </div>
      )}

      {task.is_modified && task.synced_at && (
        <p className="task-updated">
          Updated on Moodle <time dateTime={task.synced_at}>{formatDeadline(task.synced_at)}</time>
        </p>
      )}

      {task.ai_summary && <p className="task-summary" dir="auto">{highlight(task.ai_summary, query)}</p>}

      {descriptionMatch && (
        <p className="task-match" dir="auto">
          <span className="visually-hidden">Found in the description: </span>
          {highlight(descriptionMatch, query)}
        </p>
      )}

      {editing ? (
        <form className="task-notes-form" onSubmit={saveNotes}>
          <label htmlFor={`notes-${task.moodle_id}`}>My notes</label>
          <textarea
            id={`notes-${task.moodle_id}`}
            dir="auto"
            rows={3}
            maxLength={MAX_NOTES_CHARS}
            // The student pressed "Add a note" or "Edit notes" to type: put the cursor in the box,
            // after the saved text (Bug 606).
            autoFocus
            onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            disabled={saving}
          />
          <span className="notes-count">{draft.length}/{MAX_NOTES_CHARS}</span>
          <button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          <button type="button" className="link-button" onClick={() => { setEditing(false); setError('') }} disabled={saving}>
            Cancel
          </button>
        </form>
      ) : (
        <>
          {task.notes && (
            <div className="task-notes">
              <h4>My notes</h4>
              <p dir="auto">{task.notes}</p>
            </div>
          )}
        </>
      )}

      {error && <p className="status error task-save-error" role="alert">{error}</p>}

      {/* The card's buttons, at its bottom (Bug AB#623). A done task gets no "Add a note": a note
          that is already there can still be edited or deleted. */}
      <div className="task-footer">
        {onSave && !editing && task.notes && (
          <>
            <button type="button" className="link-button" onClick={startEditing}>Edit notes</button>
            <button type="button" className="link-button note-delete" onClick={() => save({ notes: '' })} disabled={saving}>
              Delete note
            </button>
          </>
        )}
        {onSave && !editing && !task.notes && !done && (
          <button type="button" className="link-button" onClick={startEditing}>Add a note</button>
        )}
        {onSave && !editing && (
          // Bug AB#597: the student marks the task done (it moves to "Done") or opens it again.
          <button
            type="button"
            className="link-button done-toggle"
            onClick={() => save({ status: done ? 'open' : 'done' })}
            disabled={saving}
          >
            {done ? 'Reopen' : 'Mark as done'}
          </button>
        )}
        {calendar?.connected && task.due_date && (calendar.addedAt || !deadlinePassed) && (
          <CalendarButton addedAt={calendar.addedAt} onAdd={calendar.onAdd} />
        )}
      </div>
    </article>
  )
}
