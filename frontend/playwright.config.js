// System tests (Sprint 4): Playwright drives a real Chromium against the real dashboard (Vite) and the
// real FastAPI backend, started here for the run. See docs/testing/system-tests.md.
//
// Run every system test with one command, from frontend/:   npm run test:e2e
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, devices } from '@playwright/test'
import { API_URL, AUTH_URL, DASHBOARD_URL, API_PORT, DASHBOARD_PORT } from './e2e/env.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const backendDir = path.resolve(here, '../backend')

// The backend's Python: E2E_PYTHON if set, else backend's venv (Windows or Linux/macOS), else `python`.
function backendPython() {
  if (process.env.E2E_PYTHON) return process.env.E2E_PYTHON
  const venv = process.platform === 'win32' ? 'venv/Scripts/python.exe' : 'venv/bin/python'
  return existsSync(path.join(backendDir, venv)) ? path.join(backendDir, venv) : 'python'
}

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.js', // not *.test.js, so Vitest (npm test) never picks these up
  globalSetup: './e2e/global-setup.js',
  // One backend with one in-memory store for the whole run: the tests run one after the other.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 5_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report', open: 'never' }],
    ['junit', { outputFile: 'test-results/system-tests.xml' }],
  ],
  use: {
    baseURL: DASHBOARD_URL,
    locale: 'en-GB',
    timezoneId: 'Asia/Jerusalem',
    screenshot: 'on', // every test leaves a screenshot of its last screen in the report
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // The real API in dev mode: no SUPABASE_URL means the in-memory store, and no GEMINI_API_KEY
      // means no AI at all. Empty values here win over the root .env, so your real keys are never used.
      command: `"${backendPython()}" -m uvicorn app.main:app --host 127.0.0.1 --port ${API_PORT}`,
      cwd: backendDir,
      url: `${API_URL}/health`,
      reuseExistingServer: false, // always a fresh, empty store
      timeout: 60_000,
      env: {
        SUPABASE_URL: '',
        SUPABASE_KEY: '',
        GEMINI_API_KEY: '',
        CORS_ORIGINS: DASHBOARD_URL,
        LOG_LEVEL: 'WARNING',
        // Every test signs up and signs in from the same address (127.0.0.1), one after the other. The
        // real limits (3 sign-ups and 5 sign-ins a minute, US 1.1.5 and task 1.1.2.5) would refuse the 4th
        // sign-up of the run, so the run allows more. The limits themselves are tested in test_rate_limit.py.
        SIGNUP_RATE_LIMIT_IP_PER_MINUTE: '100',
        LOGIN_RATE_LIMIT_IP_PER_MINUTE: '100',
      },
    },
    {
      // The real dashboard. VITE_* set here win over the root .env.
      command: `npx vite --port ${DASHBOARD_PORT} --strictPort --host 127.0.0.1`,
      url: DASHBOARD_URL,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        VITE_API_URL: API_URL,
        VITE_SUPABASE_URL: AUTH_URL,
        VITE_SUPABASE_ANON_KEY: 'e2e-anon-key',
      },
    },
  ],
})
