import { API_URL } from './config'
import { t } from './i18n'

// The letter stream's error code when no argument was found: no letter is offered (Bug AB#640).
export const NO_ARGUMENTS_CODE = 'no_arguments'

export class ApiError extends Error {
  constructor(status, message, { retryable = false, retryAfter = 0, code = '' } = {}) {
    // The app's own messages are shown in the app's language (Bug AB#626); a message from the
    // server that the app does not know is shown as the server wrote it.
    super(t(message))
    this.status = status
    // true when the same request may well work if the student tries again (US 5.1.3): no
    // connection, a timeout, or the assistant was busy or slow (503).
    this.retryable = retryable
    // Seconds to wait before trying again, when the server said so (429); 0 when it didn't.
    this.retryAfter = retryAfter
    // What happened, when the server named it (for example NO_ARGUMENTS_CODE); '' when it didn't.
    this.code = code
  }
}

/**
 * How long the dashboard waits for an AI answer (US 5.1.3, AB#37). The server gives up on Gemini
 * after GEMINI_TOTAL_SECONDS (45 s by default) and answers 503; this is a little longer, for a slow
 * network, so the student never waits on a spinner forever.
 */
export const AI_TIMEOUT_MS = 60_000
export const AI_TIMEOUT_MESSAGE = 'The assistant is taking too long to answer. Please try again.'
const NO_CONNECTION_MESSAGE = 'Could not reach the server. Check your connection and try again.'

/** fetch() for the AI endpoints: gives up after AI_TIMEOUT_MS with a clear, retryable error. */
async function fetchAi(url, init, timeoutMs = AI_TIMEOUT_MS) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...init, signal: controller.signal })
  } catch {
    const timedOut = controller.signal.aborted
    throw new ApiError(0, timedOut ? AI_TIMEOUT_MESSAGE : NO_CONNECTION_MESSAGE, { retryable: true })
  } finally {
    clearTimeout(timer)
  }
}

/**
 * GET /api/tasks: the student's relevant tasks from all courses, soonest deadline first.
 * `includeFiltered` adds the tasks the AI marked as not relevant (is_relevant: false), for the Trash page.
 */
export async function fetchTasks(accessToken, { includeFiltered = false } = {}) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks${includeFiltered ? '?include_filtered=true' : ''}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not load your tasks. Please try again.')
  return response.json()
}

/**
 * GET /api/tasks/search?q=...: the student's tasks that contain every word of `query`, also inside
 * a word, best match first, at most 50 (US 4.3.1, AB#27). `signal` cancels the request when the
 * student keeps typing; a cancelled request rejects with an AbortError, which callers ignore.
 */
export async function searchTasks(accessToken, query, { signal } = {}) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/search?q=${encodeURIComponent(query)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal,
    })
  } catch (err) {
    if (err?.name === 'AbortError') throw err
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (response.status === 422) throw new ApiError(422, 'The search text is too long. Use up to 100 characters.')
  if (!response.ok) throw new ApiError(response.status, 'Could not search your tasks. Please try again.')
  return response.json()
}

/** The longest note the server accepts (backend MAX_NOTES_CHARS). */
export const MAX_NOTES_CHARS = 2000

/**
 * PATCH /api/tasks/{moodle_id} (US 3.3.3, AB#418): save the student's notes, or hide the
 * "deadline changed" notice, change the status, or delete the task from the trash (US 4.1.6). `changes` is
 * { notes }, { acknowledge_deadline_change: true }, { status }, { hidden: true }
 * or { is_relevant: true } (bring back a task the AI hid).
 * Returns the task as saved.
 */
