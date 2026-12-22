// US 3.3.2 (AB#413): when the sync last saved Moodle's details. `synced_at` comes from the server
// for every task the sync wrote; the student's own changes (notes, done) never move it.

/**
 * When the student last synced, as an ISO string, or null when it is not known. `syncTime` is the
 * server's time of the last sync, which also moves when nothing changed on Moodle (Bug AB#637). The tasks'
 * own `synced_at` still counts, for syncs from before that time was saved.
 */
export function lastSyncedAt(tasks, syncTime = null) {
  let latest = null
  for (const task of [...(tasks ?? []), { synced_at: syncTime }]) {
    const time = task?.synced_at ? Date.parse(task.synced_at) : NaN
    if (!Number.isNaN(time) && (latest === null || time > latest.time)) latest = { time, iso: task.synced_at }
  }
  return latest?.iso ?? null
}
