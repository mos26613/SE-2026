// System test: a new student creates an account (User Stories 1.1.1 AB#183 and 1.1.5 AB#580).
// Test Case in Azure DevOps: AB#629. Each test.step() below is one step of it.
//
// The sign-up page is the real one, and "Create account" goes to the real backend (POST /api/auth/signup),
// which in the test run is in dev mode and keeps the accounts in memory. Dev mode sends no email, so the
// step "the student clicks the link in the email" is stood in for by addAccount() (e2e/auth.js), which lets
// the new address sign in.
import { expect, test } from '@playwright/test'
import { addAccount, fakeSupabaseAuth } from './auth.js'

const PASSWORD = 'New-Student-1'

test('TC: a new student creates an account step by step, and signs in with it (US 1.1.1, US 1.1.5)', async ({ page }) => {
  const email = `new.student.${Date.now()}@example.com` // a new address for every run
  const emailBox = page.getByLabel('Email')
  const passwordBox = page.getByLabel('Password', { exact: true })
  const repeatBox = page.getByLabel('Repeat password')
  const createButton = page.getByRole('button', { name: 'Create account' })
  const rules = page.getByRole('list', { name: 'Password rules' })
  const rule = (name) => rules.getByRole('listitem').filter({ hasText: name })

  await test.step('1. On the login page, click "Create account": the sign-up form, with only the email open', async () => {
    await fakeSupabaseAuth(page)
    await page.goto('/login')
    await page.getByRole('link', { name: 'Create account' }).click()
    await expect(page).toHaveURL(/\/signup$/)
    await expect(page.getByRole('heading', { name: 'Create account' })).toBeVisible()
    await expect(emailBox).toBeEnabled()
    await expect(passwordBox).toBeDisabled()
    await expect(repeatBox).toBeDisabled()
    await expect(createButton).toBeDisabled()
    await expect(page.getByText('Enter a valid email first.')).toBeVisible()
  })

  await test.step('2. Type an address without a domain: "Please enter a valid email address.", the password stays closed', async () => {
    await emailBox.fill('new.student@')
    await expect(page.getByText('Please enter a valid email address.')).toBeVisible()
    await expect(passwordBox).toBeDisabled()
  })

  await test.step('3. Complete the address: the password opens, with its three rules not met yet', async () => {
    await emailBox.fill(email)
    await expect(page.getByText('Please enter a valid email address.')).toHaveCount(0)
    await expect(passwordBox).toBeEnabled()
    await expect(rules.getByRole('listitem')).toHaveText([
      /At least 8 characters\s*\(missing\)/, /An uppercase letter \(A-Z\)\s*\(missing\)/, /A digit \(0-9\)\s*\(missing\)/,
    ])
    await expect(repeatBox).toBeDisabled()
  })

  await test.step('4. Type the password a rule at a time: each rule is ticked when met, "Repeat password" opens only after all three', async () => {
    await passwordBox.fill('new-student')
    await expect(rule('At least 8 characters')).toContainText('(done)')
    await expect(rule('An uppercase letter')).toContainText('(missing)')
    await expect(repeatBox).toBeDisabled()
    await passwordBox.fill('New-Student')
    await expect(rule('An uppercase letter')).toContainText('(done)')
    await expect(rule('A digit')).toContainText('(missing)')
    await expect(repeatBox).toBeDisabled()
    await passwordBox.fill(PASSWORD)
    await expect(rule('A digit')).toContainText('(done)')
    await expect(repeatBox).toBeEnabled()
    await expect(createButton).toBeDisabled()
  })

  await test.step('5. Repeat a different password: "The two passwords do not match.", "Create account" stays disabled', async () => {
    await repeatBox.fill('New-Student-2')
    await expect(page.getByText('The two passwords do not match.')).toBeVisible()
    await expect(createButton).toBeDisabled()
  })

  await test.step('6. Repeat the same password: "The passwords match.", "Create account" is enabled', async () => {
    await repeatBox.fill(PASSWORD)
    await expect(page.getByText('The passwords match.')).toBeVisible()
    await expect(createButton).toBeEnabled()
  })

  await test.step('7. Click "Create account": "Confirm your email", with the address the link was sent to', async () => {
    await createButton.click()
    await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible()
    await expect(page.getByRole('status')).toContainText(`We sent a confirmation link to ${email}`)
  })

  await test.step('8. Sign up again with the same address: "An account with this email already exists."', async () => {
    await page.goto('/signup')
    await emailBox.fill(email)
    await passwordBox.fill(PASSWORD)
    await repeatBox.fill(PASSWORD)
    await createButton.click()
    await expect(page.getByRole('alert')).toHaveText('An account with this email already exists. Try logging in instead.')
    await expect(page.getByRole('heading', { name: 'Confirm your email' })).toHaveCount(0)
  })

  await test.step('9. After confirming the email, sign in with the new account: the dashboard opens', async () => {
    addAccount(email, PASSWORD) // stands in for clicking the link in the email (dev mode sends none)
    await page.getByRole('link', { name: 'Already have an account? Sign in' }).click()
    // The sign-up page has "Email" and "Password" fields too: wait until it is gone and the login page is
    // there, or the email may be typed into the page that is closing (review of #142).
    const signInButton = page.getByRole('button', { name: 'Sign in' })
    await expect(page).toHaveURL(/\/login$/)
    await expect(signInButton).toBeVisible()
    await expect(page.getByLabel('Repeat password')).toHaveCount(0)
    await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await expect(page.getByLabel('Email')).toHaveValue(email)
    await signInButton.click()
    await expect(page.getByRole('heading', { name: 'My tasks' })).toBeVisible()
  })
})
