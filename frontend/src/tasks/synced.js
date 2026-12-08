// US 3.3.2 (AB#413): when the sync last saved Moodle's details. `synced_at` comes from the server
// for every task the sync wrote; the student's own changes (notes, done) never move it.

/** The latest `synced_at` of the tasks, as an ISO string, or null when none is known. */
export function lastSyncedAt(tasks) {
  let latest = null
  for (const task of tasks ?? []) {
    const time = task?.synced_at ? Date.parse(task.synced_at) : NaN
    if (!Number.isNaN(time) && (latest === null || time > latest.time)) latest = { time, iso: task.synced_at }
  }
  return latest?.iso ?? null
}
