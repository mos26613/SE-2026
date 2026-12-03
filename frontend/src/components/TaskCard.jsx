import { formatDeadline } from '../format'
import CountdownTimer from './CountdownTimer'
import { URGENCY, urgencyOf } from '../tasks/urgency'

/**
 * One task: title, course, deadline and status (task AB#109).
 * A live countdown shows the time left (US 4.2.3, AB#25).
 * Urgent and overdue tasks get a coloured badge and border (US 4.2.4, AB#26, see tasks/urgency.js).
 */
export default function TaskCard({ task, now }) {
  const done = task.status === 'done'
  const urgency = urgencyOf(task, now)
  const title = task.moodle_url ? (
    <a href={task.moodle_url} target="_blank" rel="noreferrer">{task.title}</a>
  ) : (
    task.title
  )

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
      {task.ai_summary && <p className="task-summary" dir="auto">{task.ai_summary}</p>}
    </article>
  )
}
