// System test: export the upcoming deadlines as an ICS calendar file and as a CSV file
// (User Story 3.4.2, AB#434). Test Case in Azure DevOps: AB#609. Each test.step() below is one step of it.
//
// The files are downloaded by the real dashboard from the real backend (GET /api/tasks/export) and read
// here. "Upcoming" means a deadline still ahead, not done and not filtered out: of the 7 test tasks,
// the one that is overdue and the one without a deadline are left out.
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { signIn } from './auth.js'
import { API_URL } from './env.js'
import { ALL_TASKS, COURSE_COUNT, TASK } from './test-data.js'

const UPCOMING = [TASK.linearHomework, TASK.heapExercise, TASK.hebrewExercise, TASK.physicsReport, TASK.probabilityHomework]
const LEFT_OUT = [TASK.calculusQuiz, TASK.readingNoDeadline]
const CSV_HEADER = 'title,course,due_date,category,priority,summary,moodle_url,moodle_id'

/** Clicks an export button and returns the downloaded file: { name, bytes }. */
async function download(page, button) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) }
}

/** The events of an ICS file, unfolded (RFC 5545 3.1): one { UID, SUMMARY, ... , lines } per VEVENT. */
function icsEvents(text) {
  const lines = text.replace(/\r\n[ \t]/g, '').split('\r\n')
  const events = []
  let event = null
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') event = { lines: [] }
    else if (line === 'END:VEVENT') {
      events.push(event)
      event = null
    } else if (event) {
      event.lines.push(line)
      const at = line.indexOf(':')
      const key = line.slice(0, at)
      if (!(key in event)) event[key] = line.slice(at + 1)
    }
  }
  return events
}

/** Israel's offset from UTC at that moment: "+02:00" in winter, "+03:00" in summer. */
function israelOffset(iso) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', timeZoneName: 'longOffset' })
    .formatToParts(new Date(iso)).find((p) => p.type === 'timeZoneName').value // "GMT+02:00"
  return name.replace('GMT', '')
}

