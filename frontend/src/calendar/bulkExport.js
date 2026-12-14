// Exporting many deadlines to Google Calendar (User Story 4.4.3, AB#454): what the screen
// (pages/BulkExportPage.jsx) does, without the screen.
import { deadlineOf } from '../tasks/sections'

export const WAIT_SECONDS = 10 // after a 429 that doesn't say how long to wait
const MAX_WAIT_SECONDS = 60
const MAX_WAITS = 5 // for one deadline; then it counts as failed

/** The deadlines that can be exported: still ahead, not done and relevant, the nearest first. */
export function upcomingTasks(tasks, now = new Date()) {
  return tasks
    .filter((t) => t.status !== 'done' && t.is_relevant !== false && deadlineOf(t) && deadlineOf(t) >= now)
    .sort((a, b) => deadlineOf(a) - deadlineOf(b))
}

/** Waits, or until `signal` says to stop. */
export function wait(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
  })
}

/**
 * Exports the tasks one after the other. Never two at once: the first export makes the app's calendar,
 * and two together could make two calendars.
 *
 *   exportOne(task)        resolves to { status: 'created' | 'updated' }, or throws an ApiError
 *   onResult(task, result) after each one: { status: 'created' | 'updated' } or { status: 'failed', message }
 *   onWaiting(seconds)     the server asked to slow down (429); 0 when going on
 *   signal                 stops it. The export being sent is finished and reported first
 *
 * Returns why it ended: 'finished', 'stopped', 'google' (connect Google again) or 'signed-out'.
 */
export async function runExport({ tasks, exportOne, onResult, onWaiting = () => {}, signal, waitFor = wait }) {
  for (const task of tasks) {
    for (let waits = 0; ; waits += 1) {
      if (signal.aborted) return 'stopped'
      try {
        const { status } = await exportOne(task)
        onResult(task, { status })
      } catch (err) {
        if (err.status === 401) return 'signed-out'
        if (err.status === 429 && waits < MAX_WAITS) {
          const seconds = Math.min(err.retryAfter || WAIT_SECONDS, MAX_WAIT_SECONDS)
          onWaiting(seconds)
          await waitFor(seconds * 1000, signal)
          onWaiting(0)
          continue
        }
        onResult(task, { status: 'failed', message: err.message })
        if (err.status === 409) return 'google' // the others would all fail the same way
      }
      break
    }
  }
  return 'finished'
}

/**
 * The summary: every chosen task is in exactly one of created, updated, failed and left (not tried).
 * `results` is { [moodle_id]: what onResult gave }.
 */
export function summarize(tasks, results) {
  const summary = { created: [], updated: [], failed: [], left: [] }
  for (const task of tasks) summary[results[task.moodle_id]?.status ?? 'left'].push(task)
  return summary
}
