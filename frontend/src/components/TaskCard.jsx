import { useState } from 'react'
import { formatDeadline } from '../format'

/** One task: title, course, deadline, status, inline edit, and conflict resolution (US 3.3.3). */
export default function TaskCard({ task, onUpdateTask, onResolveConflict }) {
  const [editing, setEditing] = useState(false)
  const [draftTitle, setDraftTitle] = useState(task.title)
  const [busy, setBusy] = useState(false)

  const done = task.status === 'done'
  const title = task.moodle_url ? (
    <a href={task.moodle_url} target="_blank" rel="noreferrer">{task.title}</a>
  ) : (
    task.title
  )

  async function saveEdit(e) {
    e.preventDefault()
    const trimmed = draftTitle.trim()
    if (!trimmed || !onUpdateTask) return
    setBusy(true)
    try {
      await onUpdateTask(task.moodle_id, { title: trimmed })
      setEditing(false)
    } finally {
      setBusy(false)
    }
  }

  async function resolve(resolution) {
    if (!onResolveConflict) return
    setBusy(true)
    try {
      await onResolveConflict(task.moodle_id, resolution)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className={`task-card${done ? ' done' : ''}`} aria-label={task.title}>
      {editing ? (
        <form className="task-edit-form" onSubmit={saveEdit}>
          <input
            aria-label="Edit task title"
            value={draftTitle}
            onChange={(e) => setDraftTitle(e.target.value)}
            disabled={busy}
          />
          <button type="submit" disabled={busy || !draftTitle.trim()}>Save</button>
          <button type="button" onClick={() => { setEditing(false); setDraftTitle(task.title) }} disabled={busy}>
            Cancel
          </button>
        </form>
      ) : (
        <h3 className="task-title" dir="auto">{title}</h3>
      )}

      <p className="task-course" dir="auto">{task.course_name || 'No course'}</p>
      <p className="task-deadline">
        <span className="visually-hidden">Deadline: </span>
        <time dateTime={task.due_date ?? undefined}>{formatDeadline(task.due_date)}</time>
      </p>
      <span className={`task-status ${done ? 'status-done' : 'status-open'}`}>{done ? 'Done' : 'Open'}</span>
      {onUpdateTask && !editing && (
        <button type="button" className="task-edit-btn" onClick={() => { setDraftTitle(task.title); setEditing(true) }}>
          Edit
        </button>
      )}
      {task.ai_summary && <p className="task-summary" dir="auto">{task.ai_summary}</p>}

      {task.has_conflict && (
        <div className="task-conflict" role="alert">
          <p>
            Sync conflict: Moodle updated{' '}
            {Object.keys(task.conflict_data || {}).join(', ') || 'this task'}.
          </p>
          <div className="task-conflict-actions">
            <button type="button" onClick={() => resolve('keep_local')} disabled={busy}>
              Keep mine
            </button>
            <button type="button" onClick={() => resolve('use_moodle')} disabled={busy}>
              Use Moodle's
            </button>
          </div>
        </div>
      )}
    </article>
  )
}
