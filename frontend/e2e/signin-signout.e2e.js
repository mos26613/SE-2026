// System test: a student signs in to the dashboard and signs out (User Story 1.1.2, AB#188).
// Test Case in Azure DevOps: AB#630. Each test.step() below is one step of it.
//
// The login page and the route guard are the real ones; the sign-in and sign-out calls that the browser
// sends to Supabase Auth are answered by e2e/auth.js (the run has no Supabase project). The tasks come
// from the real backend (dev mode), with the data of e2e/test-data.js.
import { expect, test } from '@playwright/test'
import { STUDENT, fakeSupabaseAuth } from './auth.js'
import { ALL_TASKS, COURSE_COUNT } from './test-data.js'

const WRONG = 'Wrong email or password.'

test('TC: a student signs in, stays signed in, signs out, and the dashboard is closed again (US 1.1.2)', async ({ page, context }) => {
  const emailBox = page.getByLabel('Email')
  const passwordBox = page.getByLabel('Password')
  const signInButton = page.getByRole('button', { name: 'Sign in' })
  const myTasks = page.getByRole('heading', { name: 'My tasks' })
  const signInWith = async (email, password) => {
    await emailBox.fill(email)
    await passwordBox.fill(password)
    await signInButton.click()
  }

  await test.step('1. Open the dashboard without signing in: the login page opens instead', async () => {
    await fakeSupabaseAuth(page)
    await page.goto('/')
    await expect(page).toHaveURL(/\/login$/)
    await expect(signInButton).toBeVisible()
    await expect(passwordBox).toHaveAttribute('type', 'password')
  })

  await test.step('2. Sign in with a wrong password: "Wrong email or password.", still on the login page', async () => {
    await signInWith(STUDENT.email, 'Wrong-Password-9')
    await expect(page.getByRole('alert')).toHaveText(WRONG)
    await expect(page).toHaveURL(/\/login$/)
  })

  await test.step('3. Sign in with an address that has no account: the very same message', async () => {
    await signInWith(`nobody.${Date.now()}@example.com`, STUDENT.password)
    await expect(page.getByRole('alert')).toHaveText(WRONG) // the page never tells who has an account
  })

  await test.step('4. Sign in with the right email and password: "My tasks" with all the synced tasks', async () => {
    await signInWith(STUDENT.email, STUDENT.password)
    await expect(myTasks).toBeVisible()
    await expect(page).toHaveURL(/\/$/)
    await expect(page.getByText(`${ALL_TASKS.length} tasks from ${COURSE_COUNT} courses`)).toBeVisible()
  })

  await test.step('5. Reload the page: still signed in', async () => {
    await page.reload()
    await expect(myTasks).toBeVisible()
  })

  await test.step('6. Open the dashboard in a new tab: signed in there too', async () => {
    const tab = await context.newPage()
    await fakeSupabaseAuth(tab)
    await tab.goto('/')
    await expect(tab.getByRole('heading', { name: 'My tasks' })).toBeVisible()
    await tab.close()
  })

  await test.step('7. Click "Sign out": back on the login page', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await expect(signInButton).toBeVisible()
  })

  await test.step('8. Open the dashboard, the calendar and the appeal page by address: the login page each time', async () => {
    for (const path of ['/', '/calendar', '/appeal']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/login$/)
      await expect(myTasks).toHaveCount(0)
    }
  })

  await test.step('9. Sign in again: the dashboard opens', async () => {
    await signInWith(STUDENT.email, STUDENT.password)
    await expect(myTasks).toBeVisible()
  })
})
