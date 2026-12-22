// System test: "forgot password" (User Story 1.1.3, AB#189).
// Test Case in Azure DevOps: AB#612. Each test.step() below is one step of it.
//
// The whole reset runs through the real backend in dev mode: the student is registered there, the
// reset request and the new password go to it, and the sign-in at the end is checked against it
// (POST /api/auth/login). Dev mode sends no email: the test reads the link the email would carry from
// GET /api/auth/dev/reset-link and opens it the way the email does.
import { expect, test } from '@playwright/test'
import { fakeSupabaseAuth, openPasswordResetLink, registerStudent, resetLinkFor } from './auth.js'

const RESET_SENT = 'If an account exists for this email, a password reset link has been sent. The link is valid for 1 hour.'
const OLD_PASSWORD = 'Old-Password-1'
const NEW_PASSWORD = 'New-Password-2'

test('TC: a student who forgot the password resets it with the emailed link and signs in (US 1.1.3)', async ({ page, request }) => {
  const email = `reset.${Date.now()}@example.com` // a new student for every run: the backend keeps them in memory
  const signInWith = async (password) => {
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill(password)
    await page.getByRole('button', { name: 'Sign in' }).click()
  }

  await test.step('1. On the login page, click "Forgot password?": the reset page opens', async () => {
    await registerStudent(request, email, OLD_PASSWORD) // pre-condition: a registered student
    await fakeSupabaseAuth(page)
    await page.goto('/login')
    await page.getByRole('link', { name: 'Forgot password?' }).click()
    await expect(page).toHaveURL(/\/forgot-password$/)
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible()
  })

  await test.step('2. Enter the email and click "Send reset link": the general confirmation is shown', async () => {
    await page.getByLabel('Email').fill(email)
    await page.getByRole('button', { name: 'Send reset link' }).click()
    await expect(page.getByRole('status')).toHaveText(RESET_SENT)
  })

  await test.step('3. Do the same with an address that has no account: the very same answer', async () => {
    await page.getByLabel('Email').fill(`nobody.${Date.now()}@example.com`)
    await page.getByRole('button', { name: 'Send reset link' }).click()
    await expect(page.getByRole('status')).toHaveText(RESET_SENT) // the page never tells who has an account
  })

  const token = await resetLinkFor(request, email)

  await test.step('4. Open the link from the email: the "Choose a new password" form', async () => {
    await openPasswordResetLink(page, email, token)
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible()
  })

  await test.step('5. Type two different passwords: "The two passwords do not match."', async () => {
    await page.getByLabel('New password', { exact: true }).fill(NEW_PASSWORD)
    await page.getByLabel('Repeat new password').fill('Something-Else-3')
    await page.getByRole('button', { name: 'Change password' }).click()
    await expect(page.getByRole('alert')).toHaveText('The two passwords do not match.')
  })

  await test.step('6. Type the new password twice: "Password changed", signed out on all devices', async () => {
    await page.getByLabel('Repeat new password').fill(NEW_PASSWORD)
    await page.getByRole('button', { name: 'Change password' }).click()
    await expect(page.getByRole('heading', { name: 'Password changed' })).toBeVisible()
    await expect(page.getByRole('status')).toHaveText('Your password was changed and you were signed out on all devices.')
  })

  await test.step('7. Open the same link again and try to use it: it works only once', async () => {
    await page.goto('/login') // a fresh page load, as clicking the link in the email again would be
    await openPasswordResetLink(page, email, token)
    await page.getByLabel('New password', { exact: true }).fill('Another-Password-4')
    await page.getByLabel('Repeat new password').fill('Another-Password-4')
    await page.getByRole('button', { name: 'Change password' }).click()
    await expect(page.getByRole('alert')).toContainText('This reset link is invalid or has expired.')
  })

  await test.step('8. Sign in with the old password: refused', async () => {
    await page.evaluate(() => localStorage.clear()) // the link's recovery session is not a sign-in
    await page.goto('/login')
    await signInWith(OLD_PASSWORD)
    await expect(page.getByRole('alert')).toHaveText('Wrong email or password.')
  })

  await test.step('9. Sign in with the new password: the dashboard opens', async () => {
    await signInWith(NEW_PASSWORD)
    await expect(page.getByRole('heading', { name: 'My tasks' })).toBeVisible()
  })
})