export async function updateTask(accessToken, moodleId, changes) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/${encodeURIComponent(moodleId)}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(changes),
    })
  } catch {
    throw new ApiError(0, 'notes' in changes ? 'Could not reach the server. Your note was not saved.' : NO_CONNECTION_MESSAGE)
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (response.status === 404) throw new ApiError(404, 'This task no longer exists. Reload the page.')
  if (response.status === 422) throw new ApiError(422, t('A note can be up to {n} characters.', { n: MAX_NOTES_CHARS }))
  if (!response.ok) throw new ApiError(response.status, 'Could not save. Please try again.')
  return response.json()
}

/**
 * GET /api/dashboard: the task list and the widget counts in one request ({ tasks, summary }), read
 * from one database query (US 4.1.2, AB#20). The dashboard uses this; the calendar and the appeal
 * page still use GET /api/tasks.
 */
export async function fetchDashboard(accessToken) {
  let response
  try {
    response = await fetch(`${API_URL}/api/dashboard`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not load your tasks. Please try again.')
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
 * GET /api/tasks/export: all upcoming deadlines as one file (US 3.4.2, AB#434).
 * `format` is 'ics' (calendar apps) or 'csv' (spreadsheets). Returns { blob, filename }.
 */
export async function downloadExport(accessToken, format) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/export?format=${encodeURIComponent(format)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not export your deadlines. Please try again.')
  const match = /filename="([^"]+)"/.exec(response.headers?.get?.('Content-Disposition') || '')
  return { blob: await response.blob(), filename: match ? match[1] : `deadlines.${format}` }
}

/**
 * POST /api/tasks/calendar (US 3.4.1, AB#429): add one deadline to the student's Google Calendar, in
 * the app's own "Moodle deadlines" calendar, or update it if it is already there.
 * Returns { moodle_id, status: 'created' | 'updated' }. A 409 means no Google account is connected or
 * its access expired (the message says to connect again); the card can offer downloadTaskIcs() instead.
 */
export async function exportTaskToGoogle(accessToken, moodleId) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/calendar`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ moodle_id: moodleId }),
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (response.status === 429) {
    const retryAfter = Number(response.headers?.get?.('Retry-After')) || 0
    throw new ApiError(429, 'Too many at once. Please wait a moment and try again.', { retryAfter })
  }
  if (!response.ok) {
    // 409, 422, 502 and 503 carry a message for the student (google_calendar.py).
    let detail = ''
    try {
      detail = (await response.json()).detail
    } catch {
      // no JSON body
    }
    throw new ApiError(
      response.status,
      typeof detail === 'string' && detail ? detail : 'Could not add the deadline to Google Calendar. Please try again.',
    )
  }
  return response.json()
}

/**
 * GET /api/tasks/calendar (US 3.4.1): the tasks already added to Google Calendar, as
 * [{ moodle_id, exported_at }], for the "In calendar" badge (US 4.4.2).
 */
export async function fetchTasksInCalendar(accessToken) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/calendar`, { headers: { Authorization: `Bearer ${accessToken}` } })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not check which deadlines are in your calendar.')
  return response.json()
}

/**
 * GET /api/tasks/calendar/updates (US 4.4.4, AB#459): the events the sync updated because Moodle
 * changed, since the student last pressed "Got it". [{ moodle_id, title, course_name, due_date, updated_at }],
 * newest first; [] when Google is not connected.
 */
export async function fetchCalendarUpdates(accessToken) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/calendar/updates`, { headers: { Authorization: `Bearer ${accessToken}` } })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not check which events were updated.')
  return response.json()
}

// The server takes up to 1000 ids in one request (backend/app/models.py, SeenTasks).
const SEEN_IDS_PER_REQUEST = 1000

/**
 * POST /api/tasks/seen (AB#661): the student looked at these new and changed tasks ("Show all" or × on
 * the "New from Moodle" notice), so it does not show them again. More than 1000 go in several requests.
 */
export async function markTasksSeen(accessToken, moodleIds) {
  for (let start = 0; start < moodleIds.length; start += SEEN_IDS_PER_REQUEST) {
    let response
    try {
      response = await fetch(`${API_URL}/api/tasks/seen`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ moodle_ids: moodleIds.slice(start, start + SEEN_IDS_PER_REQUEST) }),
      })
    } catch {
      throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
    }
    if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
    if (!response.ok) throw new ApiError(response.status, 'Could not save that. Please try again.')
  }
}

/** POST /api/tasks/calendar/updates/seen (US 4.4.4): the student dismissed the notice. */
export async function markCalendarUpdatesSeen(accessToken) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/calendar/updates/seen`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not save that. Please try again.')
}

