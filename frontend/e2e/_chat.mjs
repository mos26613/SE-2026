import { chromium } from 'playwright'
import { fakeSupabaseAuth, STUDENT } from './auth.js'
import { syncBody } from './test-data.js'
const out = process.argv[2]; const base = 'http://127.0.0.1:5199'
const body = syncBody(); body.tasks.push({ moodle_id: 'e2e-200', title: 'הגשת תרגיל עיוני 4 Submission box for theoretical assignment 4', course_name: '151131.2.5787 - קומפיילרים ומתרגמים', moodle_course_id: 9300, due_date: new Date(Date.now()+4*864e5).toISOString(), description: 'x', moodle_url: 'https://moodle.jct.ac.il/mod/assign/view.php?id=200' })
await fetch('http://127.0.0.1:8765/api/tasks/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const browser = await chromium.launch()
for (const [tag, opts] of [['desktop', { viewport: { width: 1280, height: 900 } }], ['dark', { viewport: { width: 1280, height: 900 }, colorScheme: 'dark' }]]) {
  const ctx = await browser.newContext({ ...opts, locale: 'en-GB', timezoneId: 'Asia/Jerusalem' })
  const page = await ctx.newPage(); page.setDefaultTimeout(8000)
  await fakeSupabaseAuth(page)
  await page.goto(base + '/login')
  await page.getByLabel('Email').fill(STUDENT.email); await page.getByLabel('Password').fill(STUDENT.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByRole('heading', { name: 'My tasks' }).waitFor(); await page.waitForTimeout(600)
  await page.getByRole('region', { name: 'Tasks' }).screenshot({ path: `${out}/${tag}-cards.png` })
  await page.getByRole('button', { name: 'Open the study assistant' }).click()
  await page.getByRole('button', { name: /due this week/i }).first().click().catch(() => {})
  await page.waitForTimeout(1200)
  await page.screenshot({ path: `${out}/${tag}-chat.png`, clip: { x: 860, y: 300, width: 420, height: 600 } })
  await ctx.close()
}
await browser.close()