/** "20261218T214500Z" for a deadline (ICS times are UTC, to the second). */
function icsTime(iso) {
  return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

test('TC: export the upcoming deadlines as an ICS calendar file and a CSV file (US 3.4.2)', async ({ page, request }) => {
  const icsButton = page.getByRole('button', { name: 'Export to calendar (.ics)' })
  const csvButton = page.getByRole('button', { name: 'Export as CSV' })
  // The deadlines as the backend saved them, to compare with the files.
  const saved = Object.fromEntries((await (await request.get(`${API_URL}/api/tasks`)).json()).map((t) => [t.moodle_id, t]))
  let firstIcs

  await test.step('1. Sign in: the Export menu in the dashboard header offers both exports', async () => {
    await signIn(page)
    await expect(page.getByText(`${ALL_TASKS.length} tasks from ${COURSE_COUNT} courses`)).toBeVisible()
    // Both exports are in one menu (Bug AB#617). It stays open while a file downloads.
    await page.getByRole('button', { name: 'Export', exact: true }).click()
    await expect(icsButton).toBeVisible()
    await expect(csvButton).toBeVisible()
  })

  await test.step('2. Export to calendar: "Exporting…" while it works, then deadlines.ics is downloaded', async () => {
    // The real answer, only held back a moment, so the busy state can be seen.
    await page.route('**/api/tasks/export?*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 500))
      await route.continue()
    })
    const downloaded = page.waitForEvent('download')
    await icsButton.click()
    await expect(page.getByRole('button', { name: 'Exporting…' })).toBeDisabled()
    await expect(csvButton).toBeDisabled()
    const file = await downloaded
    await page.unroute('**/api/tasks/export?*')
    expect(file.suggestedFilename()).toBe('deadlines.ics')
    firstIcs = (await readFile(await file.path())).toString('utf8')
    await expect(icsButton).toBeEnabled()
    await expect(page.locator('.export-error')).toHaveCount(0)
  })

  await test.step('3. The calendar has exactly the 5 upcoming tasks, not the overdue one or the one without a deadline', async () => {
    expect(firstIcs.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true)
    expect(firstIcs).toContain('\r\nX-WR-CALNAME:Moodle deadlines\r\n')
    expect(firstIcs.endsWith('END:VCALENDAR\r\n')).toBe(true)
    const events = icsEvents(firstIcs)
    expect(events).toHaveLength(UPCOMING.length)
    expect(events.map((e) => e.UID).sort()).toEqual(UPCOMING.map((t) => `${t.moodle_id}@task-hub.se-2026`).sort())
    for (const task of LEFT_OUT) expect(firstIcs).not.toContain(task.title)
  })

  await test.step('4. One event in detail: title with course, stable UID, deadline in UTC, Moodle link, reminder a day before', async () => {
    const task = TASK.linearHomework
    const event = icsEvents(firstIcs).find((e) => e.UID === `${task.moodle_id}@task-hub.se-2026`)
    expect(event.SUMMARY).toBe(`${task.title} (${task.course_name})`)
    expect(event.DTSTART).toBe(icsTime(saved[task.moodle_id].due_date))
    expect(event.DTEND).toBe(icsTime(new Date(saved[task.moodle_id].due_date).getTime() + 30 * 60 * 1000))
    expect(event.URL).toBe(saved[task.moodle_id].moodle_url)
    expect(event.lines).toContain('BEGIN:VALARM')
    expect(event.lines).toContain('TRIGGER:-PT24H')
  })

  await test.step('5. The Hebrew task reads correctly (UTF-8)', async () => {
    const task = TASK.hebrewExercise
    const event = icsEvents(firstIcs).find((e) => e.UID === `${task.moodle_id}@task-hub.se-2026`)
    expect(event.SUMMARY).toBe('תרגיל בית 4 (מבני נתונים)')
    expect(firstIcs).not.toContain('�') // no broken characters
  })

  await test.step('6. A second export has the same UIDs, so importing it again updates instead of duplicating', async () => {
    const again = await download(page, icsButton)
    expect(again.name).toBe('deadlines.ics')
    const uids = (text) => icsEvents(text).map((e) => e.UID).sort()
    expect(uids(again.bytes.toString('utf8'))).toEqual(uids(firstIcs))
  })

  let csv
  await test.step('7. Export as CSV: deadlines.csv is downloaded', async () => {
    csv = await download(page, csvButton)
    expect(csv.name).toBe('deadlines.csv')
    await expect(page.locator('.export-error')).toHaveCount(0)
  })

  await test.step('8. The CSV: a BOM for Excel, the header, the same 5 tasks, deadlines in Israel time, Hebrew intact', async () => {
    expect([...csv.bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]) // UTF-8 BOM
    const rows = csv.bytes.toString('utf8').replace(/^﻿/, '').trimEnd().split('\r\n')
    expect(rows[0]).toBe(CSV_HEADER)
    expect(rows).toHaveLength(1 + UPCOMING.length)
    const byId = Object.fromEntries(rows.slice(1).map((row) => {
      const cells = row.split(',') // the test data has no commas or quotes in these columns
      return [cells.at(-1), { title: cells[0], course: cells[1], due: cells[2] }]
    }))
    expect(Object.keys(byId).sort()).toEqual(UPCOMING.map((t) => t.moodle_id).sort())
    for (const task of UPCOMING) {
      const row = byId[task.moodle_id]
      expect(row.title).toBe(task.title)
      expect(row.course).toBe(task.course_name)
      // In Israel time (with Israel's offset that day), and the same moment as the saved deadline.
      expect(row.due).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?[+-]\d{2}:\d{2}$/)
      expect(row.due.slice(-6)).toBe(israelOffset(saved[task.moodle_id].due_date))
      expect(Math.abs(Date.parse(row.due) - Date.parse(saved[task.moodle_id].due_date))).toBeLessThan(1000)
    }
    expect(byId[TASK.hebrewExercise.moodle_id]).toMatchObject({ title: 'תרגיל בית 4', course: 'מבני נתונים' })
  })
})
