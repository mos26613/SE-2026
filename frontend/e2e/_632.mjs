import { chromium } from 'playwright'
import { fakeSupabaseAuth, STUDENT } from './auth.js'
import { syncBody } from './test-data.js'
const out = process.argv[2]; const base = 'http://127.0.0.1:5199'
await fetch('http://127.0.0.1:8765/api/tasks/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(syncBody()) })
const browser = await chromium.launch()
for (const [tag, o] of [['desktop', { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 }], ['mobile', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }]]) {
  const ctx = await browser.newContext({ ...o, locale: 'en-GB', timezoneId: 'Asia/Jerusalem', colorScheme: 'light' })
  const page = await ctx.newPage(); page.setDefaultTimeout(8000)
  await fakeSupabaseAuth(page)
  await page.goto(base + '/login')
  await page.getByLabel('Email').fill(STUDENT.email); await page.getByLabel('Password').fill(STUDENT.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('heading', { name: 'My tasks' }).waitFor(); await page.waitForTimeout(700)
  for (const lang of ['en', 'he']) {
    if (lang === 'he') { await page.evaluate(() => localStorage.setItem('taskhub.language', 'he')); await page.reload(); await page.waitForTimeout(1200) }
    const card = page.locator('article').filter({ hasText: 'Data Structures - Exercise 5' }).first()
    await card.scrollIntoViewIfNeeded()
    const box = await card.boundingBox(); const y = Math.max(0, box.y - 30)
    const clip = { x: 0, y, width: o.viewport.width, height: Math.min(box.height + 90, o.viewport.height) }
    await page.screenshot({ path: `${out}/632-${tag}-${lang}.png`, clip })
    if (tag === 'desktop') {
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark')); await page.waitForTimeout(200)
      await page.screenshot({ path: `${out}/632-${tag}-${lang}-dark.png`, clip })
      await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))
    }
  }
  await ctx.close()
}
await browser.close()
