// System test: the student's notes on a task (User Story 3.3.3, AB#418): a note is saved on the server,
// kept when Moodle moves the deadline (with a notice that it moved), and can be cleared.
// Test Case in Azure DevOps: AB#611. Each test.step() below is one step of it.
//
// Step 6 plays the lecturer moving the deadline: the task is synced again through POST /api/tasks/sync,
// as the extension sends it. Every test shares the backend's one in-memory store, so afterAll puts the
// task back as global-setup.js left it (original deadline, no note, no notice), whatever happened here.
import { expect, test } from '@playwright/test'
import { signIn } from './auth.js'
import { API_URL } from './env.js'
import { TASK } from './test-data.js'

const DAY = 24 * 60 * 60 * 1000
const NOTE = 'לבדוק את decrease-key לפני ההגשה'
const task = TASK.heapExercise
let original // the task as global-setup.js saved it

/** The task as the extension sends it, with this deadline. */
function syncedTask(dueDate) {
  const { in: _offset, ...fields } = task
  return { ...fields, due_date: dueDate, moodle_url: original.moodle_url }
}

/** Waits until `time`'s datetime is the same moment as `iso` (the server writes microseconds: .338000Z). */
async function expectMoment(time, iso) {
  await expect.poll(async () => Date.parse(await time.getAttribute('datetime'))).toBe(Date.parse(iso))
}

async function sync(request, dueDate) {
  const response = await request.post(`${API_URL}/api/tasks/sync`, { data: { tasks: [syncedTask(dueDate)] } })
  expect(response.ok(), await response.text()).toBe(true)
}

test.beforeAll(async ({ playwright }) => {
  const api = await playwright.request.newContext()
  original = (await (await api.get(`${API_URL}/api/tasks`)).json()).find((t) => t.moodle_id === task.moodle_id)
  await api.dispose()
  expect(original?.notes ?? null).toBeNull() // the pre-condition: no note yet
})

test.afterAll(async ({ playwright }) => {
  const api = await playwright.request.newContext()
  await api.post(`${API_URL}/api/tasks/sync`, { data: { tasks: [syncedTask(original.due_date)] } })
  await api.patch(`${API_URL}/api/tasks/${task.moodle_id}`, { data: { notes: null, acknowledge_deadline_change: true } })
  await api.dispose()
})

test('TC: a note on a task is saved, kept when Moodle moves the deadline, and can be cleared (US 3.3.3)', async ({ page, request }) => {
  const card = page.getByRole('region', { name: 'Tasks' }).getByRole('article', { name: task.title })
  const notesBox = card.getByLabel('My notes')
  const savedNote = card.locator('.task-notes')
  const notice = card.locator('.deadline-notice')
  const movedDue = new Date(Date.parse(original.due_date) + DAY).toISOString()

  await test.step('1. Sign in: the card of the task has "Add a note" and no notes yet', async () => {
    await signIn(page)
    await expect(card).toBeVisible()
    await expect(card.locator('.task-status')).toHaveText('Open')
    await expect(card.getByRole('button', { name: 'Add a note' })).toBeVisible()
    await expect(savedNote).toHaveCount(0)
  })

  await test.step('2. "Add a note" opens the note form: a text box, a 0/2000 counter, Save and Cancel', async () => {
    await card.getByRole('button', { name: 'Add a note' }).click()
    await expect(notesBox).toBeVisible()
    // Not checked yet: that the box gets the focus. It does not today (Bug AB#606); add
    // `await expect(notesBox).toBeFocused()` here when that bug is fixed.
    await expect(card.locator('.notes-count')).toHaveText('0/2000')
    await expect(card.getByRole('button', { name: 'Save' })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Cancel' })).toBeVisible()
  })

  await test.step('3. Type a note in Hebrew and English: it shows as typed, the counter follows', async () => {
    await notesBox.fill(NOTE)
    await expect(notesBox).toHaveValue(NOTE)
    await expect(notesBox).toHaveAttribute('dir', 'auto') // right to left for the Hebrew
    await expect(card.locator('.notes-count')).toHaveText(`${NOTE.length}/2000`)
  })

  await test.step('4. Save: the form closes, the card shows the note and "Edit notes"', async () => {
    const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/api/tasks/${task.moodle_id}`))
    await card.getByRole('button', { name: 'Save' }).click()
    expect((await saved).ok()).toBe(true)
    await expect(notesBox).toHaveCount(0)
    await expect(savedNote.getByRole('heading', { name: 'My notes' })).toBeVisible()
    await expect(savedNote.locator('p')).toHaveText(NOTE)
    await expect(card.getByRole('button', { name: 'Edit notes' })).toBeVisible()
    await expect(card.getByRole('alert')).toHaveCount(0)
  })

  await test.step('5. Reload: the note is still there, so it was saved on the server', async () => {
    await page.reload()
    await expect(savedNote.locator('p')).toHaveText(NOTE)
    const fromServer = (await (await request.get(`${API_URL}/api/tasks`)).json()).find((t) => t.moodle_id === task.moodle_id)
    expect(fromServer.notes).toBe(NOTE)
  })

  await test.step('6. Moodle moves the deadline a day later: the card says so, and the note is unchanged', async () => {
    await sync(request, movedDue)
    await page.reload()
    await expect(notice).toContainText('The deadline changed on Moodle')
    await expect(notice).toContainText('Check your notes.')
    await expectMoment(notice.locator('time').first(), original.due_date)
    await expect(notice.getByRole('button', { name: 'Got it' })).toBeVisible()
    await expectMoment(card.locator('.task-deadline time'), movedDue)
    await expect(savedNote.locator('p')).toHaveText(NOTE)
    await expect(card.getByRole('heading', { name: task.title })).toBeVisible() // the title still comes from Moodle
  })

  await test.step('7. "Got it": the notice goes away, the note and the new deadline stay', async () => {
    await notice.getByRole('button', { name: 'Got it' }).click()
    await expect(notice).toHaveCount(0)
    await expect(savedNote.locator('p')).toHaveText(NOTE)
    await expectMoment(card.locator('.task-deadline time'), movedDue)
  })

  await test.step('8. Clear the note and save: no note on the card, also after a reload', async () => {
    await card.getByRole('button', { name: 'Edit notes' }).click()
    await expect(notesBox).toHaveValue(NOTE)
    await notesBox.fill('')
    await card.getByRole('button', { name: 'Save' }).click()
    await expect(savedNote).toHaveCount(0)
    await expect(card.getByRole('button', { name: 'Add a note' })).toBeVisible()
    await page.reload()
    await expect(card.getByRole('button', { name: 'Add a note' })).toBeVisible()
    await expect(savedNote).toHaveCount(0)
  })
})
