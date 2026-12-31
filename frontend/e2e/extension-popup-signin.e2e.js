// System test: signing in to Task Hub from the Chrome extension's popup (User Story 2.4.5, AB#590).
// Test Case in Azure DevOps: AB#614. Each test.step() below is one step of it.
//
// The real extension (../extension) is loaded into a real Chromium, and its popup is opened as the
// toolbar button opens it. The extension's background worker signs in with the real backend
// (POST /api/auth/login, dev mode). The extension has the addresses of a developer's machine built in
// (config.js: the API on localhost:8000, and the dashboard's address), so the test loads a copy of it that
// points at this run's backend and dashboard instead; nothing else in the copy changes.
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect, test as base } from '@playwright/test'
import { registerStudent } from './auth.js'
import { API_URL, DASHBOARD_URL } from './env.js'

const EXTENSION = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../extension')
const SKIP = new Set(['node_modules', 'tests', 'scripts', 'package.json', 'package-lock.json', 'README.md'])

/** A copy of the extension that talks to this run's backend and dashboard. */
async function extensionForThisRun(dir) {
  await cp(EXTENSION, dir, { recursive: true, filter: (source) => !SKIP.has(path.basename(source)) })
  const edit = async (file, from, to) => {
    const text = await readFile(path.join(dir, file), 'utf8')
    const found = typeof from === 'string' ? text.includes(from) : from.test(text)
    if (!found) throw new Error(`${file} no longer has ${from}: update extension-popup-signin.e2e.js`)
    await writeFile(path.join(dir, file), text.replace(from, to))
  }
  // config.js has the addresses (AB#666), as extension/scripts/package.mjs writes them for the site's zip.
  await edit('config.js', 'apiUrl: "http://localhost:8000/api"', `apiUrl: "${API_URL}/api"`)
  // Whatever addresses it has built in (3000 for Docker, 5173 for npm run dev), it opens this run's dashboard.
  await edit('config.js', /dashboardUrl: "[^"]*"/, `dashboardUrl: "${DASHBOARD_URL}"`)
  await edit('config.js', /devDashboardUrl: "[^"]*"/, 'devDashboardUrl: ""')
  await edit('manifest.json', '"http://localhost:8000/*"', `"http://localhost:8000/*", "${API_URL}/*"`)
}

const test = base.extend({
  // A Chromium with the extension loaded, in a fresh profile: nobody is signed in to the extension.
  context: async ({}, use) => {
    const work = await mkdtemp(path.join(tmpdir(), 'taskhub-extension-e2e-'))
    const extension = path.join(work, 'extension')
    await extensionForThisRun(extension)
    const context = await chromium.launchPersistentContext(path.join(work, 'profile'), {
      channel: 'chromium', // the full Chromium: the headless shell cannot load extensions
      headless: !process.env.HEADED,
      locale: 'he-IL',
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    })
    await use(context)
    await context.close()
    await rm(work, { recursive: true, force: true })
  },
  worker: async ({ context }, use) => {
    await use(context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker')))
  },
  openPopup: async ({ context, worker }, use) => {
    const popupUrl = `chrome-extension://${new URL(worker.url()).host}/popup.html`
    await use(async () => {
      const popup = await context.newPage()
      await popup.goto(popupUrl)
      return popup
    })
  },
})

const EMAIL = `popup.${Date.now()}@example.com`
const PASSWORD = 'Popup-Password-1'

test('TC: a student signs in to Task Hub from the extension popup, stays signed in, and signs out (US 2.4.5)', async ({ context, worker, openPopup, request }) => {
  let popup
  const form = () => popup.locator('#signInForm')
  const account = () => popup.locator('#account')
  const email = () => popup.getByLabel('אימייל')
  const password = () => popup.getByLabel('סיסמה')
  const signInButton = () => popup.getByRole('button', { name: 'התחבר/י' })
  const error = () => popup.locator('#signInError')
  const notice = () => popup.locator('#consentView') // what the extension collects (AB#666)
  const agree = () => popup.getByRole('button', { name: 'אני מסכים/ה' }).click()

  await test.step('1. Open the popup for the first time and agree to the data notice: the Task Hub sign-in form is shown', async () => {
    await registerStudent(request, EMAIL, PASSWORD) // pre-condition: a registered student
    popup = await openPopup()
    await expect(notice()).toBeVisible()
    await expect(form()).toBeHidden()
    await agree()
    await expect(notice()).toBeHidden()
    await expect(form()).toBeVisible()
    await expect(form().getByText('התחברות ל-Task Hub')).toBeVisible()
    await expect(email()).toBeVisible()
    await expect(password()).toHaveAttribute('type', 'password')
    await expect(popup.getByRole('link', { name: 'שכחתי סיסמה' })).toBeVisible()
    await expect(account()).toBeHidden()
  })

  await test.step('2. "שכחתי סיסמה" opens the dashboard\'s "איפוס סיסמה" page in a new tab', async () => {
    const [tab] = await Promise.all([context.waitForEvent('page'), popup.getByRole('link', { name: 'שכחתי סיסמה' }).click()])
    await expect(tab).toHaveURL(`${DASHBOARD_URL}/forgot-password`)
    // The browser is Hebrew (he-IL), and since #139 the dashboard follows the browser's language.
    await expect(tab.getByRole('heading', { name: 'איפוס סיסמה' })).toBeVisible()
    await tab.close()
  })

  await test.step('3. Click "התחבר/י" with empty fields: asked to fill in both', async () => {
    await signInButton().click()
    await expect(error()).toHaveText('יש למלא אימייל וסיסמה.')
  })

  await test.step('4. A wrong password: "האימייל או הסיסמה שגויים.", and the password box is emptied', async () => {
    await email().fill(EMAIL)
    await password().fill('Wrong-Password-9')
    await signInButton().click()
    await expect(error()).toHaveText('האימייל או הסיסמה שגויים.')
    await expect(password()).toHaveValue('')
    await expect(account()).toBeHidden()
  })

  await test.step('5. The right password: "מחובר/ת ל-Task Hub" with the email, and the form is gone', async () => {
    await password().fill(PASSWORD)
    await signInButton().click()
    await expect(account()).toBeVisible()
    await expect(account()).toContainText('מחובר/ת ל-Task Hub')
    await expect(popup.locator('#accountEmail')).toHaveText(EMAIL)
    await expect(form()).toBeHidden()
    await expect(error()).toHaveText('')
  })

  await test.step('6. The password is not kept anywhere in the extension storage', async () => {
    const stored = await worker.evaluate(async () => JSON.stringify(await chrome.storage.local.get(null)))
    expect(stored).not.toContain(PASSWORD)
  })

  await test.step('7. Close the popup and open it again: still signed in', async () => {
    await popup.close()
    popup = await openPopup()
    await expect(account()).toBeVisible()
    await expect(popup.locator('#accountEmail')).toHaveText(EMAIL)
    await expect(form()).toBeHidden()
  })

  await test.step('8. Click "התנתק/י": the data notice is back, for the next student', async () => {
    await popup.getByRole('button', { name: 'התנתק/י' }).click()
    await expect(notice()).toBeVisible()
    await expect(account()).toBeHidden()
  })

  await test.step('9. Open the popup again and agree: still signed out', async () => {
    await popup.close()
    popup = await openPopup()
    await agree()
    await expect(form()).toBeVisible()
    await expect(account()).toBeHidden()
  })
})
