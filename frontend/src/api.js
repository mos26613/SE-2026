import { API_URL } from './config'

export class ApiError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** GET /api/tasks: the student's relevant tasks from all courses, soonest deadline first. */
export async function fetchTasks(accessToken) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not load your tasks. Please try again.')
  return response.json()
}

/** PATCH /api/tasks/{moodle_id}: save local student edits (US 3.3.3). */
export async function updateTask(accessToken, moodleId, patch) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/${encodeURIComponent(moodleId)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not update the task. Please try again.')
  return response.json()
}

/** POST /api/tasks/{moodle_id}/resolve-conflict: keep local edits or use Moodle values (US 3.3.3). */
export async function resolveTaskConflict(accessToken, moodleId, resolution) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/${encodeURIComponent(moodleId)}/resolve-conflict`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolution }),
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not resolve the conflict. Please try again.')
  return response.json()
}

/**
 * GET /api/tasks/summary: how many open tasks are overdue, due within 24 hours, due within 7 days
 * ({ overdue, due_today, due_this_week, as_of }). Counted by the backend from the same tasks as the list.
 */
export async function fetchSummary(accessToken) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/summary`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not load the summary. Please try again.')
  return response.json()
}

/**
 * POST /api/chat: ask the study assistant (US 5.3.1, AB#43). `messages` is the recent conversation,
 * [{ role: 'user' | 'assistant', content }], the student's question last. Returns the reply text.
 */
export async function sendChat(accessToken, messages) {
  let response
  try {
    response = await fetch(`${API_URL}/api/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages }),
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) {
    // 503 carries a message written for the student ("not available right now", "try again").
    let detail = ''
    if (response.status === 503) {
      try {
        detail = (await response.json()).detail
      } catch {
        // no JSON body
      }
    }
    throw new ApiError(response.status, typeof detail === 'string' && detail ? detail : 'The assistant could not answer. Please try again.')
  }
  const body = await response.json()
  return body.reply
}

/**
 * POST /api/appeals/analyze (US 5.4.1, AB#47): possible grounds for an appeal. Call it only after
 * the student reviewed and confirmed exactly this text; `appeal` holds the already-redacted
 * fields. Returns the analysis text.
 */
export async function analyzeAppeal(accessToken, appeal) {
  let response
  try {
    response = await fetch(`${API_URL}/api/appeals/analyze`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...appeal, confirmed: true }),
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) {
    let detail = ''
    if (response.status === 503) {
      try {
        detail = (await response.json()).detail
      } catch {
        // no JSON body
      }
    }
    throw new ApiError(response.status, typeof detail === 'string' && detail ? detail : 'The analysis could not be done. Please try again.')
  }
  return (await response.json()).analysis
}

/** Reads the `detail` of an error answer when it is a plain message written for the student. */
async function errorDetail(response, fallback) {
  try {
    const { detail } = await response.json()
    if (typeof detail === 'string' && detail) return detail
  } catch {
    // no JSON body
  }
  return fallback
}

/**
 * POST /api/auth/reset-password-request (US 1.1.3, AB#189): email a password reset link.
 * The answer is the same for registered and unknown emails. Returns the message to show.
 */
export async function requestPasswordReset(email) {
  let response
  try {
    response = await fetch(`${API_URL}/api/auth/reset-password-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 429) throw new ApiError(429, await errorDetail(response, 'Too many attempts. Please wait a minute and try again.'))
  if (response.status === 422) throw new ApiError(422, 'Please enter a valid email address.')
  if (!response.ok) throw new ApiError(response.status, 'Could not send the email. Please try again.')
  return (await response.json()).message
}

/**
 * POST /api/auth/reset-password-confirm: set the new password with the token from the email link.
 * The server also signs every other device out. Returns { message, signedOutEverywhere }: when the
 * password was changed but the other devices could not be signed out, signedOutEverywhere is false.
 */
export async function confirmPasswordReset(accessToken, password) {
  let response
  try {
    response = await fetch(`${API_URL}/api/auth/reset-password-confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: accessToken, password }),
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 422) throw new ApiError(422, PASSWORD_RULES)
  if (response.status === 400) throw new ApiError(400, await errorDetail(response, 'This reset link is invalid or has expired. Please request a new one.'))
  if (!response.ok) throw new ApiError(response.status, 'Could not change the password. Please try again.')
  const body = await response.json()
  return { message: body.message, signedOutEverywhere: body.signed_out_everywhere !== false }
}

export const PASSWORD_RULES = 'Password must be at least 8 characters and contain at least one uppercase letter and one digit'
