/**
 * The last dashboard the student saw, kept for this browser tab (US 4.1.2, AB#20).
 *
 * Opening the dashboard again (coming back from the calendar, a reload) shows these tasks at once,
 * while the fresh list loads in the background. Kept in sessionStorage like the chat history: it ends
 * with the tab, it is removed on sign out, and it is used only for the same student (the user id in
 * the login token) and only while it is less than MAX_AGE_MS old.
 */
export const STORAGE_KEY = 'taskhub.dashboard'
export const MAX_AGE_MS = 12 * 60 * 60 * 1000

/** The student's user id (`sub`) from a Supabase access token, or '' when it is not a JWT. */
export function userFromToken(token) {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(payload)).sub ?? ''
  } catch {
    return ''
  }
}

/** { tasks, summary, lastSyncedAt, savedAt } for this student, or null when there is nothing usable. */
export function readDashboardCache(token, now = Date.now()) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY))
    if (!saved || !Array.isArray(saved.tasks) || typeof saved.savedAt !== 'number') return null
    if (saved.user !== userFromToken(token)) return null // another student signed in on this tab
    if (now - saved.savedAt > MAX_AGE_MS || saved.savedAt > now) return null
    return { tasks: saved.tasks, summary: saved.summary ?? null, lastSyncedAt: saved.lastSyncedAt ?? null, savedAt: saved.savedAt }
  } catch {
    return null // unreadable or blocked storage: just load from the server
  }
}

export function writeDashboardCache(token, { tasks, summary, lastSyncedAt = null, savedAt }) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ user: userFromToken(token), tasks, summary, lastSyncedAt, savedAt }))
  } catch {
    // Full or blocked storage: the dashboard works the same, only without the quick start.
  }
}

export function clearDashboardCache() {
  try {
    sessionStorage.removeItem(STORAGE_KEY)
  } catch {
    // nothing to clear
  }
}
