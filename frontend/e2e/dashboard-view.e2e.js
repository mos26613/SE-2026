// System test: the dashboard view (User Stories 4.1.1 AB#19, 4.1.3 AB#21, 4.2.1 AB#23, 4.2.3 and 4.2.4).
// Test Case in Azure DevOps: AB#613. Each test.step() below is one step of it.
//
// What a student sees right after signing in: every synced task from every course on one screen, in
// deadline order and in date sections, with the summary widgets, a countdown on every task that has a
// deadline, and the urgent and overdue ones marked. The data is e2e/test-data.js, with deadlines relative
// to the run, so the sections and the widgets are the same whenever the test runs.
import { expect, test } from '@playwright/test'
import { signIn } from './auth.js'
import { ALL_TASKS, COURSE_COUNT, TASK } from './test-data.js'

const titlesIn = (section) => section.getByRole('article').evaluateAll((cards) => cards.map((c) => c.getAttribute('aria-label')))

test('TC: the dashboard shows every task in deadline order, with widgets, countdowns and urgency (US 4.1.1)', async ({ page }) => {
  const tasks = page.getByRole('region', { name: 'Tasks' })
  const section = (name) => tasks.getByRole('list', { name, exact: true })
  const card = (task) => tasks.getByRole('article', { name: task.title })

  await test.step('1. Sign in: "My tasks" lists all 7 synced tasks from the 6 courses', async () => {
    await signIn(page)
    await expect(page.getByText(`${ALL_TASKS.length} tasks from ${COURSE_COUNT} courses`)).toBeVisible()
    await expect(tasks.getByRole('article')).toHaveCount(ALL_TASKS.length)
  })

  await test.step('2. The summary widgets: 1 overdue, 1 in the next 24 hours, 3 this week', async () => {
    const widgets = page.getByRole('region', { name: 'Summary' })
    await expect(widgets.getByLabel('Overdue: 1')).toBeVisible()
    await expect(widgets.getByLabel('Next 24 hours: 1')).toBeVisible()
    await expect(widgets.getByLabel('This week: 3')).toBeVisible() // overdue and done tasks are not counted
  })

  await test.step('3. Date sections in order, each with its number of tasks', async () => {
    await expect(tasks.locator('.section-title')).toHaveText([
      'Overdue (1)', 'Tomorrow (1)', 'This week (2)', 'Later (2)', 'No deadline (1)',
    ])
  })

  await test.step('4. Inside the sections, the soonest deadline first; the task without one last', async () => {
    expect(await titlesIn(section('Overdue'))).toEqual([TASK.calculusQuiz.title])
    expect(await titlesIn(section('Tomorrow'))).toEqual([TASK.linearHomework.title])
    expect(await titlesIn(section('This week'))).toEqual([TASK.heapExercise.title, TASK.hebrewExercise.title])
    expect(await titlesIn(section('Later'))).toEqual([TASK.physicsReport.title, TASK.probabilityHomework.title])
    expect(await titlesIn(section('No deadline'))).toEqual([TASK.readingNoDeadline.title])
  })

  await test.step('5. A card shows the title (a link to the assignment on Moodle), the course, the deadline and the time left', async () => {
    const physics = card(TASK.physicsReport)
    await expect(physics.getByRole('link', { name: TASK.physicsReport.title })).toHaveAttribute(
      'href', 'https://moodle.jct.ac.il/mod/assign/view.php?id=103',
    )
    await expect(physics.locator('.task-course')).toHaveText(TASK.physicsReport.course_name)
    await expect(physics.locator('.task-deadline time').first()).toHaveAttribute('datetime', /.+/)
    await expect(physics.getByText(/^19d 23h left$/)).toBeVisible()
    await expect(physics.getByText('Open', { exact: true })).toBeVisible()
  })

  await test.step('6. The overdue task is in red, with "Overdue" and how long ago the deadline passed', async () => {
    const quiz = card(TASK.calculusQuiz)
    await expect(quiz).toHaveClass(/urgency-overdue/)
    await expect(quiz.locator('.urgency-badge')).toHaveText('Overdue')
    await expect(quiz.getByText(/^Overdue by 2d 2h$/)).toBeVisible()
  })

  await test.step('7. Urgent tasks are marked: under 24 hours, and under 3 days', async () => {
    await expect(card(TASK.linearHomework).locator('.urgency-badge')).toHaveText('Due in under 24h')
    await expect(card(TASK.linearHomework).getByText(/^23h \d{1,2}m left$/)).toBeVisible()
    await expect(card(TASK.heapExercise).locator('.urgency-badge')).toHaveText('Due in under 3 days')
    await expect(card(TASK.physicsReport).locator('.urgency-badge')).toHaveCount(0) // 20 days: nothing to mark
  })

  await test.step('8. The task without a deadline says "No deadline" and has no countdown', async () => {
    const reading = card(TASK.readingNoDeadline)
    await expect(reading.locator('.task-deadline')).toHaveText('Deadline: No deadline')
    await expect(reading.getByText(/left$|Overdue by/)).toHaveCount(0)
  })

  await test.step('9. Reload the page: the same tasks, in the same order', async () => {
    await page.reload()
    await expect(tasks.locator('.section-title')).toHaveText([
      'Overdue (1)', 'Tomorrow (1)', 'This week (2)', 'Later (2)', 'No deadline (1)',
    ])
    await expect(tasks.getByRole('article')).toHaveCount(ALL_TASKS.length)
  })
})
