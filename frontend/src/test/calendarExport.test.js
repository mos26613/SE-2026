// User Story 3.4.1 (AB#429): adding one deadline to Google Calendar, or downloading it as a file.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadTaskIcs, exportTaskToGoogle, fetchTasksInCalendar } from '../api'

function stubFetch(response) {
  const fetch = typeof response === 'function' ? vi.fn(response) : vi.fn().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const json = (status, body) => ({ ok: status < 400, status, json: async () => body })

afterEach(() => vi.unstubAllGlobals())

describe('exportTaskToGoogle', () => {
  it('posts the task with the student token and returns the result', async () => {
    const fetch = stubFetch(json(200, { moodle_id: '971083', status: 'created' }))
    await expect(exportTaskToGoogle('student-token', '971083')).resolves.toEqual({ moodle_id: '971083', status: 'created' })
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks/calendar', {
      method: 'POST',
      headers: { Authorization: 'Bearer student-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ moodle_id: '971083' }),
    })
  })

  it("shows the server's message, e.g. to connect Google again", async () => {
    stubFetch(json(409, { detail: 'Your Google connection has expired. Please connect your Google account again.' }))
    await expect(exportTaskToGoogle('t', '971083')).rejects.toMatchObject({
      status: 409,
      message: 'Your Google connection has expired. Please connect your Google account again.',
    })
  })

  it('falls back to a general message when the answer has no text', async () => {
    stubFetch(json(422, { detail: [{ msg: 'field required' }] }))
    await expect(exportTaskToGoogle('t', '')).rejects.toMatchObject({
      message: 'Could not add the deadline to Google Calendar. Please try again.',
    })
  })

  it('says to wait when there were too many at once, and signs out when the login expired', async () => {
    stubFetch(json(429, {}))
    await expect(exportTaskToGoogle('t', '1')).rejects.toMatchObject({ status: 429 })
    stubFetch(json(401, {}))
    await expect(exportTaskToGoogle('t', '1')).rejects.toMatchObject({ status: 401 })
  })

  it('says so when the server cannot be reached', async () => {
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')))
    await expect(exportTaskToGoogle('t', '1')).rejects.toMatchObject({ status: 0 })
  })
})

describe('fetchTasksInCalendar', () => {
  it('returns the tasks already in the calendar', async () => {
    const rows = [{ moodle_id: '971083', exported_at: '2026-12-08T12:00:00+00:00' }]
    const fetch = stubFetch(json(200, rows))
    await expect(fetchTasksInCalendar('t')).resolves.toEqual(rows)
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks/calendar', { headers: { Authorization: 'Bearer t' } })
  })
})

describe('downloadTaskIcs', () => {
  it('downloads one deadline as a calendar file', async () => {
    const fetch = stubFetch({
      ok: true,
      status: 200,
      headers: { get: (name) => (name === 'Content-Disposition' ? 'attachment; filename="deadline.ics"' : null) },
      blob: async () => new Blob(['BEGIN:VCALENDAR']),
    })
    const { blob, filename } = await downloadTaskIcs('t', 'id with space')
    expect(filename).toBe('deadline.ics')
    expect(await blob.text()).toBe('BEGIN:VCALENDAR')
    expect(fetch).toHaveBeenCalledWith('http://api.test/api/tasks/export?format=ics&moodle_id=id%20with%20space', {
      headers: { Authorization: 'Bearer t' },
    })
  })

  it('says when the task has no deadline', async () => {
    stubFetch({ ok: false, status: 404 })
    await expect(downloadTaskIcs('t', 'no-date')).rejects.toMatchObject({
      status: 404,
      message: 'This task has no deadline to add to a calendar.',
    })
  })
})