/**
 * GET /api/tasks/export?format=ics&moodle_id=... (US 3.4.1): one deadline as a calendar file, for a
 * student without Google connected. Returns { blob, filename } like downloadExport().
 */
export async function downloadTaskIcs(accessToken, moodleId) {
  let response
  try {
    response = await fetch(`${API_URL}/api/tasks/export?format=ics&moodle_id=${encodeURIComponent(moodleId)}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (response.status === 404) throw new ApiError(404, 'This task has no deadline to add to a calendar.')
  if (!response.ok) throw new ApiError(response.status, 'Could not download the deadline. Please try again.')
  const match = /filename="([^"]+)"/.exec(response.headers?.get?.('Content-Disposition') || '')
  return { blob: await response.blob(), filename: match ? match[1] : 'deadline.ics' }
}

/**
 * GET /api/chat/quick?q=next|week|month|overdue: a quick-question button (US 5.3.5, AB#572).
 * Answered by the backend from the student's own tasks, without AI and without using the AI quota.
 * Returns { question, reply, count }.
 */
export async function askQuickQuestion(accessToken, question, lang = 'en') {
  let response
  try {
    // Bug AB#626: the question and the answer in Hebrew too, when the app is in Hebrew.
    const language = lang === 'he' ? '&lang=he' : ''
    response = await fetch(`${API_URL}/api/chat/quick?q=${encodeURIComponent(question)}${language}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (response.status === 429) throw new ApiError(429, 'Too many questions at once. Please wait a moment and try again.')
  if (!response.ok) throw new ApiError(response.status, 'Could not load your tasks. Please try again.')
  return response.json()
}

/**
 * The daily AI quota (US 5.1.2, AB#36): how many AI requests the student has left today, from the
 * X-AI-Requests-Remaining header of an AI answer. null when the server did not say.
 */
export function aiRequestsLeft(response) {
  const value = response.headers?.get?.('X-AI-Requests-Remaining')
  if (value === null || value === undefined || value === '') return null
  const left = Number(value)
  return Number.isFinite(left) ? left : null
}

// Server messages with a number in them (backend/app/ai_quota.py, rate_limit.py). ApiError translates
// a message by its exact text, so these are matched here and translated with the number (Bug AB#632).
const MESSAGES_WITH_A_NUMBER = [
  [
    /^You've used your (\d+) AI requests for today\. They reset at midnight\. The quick questions in (?:the|a new) chat still work\.$/,
    "You've used your {n} AI requests for today. They reset at midnight. The quick questions in a new chat still work.",
  ],
  [/^Too many requests\. Please wait (\d+) seconds and try again\.$/, 'Too many requests. Please wait {n} seconds and try again.'],
]

/** A message from the server in the app's language: the ones with a number here, the rest in ApiError. */
export function studentMessage(detail) {
  for (const [pattern, text] of MESSAGES_WITH_A_NUMBER) {
    const match = detail.match(pattern)
    if (match) return t(text, { n: match[1] })
  }
  return detail
}

/**
 * POST /api/chat: ask the study assistant (US 5.3.1, AB#43). `messages` is the recent conversation,
 * [{ role: 'user' | 'assistant', content }], the student's question last. Returns the reply text.
 * `onRequestsLeft` (optional) gets the AI requests left today (US 5.1.2), or null when unknown.
 */
export async function sendChat(accessToken, messages, { onRequestsLeft, onProposals } = {}) {
  const response = await fetchAi(`${API_URL}/api/chat`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
  })
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  // Over the daily quota the 429 says 0 requests left; the per-minute 429 doesn't say.
  if (response.status === 429 && aiRequestsLeft(response) === 0) onRequestsLeft?.(0)
  if (!response.ok) {
    // 503 and 429 carry a message written for the student ("not available right now", "you've used
    // your AI requests for today", "wait a few seconds").
    let detail = ''
    if (response.status === 503 || response.status === 429) {
      try {
        detail = (await response.json()).detail
      } catch {
        // no JSON body
      }
    }
    throw new ApiError(response.status, typeof detail === 'string' && detail ? studentMessage(detail) : 'The assistant could not answer. Please try again.', {
      retryable: response.status === 503,
    })
  }
  const body = await response.json()
  onRequestsLeft?.(aiRequestsLeft(response))
  // US 5.3.3: reminders and events the assistant prepared, waiting for the student to confirm.
  onProposals?.(Array.isArray(body.proposals) ? body.proposals : [])
  return body.reply
}

/** What the student must do before their own content can be sent (US 5.2.3, AB#562). */
export const NOT_CONFIRMED_MESSAGE = 'Review exactly what will be sent and confirm it first.'

/** Shared by the appeal calls: refuses without confirmed: true and turns errors into messages for the student. */
async function postAppeal(path, accessToken, appeal, fallback) {
  // The confirmation flag comes from the confirm screen (components/ConfirmSend.jsx). Without it
  // nothing leaves the browser; the backend refuses such a request too (422).
  if (appeal?.confirmed !== true) throw new ApiError(0, NOT_CONFIRMED_MESSAGE)
  const response = await fetchAi(`${API_URL}/api/appeals/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(appeal),
  })
  if (!response.ok) throw await appealError(response, fallback)
  return response.json()
}

/** The ApiError for a failed answer of an appeal endpoint. */
async function appealError(response, fallback) {
  if (response.status === 401) return new ApiError(401, 'Your session has expired. Please sign in again.')
  // 503 and 429 (the daily AI quota or the per-minute limit, US 5.1.2) carry a message for the student,
  // and so does a 422 for refused pages (content_guard, US 5.4.5). A 422 from field validation has
  // a list as its detail, so the fallback is shown instead.
  let detail = ''
  if (response.status === 503 || response.status === 429 || response.status === 422) {
    try {
      detail = (await response.json()).detail
    } catch {
      // no JSON body
    }
  }
  return new ApiError(response.status, typeof detail === 'string' && detail ? studentMessage(detail) : fallback, {
    retryable: response.status === 503,
  })
}

/** The analysis and whether it found anything worth arguing (Bug AB#640: no letter without grounds). */
function analysisResult(body) {
  return { analysis: body.analysis, hasGrounds: body.has_grounds !== false }
}

/**
 * POST /api/appeals/analyze (US 5.4.1, AB#47): possible grounds for an appeal. `appeal` holds the
 * already-redacted fields and `confirmed: true` from the confirm screen (US 5.2.3); without it
 * nothing is sent. Returns { analysis, hasGrounds }.
 */
export async function analyzeAppeal(accessToken, appeal) {
  return analysisResult(await postAppeal('analyze', accessToken, appeal, 'The analysis could not be done. Please try again.'))
}

/** All the attached exam pages together (US 5.4.5); keep in step with backend/app/appeal.py. */
export const MAX_TOTAL_PAGE_BYTES = 40 * 1024 * 1024
export const TOO_MANY_PAGE_BYTES_MESSAGE = 'All the pages together may be up to 40 MB. Attach fewer pages.'

/**
 * POST /api/appeals/analyze-with-pages (US 5.4.5, AB#585): the analysis with the exam pages
 * attached. `pages` are the flattened PNG blobs the student confirmed on the marking screen
 * (Feature 5.2); they are sent as base64, in order. Returns { analysis, hasGrounds }.
 */
export async function analyzeAppealWithPages(accessToken, appeal, pages) {
  if (appeal?.confirmed !== true) throw new ApiError(0, NOT_CONFIRMED_MESSAGE)
  // The server's limit for all pages together (MAX_TOTAL_PAGE_BYTES in backend/app/appeal.py): say so
  // before uploading them all.
  if (pages.reduce((total, page) => total + (page.blob?.size ?? 0), 0) > MAX_TOTAL_PAGE_BYTES) {
    throw new ApiError(0, TOO_MANY_PAGE_BYTES_MESSAGE)
  }
  const encoded = await Promise.all(pages.map((page) => blobToBase64(page.blob)))
  return analysisResult(
    await postAppeal('analyze-with-pages', accessToken, { ...appeal, pages: encoded }, 'The analysis could not be done. Please try again.'),
  )
}

/** A Blob as plain base64 (no data: prefix). Built in slices, so a large page doesn't overflow the call stack. */
export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

/**
 * POST /api/appeals/letter (US 5.4.2, AB#48): a formal appeal letter from the same confirmed texts,
 * plus the analysis. Returns { letter, blanks }: the letter has fixed blanks for the student's name,
 * ID, the lecturer's name and the date, which are filled in the browser and never sent.
 */
const LETTER_FAILED_MESSAGE = 'The letter could not be written. Please try again.'

/**
 * POST /api/appeals/letter/stream (US 5.4.3, AB#49): the same letter, shown while it is written.
 * `onPartial(text)` gets the letter so far (in its final frame) every time more arrives; the promise
 * resolves with the finished { letter, blanks }, checked by the server exactly like POST /letter.
 * The whole request, reading included, gives up after `timeoutMs`.
 */
export async function writeAppealLetter(accessToken, appeal, { onPartial = () => {}, timeoutMs = AI_TIMEOUT_MS } = {}) {
  if (appeal?.confirmed !== true) throw new ApiError(0, NOT_CONFIRMED_MESSAGE)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const lost = () =>
    new ApiError(0, controller.signal.aborted ? AI_TIMEOUT_MESSAGE : NO_CONNECTION_MESSAGE, { retryable: true })
  try {
    let response
    try {
      response = await fetch(`${API_URL}/api/appeals/letter/stream`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(appeal),
        signal: controller.signal,
      })
    } catch {
      throw lost()
    }
    if (!response.ok) throw await appealError(response, LETTER_FAILED_MESSAGE)
    if (!response.body?.getReader) return await response.json() // no streaming here: the whole answer at once

    const reader = response.body.getReader()
    controller.signal.addEventListener('abort', () => reader.cancel().catch(() => {}))
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      let chunk
      try {
        chunk = await reader.read()
      } catch {
        throw lost()
      }
      if (controller.signal.aborted) throw lost()
      buffer += decoder.decode(chunk.value ?? new Uint8Array(), { stream: !chunk.done })
      let end
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const event = parseServerEvent(buffer.slice(0, end))
        buffer = buffer.slice(end + 2)
        if (event?.name === 'partial') onPartial(event.data.letter)
        else if (event?.name === 'done') return { letter: event.data.letter, blanks: event.data.blanks }
        else if (event?.name === 'error') {
          throw new ApiError(503, event.data.detail || LETTER_FAILED_MESSAGE, {
            retryable: event.data.retryable !== false,
            code: event.data.code || '',
          })
        }
      }
      if (chunk.done) throw new ApiError(503, LETTER_FAILED_MESSAGE, { retryable: true }) // ended without the letter
    }
  } finally {
    clearTimeout(timer)
  }
}

/** One Server-Sent Event ("event: name" and "data: {json}" lines) as { name, data }, or null. */
export function parseServerEvent(block) {
  let name = 'message'
  const data = []
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) name = line.slice(6).trim()
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
  }
  if (!data.length) return null
  try {
    return { name, data: JSON.parse(data.join('\n')) }
  } catch {
    return null
  }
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

// --- Sign-up (US 1.1.5, AB#580) ---------------------------------------------------------------

const EMAIL_MESSAGE = 'Please enter a valid email address.'
const SIGNUP_FAILED_MESSAGE = 'Could not create the account. Please try again later.'

/** The browser's check of the email before sign-up: '' when it looks valid, else the message. */
export function emailProblem(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ? '' : t(EMAIL_MESSAGE)
}

/**
 * The browser's check of a new password, with the same rules as the server (routers/auth.py):
 * at least 8 characters, an uppercase letter and a digit, and at most 72 bytes (Supabase's limit).
 * '' when it passes, else the message.
 */
export function passwordProblem(password) {
  if (password.length < 8 || !/[A-Z]/.test(password) || !/\d/.test(password)) return t(PASSWORD_RULES)
  if (new TextEncoder().encode(password).length > 72) return t('Password must be at most 72 bytes long')
  return ''
}

/** Which field a 422 answer from FastAPI is about: the message for it, or the fallback. */
async function validationMessage(response) {
  try {
    const { detail } = await response.json()
    const fields = Array.isArray(detail) ? detail.map((item) => item?.loc?.at(-1)) : []
    if (fields.includes('email')) return EMAIL_MESSAGE
    if (fields.includes('password')) return PASSWORD_RULES
  } catch {
    // no JSON body
  }
  return SIGNUP_FAILED_MESSAGE
}

/**
 * POST /api/auth/signup (US 1.1.1): create the student's account. Supabase then emails a link to
 * confirm the address. Returns { message, email }. Errors carry the server's message for a weak
 * password, an email that is already registered or too many attempts.
 */
export async function signUp(email, password) {
  let response
  try {
    response = await fetch(`${API_URL}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), password }),
    })
  } catch {
    throw new ApiError(0, NO_CONNECTION_MESSAGE)
  }
  if (response.status === 422) throw new ApiError(422, await validationMessage(response))
  if (response.status === 400 || response.status === 429) {
    throw new ApiError(response.status, await errorDetail(response, SIGNUP_FAILED_MESSAGE))
  }
  if (!response.ok) throw new ApiError(response.status, SIGNUP_FAILED_MESSAGE)
  const body = await response.json()
  return { message: body.message, email: body.email }
}

