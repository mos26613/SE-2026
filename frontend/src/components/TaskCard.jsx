import { useState } from 'react'
import { MAX_NOTES_CHARS } from '../api'
import { formatDeadline } from '../format'
import CountdownTimer from './CountdownTimer'
import { URGENCY, urgencyOf } from '../tasks/urgency'

/**
 * One task: title, course, deadline and status (task AB#109).
 * A live countdown shows the time left (US 4.2.3, AB#25).
 * Urgent and overdue tasks get a coloured badge and border (US 4.2.4, AB#26, see tasks/urgency.js).
 *
 * The student's own notes, and the "deadline changed" notice (US 3.3.3, AB#418). The title, the
 * description and the deadline always come from Moodle; the student writes only the notes. When
 * Moodle moves the deadline of a task with notes, the card says from when to when, until the
 * student presses "Got it".
 *
 * `onSave(changes)` saves { notes } or { acknowledge_deadline_change: true } and throws an error
 * with a message for the student when it fails. Without it the card is read-only.
 */
export default function TaskCard({ task, now, onSave }) {
  const done = task.status === 'done'
  const urgency = urgencyOf(task, now)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const title = task.moodle_url ? (
    <a href={task.moodle_url} target="_blank" rel="noreferrer">{task.title}</a>
  ) : (
    task.title
  )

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
      <h3 className="task-title" dir="auto">{title}</h3>
      <p className="task-course" dir="auto">{task.course_name || 'No course'}</p>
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

      {task.ai_summary && <p className="task-summary" dir="auto">{task.ai_summary}</p>}

      {editing ? (
        <form className="task-notes-form" onSubmit={saveNotes}>
          <label htmlFor={`notes-${task.moodle_id}`}>My notes</label>
          <textarea
            id={`notes-${task.moodle_id}`}
            dir="auto"
            rows={3}
            maxLength={MAX_NOTES_CHARS}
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
          {onSave && (
            <button type="button" className="link-button" onClick={startEditing}>
              {task.notes ? 'Edit notes' : 'Add a note'}
            </button>
          )}
        </>
      )}

      {error && <p className="status error task-save-error" role="alert">{error}</p>}
    </article>
  )
}
