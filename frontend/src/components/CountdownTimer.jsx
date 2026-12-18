import { formatTimeLeft, tickFor, timeLeft, useNow } from '../tasks/countdown'
import { useT } from '../i18n'

/**
 * Reusable live countdown to a deadline (US 4.2.3, AB#25): "2d 5h left", "45m 09s left",
 * "Overdue by 1h 3m". Renders nothing for a task without a deadline.
 * All timers share one clock (see tasks/countdown.js).
 */
export default function CountdownTimer({ dueDate }) {
  const t = useT()
  const initial = timeLeft(dueDate)
  const now = useNow(tickFor(initial) ?? undefined)
  const left = timeLeft(dueDate, now)
  if (!left) return null
  return (
    <span className={`countdown${left.overdue ? ' countdown-overdue' : ''}`} aria-label={t('Time left: {time}', { time: formatTimeLeft(left) })}>
      {formatTimeLeft(left)}
    </span>
  )
}