// --- Google account (US 4.4.1, AB#31) ---------------------------------------------------------
// The flow is described in docs/security/google-oauth.md. Every call needs the student's login.

async function googleRequest(accessToken, path, { method = 'GET', body } = {}) {
  let response
  try {
    response = await fetch(`${API_URL}/api/google/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      // The callback page's address held Google's code: never send it on as a Referer.
      referrerPolicy: 'no-referrer',
    })
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.')
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) {
    let detail = 'Something went wrong with the Google connection. Please try again.'
    try {
      const data = await response.json()
      if (typeof data?.detail === 'string') detail = data.detail
    } catch {
      // keep the general message
    }
    throw new ApiError(response.status, detail)
  }
  return response.json()
}

/** GET /api/google/status: { connected, google_email, connected_at, available }. */
export function fetchGoogleStatus(accessToken) {
  return googleRequest(accessToken, 'status')
}

/** GET /api/google/connect: Google's consent URL, to send the browser to. */
export async function startGoogleConnect(accessToken) {
  const { authorization_url: url } = await googleRequest(accessToken, 'connect')
  return url
}

/** POST /api/google/callback: finish the connection with the code and state Google sent back. */
export function finishGoogleConnect(accessToken, code, state) {
  return googleRequest(accessToken, 'callback', { method: 'POST', body: { code, state } })
}

/** POST /api/google/disconnect: revoke the access at Google and forget it. */
export function disconnectGoogle(accessToken) {
  return googleRequest(accessToken, 'disconnect', { method: 'POST' })
}

// --- Semester dates (US 4.3.4, AB#30) ---------------------------------------------------------

async function semesterRequest(accessToken, method, body) {
  let response
  try {
    response = await fetch(`${API_URL}/api/semester`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(0, NO_CONNECTION_MESSAGE, { retryable: true })
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) {
    let detail = 'Could not save your semester dates. Please try again.'
    try {
      const data = await response.json()
      if (typeof data?.detail === 'string') detail = data.detail
      // A 422 from FastAPI: [{ msg: 'Value error, The semester must end ...' }]
      else if (Array.isArray(data?.detail) && typeof data.detail[0]?.msg === 'string') {
        detail = data.detail[0].msg.replace(/^Value error, /, '')
      }
    } catch {
      // keep the general message
    }
    throw new ApiError(response.status, detail)
  }
  return response.status === 204 ? null : response.json()
}

/** GET /api/semester: { start_date, end_date } or null when the student has not set them. */
export function fetchSemester(accessToken) {
  return semesterRequest(accessToken, 'GET')
}

/** PUT /api/semester: save the dates ('YYYY-MM-DD'). */
export function saveSemester(accessToken, startDate, endDate) {
  return semesterRequest(accessToken, 'PUT', { start_date: startDate, end_date: endDate })
}

/** DELETE /api/semester: forget the dates; the calendar shows every month again. */
export function clearSemester(accessToken) {
  return semesterRequest(accessToken, 'DELETE')
}

// --- Reminders and events from free text (US 5.3.3, AB#45) ------------------------------------

async function remindersRequest(accessToken, path, { method = 'GET', body } = {}) {
  let response
  try {
    response = await fetch(`${API_URL}/api/reminders${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch {
    throw new ApiError(0, NO_CONNECTION_MESSAGE, { retryable: true })
  }
  if (response.status === 401) throw new ApiError(401, 'Your session has expired. Please sign in again.')
  if (!response.ok) {
    let detail = 'Could not save the reminder. Please try again.'
    try {
      const data = await response.json()
      if (typeof data?.detail === 'string') detail = data.detail
      else if (Array.isArray(data?.detail) && typeof data.detail[0]?.msg === 'string') {
        detail = data.detail[0].msg.replace(/^Value error, /, '')
      }
    } catch {
      // keep the general message
    }
    throw new ApiError(response.status, detail)
  }
  return response.status === 204 ? null : response.json()
}

/** GET /api/reminders: the student's reminders and events, soonest first. */
export function fetchReminders(accessToken) {
  return remindersRequest(accessToken, '')
}

/** POST /api/reminders: save a reminder or event the student confirmed in the chat. */
// `moodle_id` (US 4.4.5): the task the reminder is about, when it is set from the task's card.
export function createReminder(accessToken, { kind, title, starts_at: startsAt, ends_at: endsAt = null, moodle_id: moodleId = null }) {
  const body = { kind, title, starts_at: startsAt, ends_at: endsAt }
  if (moodleId) body.moodle_id = moodleId
  return remindersRequest(accessToken, '', { method: 'POST', body })
}

/**
 * POST /api/reminders/{id}/calendar (US 4.4.5, AB#668): add a saved reminder to the student's Google
 * Calendar, with an alert at its time. Returns the reminder with `calendar_added_at`. A 409 means no
 * Google account is connected or its access expired: the card offers to connect, or the calendar file.
 */
export function addReminderToCalendar(accessToken, id) {
  return remindersRequest(accessToken, `/${encodeURIComponent(id)}/calendar`, { method: 'POST' })
}

/** DELETE /api/reminders/{id}. Its Google Calendar event, if it was added, is deleted too (US 4.4.5). */
export function deleteReminder(accessToken, id) {
  return remindersRequest(accessToken, `/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

