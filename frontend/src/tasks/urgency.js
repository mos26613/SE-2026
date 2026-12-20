// How urgent a task is, for the colours and badges on the dashboard (User Story 4.2.4, AB#26).
//
// Thresholds (task AB#71), measured from now to the deadline:
//   overdue   the deadline has passed            red badge "Overdue", card marked red
//   critical  less than 24 hours left            red badge "Due in under 24h"
//   soon      less than 3 days (72 hours) left   amber badge "Due in under 3 days"
//   normal    3 days or more, or no deadline     no badge
// A task already marked done is never highlighted.
import { deadlineOf } from './sections'

const HOUR_MS = 60 * 60 * 1000
export const CRITICAL_HOURS = 24
export const SOON_HOURS = 72

export const URGENCY = {
  overdue: { label: 'Overdue' },
  critical: { label: 'Due in under 24h' },
  soon: { label: 'Due in under 3 days' },
  normal: { label: '' },
}

/** 'overdue' | 'critical' | 'soon' | 'normal' at the moment `now`. */
export function urgencyOf(task, now = new Date()) {
  if (task?.status === 'done' || task?.status === 'dismissed') return 'normal' // done or removed (Bug AB#597): never urgent
  const deadline = deadlineOf(task)
  if (!deadline) return 'normal'
  const hoursLeft = (deadline - now) / HOUR_MS
  if (hoursLeft < 0) return 'overdue'
  if (hoursLeft < CRITICAL_HOURS) return 'critical'
  if (hoursLeft < SOON_HOURS) return 'soon'
  return 'normal'
}
