// System test: filter the dashboard by deadline range (User Story 4.2.2, AB#24) and by course
// (User Story 4.3.2, AB#28), alone and together. Test Case in Azure DevOps: AB#610.
// Each test.step() below is one step of it.
//
// The deadline filter lives in the URL; the course filter is remembered in this browser (localStorage,
// one key per student). Playwright gives every test a new browser context, so nothing chosen here
// reaches another test, and step 8 clears both filters, as the Test Case's post-conditions say.
import { expect, test } from '@playwright/test'
import { signIn } from './auth.js'
import { ALL_TASKS, COURSE_COUNT, TASK } from './test-data.js'

const DAY = 24 * 60 * 60 * 1000
const israelDayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' })

/** The Israel calendar day `days` from now, as "YYYY-MM-DD" (the value of a date field). */
function israelDay(days) {
  return israelDayFormat.format(new Date(Date.now() + days * DAY))
}

/** "18/12/2026", the way the summary line writes a day. */
function shortDay(day) {
  const [y, m, d] = day.split('-')
  return `${Number(d)}/${Number(m)}/${y}`
}

test('TC: filter the dashboard by deadline range and by course, alone and together (US 4.2.2, US 4.3.2)', async ({ page }) => {
  const ranges = page.getByRole('group', { name: 'Filter by deadline' })
  const course = page.locator('.course-filter select') // its label also holds the option texts
  const summary = page.locator('p.summary')
  const tasks = page.getByRole('region', { name: 'Tasks' })
  const from = israelDay(0)
  const to = israelDay(7)
  const range = `due ${shortDay(from)} – ${shortDay(to)}`
  const inRange = [TASK.linearHomework, TASK.heapExercise, TASK.hebrewExercise]

  /** The titles of the task cards on the dashboard, in any order. */
  const shownTitles = async () => (await tasks.getByRole('article').evaluateAll((cards) => cards.map((c) => c.getAttribute('aria-label')))).sort()

  await test.step('1. Sign in: all the tasks, no deadline filter ("All") and no course filter', async () => {
    await signIn(page)
    await expect(summary).toHaveText(`${ALL_TASKS.length} tasks from ${COURSE_COUNT} courses`)
    await expect(ranges.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    await expect(course).toHaveValue('')
    await expect(course.locator('option:checked')).toHaveText('All courses')
  })

  await test.step('2. Custom range, today to 7 days from now: only the 3 tasks due in it; the range is in the URL', async () => {
    await ranges.getByRole('button', { name: 'Custom' }).click()
    await page.getByLabel('From', { exact: true }).fill(from)
    await page.getByLabel('To', { exact: true }).fill(to)
    await expect(summary).toHaveText(`3 of ${ALL_TASKS.length} tasks ${range}, from 3 courses`)
    expect(await shownTitles()).toEqual(inRange.map((t) => t.title).sort())
    const url = new URL(page.url())
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ due: 'custom', from, to })
  })

  await test.step('3. Reload: the same range is still on', async () => {
    await page.reload()
    await expect(ranges.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByLabel('From', { exact: true })).toHaveValue(from)
    await expect(page.getByLabel('To', { exact: true })).toHaveValue(to)
    await expect(summary).toHaveText(`3 of ${ALL_TASKS.length} tasks ${range}, from 3 courses`)
  })

  await test.step('4. Add the course "Linear Algebra": both filters apply, one task is left', async () => {
    await course.selectOption({ label: 'Linear Algebra (2)' })
    await expect(summary).toHaveText(`1 of ${ALL_TASKS.length} tasks ${range} in Linear Algebra, from 1 course`)
    expect(await shownTitles()).toEqual([TASK.linearHomework.title])
    await expect(page.getByRole('button', { name: 'Show all courses' })).toBeVisible()
  })

  await test.step('5. Back to "All" deadlines, keeping the course: both Linear Algebra tasks, also the one with no deadline', async () => {
    await ranges.getByRole('button', { name: 'All' }).click()
    await expect(summary).toHaveText(`2 of ${ALL_TASKS.length} tasks in Linear Algebra, from 1 course`)
    expect(await shownTitles()).toEqual([TASK.linearHomework.title, TASK.readingNoDeadline.title].sort())
    expect(new URL(page.url()).searchParams.has('due')).toBe(false)
  })

  await test.step('6. Sign out and sign in again: the course is remembered', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await signIn(page)
    await expect(course.locator('option:checked')).toHaveText('Linear Algebra (2)')
    await expect(summary).toHaveText(`2 of ${ALL_TASKS.length} tasks in Linear Algebra, from 1 course`)
  })

  await test.step('7. "Probability" and "Today" together match nothing: the empty state says so', async () => {
    await course.selectOption({ label: 'Probability (1)' })
    await ranges.getByRole('button', { name: 'Today' }).click()
    await expect(page.getByRole('heading', { name: 'No tasks due today in Probability' })).toBeVisible()
    await expect(page.getByText(`None of your ${ALL_TASKS.length} tasks matches the filters.`)).toBeVisible()
    await expect(tasks).toHaveCount(0)
  })

  await test.step('8. "Show all tasks" clears both filters: all the tasks are back', async () => {
    await page.getByRole('button', { name: 'Show all tasks' }).click()
    await expect(ranges.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true')
    await expect(course.locator('option:checked')).toHaveText('All courses')
    expect(new URL(page.url()).searchParams.has('due')).toBe(false)
    await expect(summary).toHaveText(`${ALL_TASKS.length} tasks from ${COURSE_COUNT} courses`)
    // The remembered course is gone too, so the next sign-in starts with all courses.
    const saved = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('taskhub.courseFilter')))
    expect(saved).toEqual([])
  })
})
