// System test: free-text task search (User Story 4.3.1, AB#27).
// Test Case in Azure DevOps: AB#599. Each test.step() below is one step of it.
import { expect, test } from '@playwright/test'
import { signIn } from './auth.js'
import { ALL_TASKS, COURSE_COUNT, TASK } from './test-data.js'

test('TC: free-text search finds tasks while typing, with partial words (US 4.3.1)', async ({ page }) => {
  const search = page.getByRole('searchbox', { name: 'Search tasks' })
  const results = page.getByRole('list', { name: 'Matching tasks' })
  const summary = page.locator('.search-results .summary')

  await test.step('1. Sign in: the dashboard lists all the synced tasks', async () => {
    await signIn(page)
    await expect(page.getByText(`${ALL_TASKS.length} tasks from ${COURSE_COUNT} courses`)).toBeVisible()
    await expect(search).toBeVisible()
  })

  await test.step('2. Type "algebra" (no Enter): both Linear Algebra tasks appear, the word is marked', async () => {
    await search.pressSequentially('algebra', { delay: 40 })
    await expect(summary).toHaveText('2 tasks match “algebra”')
    await expect(results.getByRole('article', { name: TASK.linearHomework.title })).toBeVisible()
    await expect(results.getByRole('article', { name: TASK.readingNoDeadline.title })).toBeVisible()
    await expect(results.locator('mark').first()).toHaveText(/algebra/i)
  })

  await test.step('3. Part of a word, "homew": finds "Homework" and "homework"', async () => {
    await search.fill('homew')
    await expect(summary).toHaveText('2 tasks match “homew”')
    await expect(results.getByRole('article', { name: TASK.linearHomework.title })).toBeVisible()
    await expect(results.getByRole('article', { name: TASK.probabilityHomework.title })).toBeVisible()
  })

  await test.step('4. Two words, "linear homew": only the task that has both', async () => {
    await search.fill('linear homew')
    await expect(summary).toHaveText('1 task matches “linear homew”')
    await expect(results.getByRole('article')).toHaveCount(1)
    await expect(results.getByRole('article', { name: TASK.linearHomework.title })).toBeVisible()
  })

  await test.step('5. A word only in the description, "heap": the task shows the matching text', async () => {
    await search.fill('heap')
    await expect(summary).toHaveText('1 task matches “heap”')
    const card = results.getByRole('article', { name: TASK.heapExercise.title })
    await expect(card.locator('.task-match')).toContainText('binary heap')
    await expect(card.locator('.task-match mark')).toHaveText('heap')
  })

  await test.step('6. Hebrew, "תרגיל": finds the Hebrew task', async () => {
    await search.fill('תרגיל')
    await expect(summary).toHaveText('1 task matches “תרגיל”')
    await expect(results.getByRole('article', { name: TASK.hebrewExercise.title })).toBeVisible()
  })

  await test.step('7. Text that matches nothing: "No tasks found"', async () => {
    await search.fill('zzqx')
    await expect(page.getByRole('heading', { name: 'No tasks found' })).toBeVisible()
    await expect(page.getByText('Nothing matches “zzqx”')).toBeVisible()
  })

  await test.step('8. Escape clears the search: the full list is back', async () => {
    await search.press('Escape')
    await expect(search).toHaveValue('')
    await expect(page.getByText(`${ALL_TASKS.length} tasks from ${COURSE_COUNT} courses`)).toBeVisible()
    await expect(page.getByRole('region', { name: 'Search results' })).toHaveCount(0)
  })
})
