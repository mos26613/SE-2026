// Sign-in for the system tests. The dashboard signs in with Supabase Auth; the run has no Supabase
// project, so this answers Supabase Auth's two calls (sign in, sign out) for the test student.
// Everything after sign-in (the dashboard, the backend, the data) is the real thing.
import { expect } from '@playwright/test'
import { AUTH_URL } from './env.js'

export const STUDENT = {
  id: '00000000-0000-0000-0000-000000000001', // the backend's dev-mode student (backend/app/auth.py)
  email: 'student.e2e@example.com',
  password: 'e2e-Password-1',
}

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')

function accessToken() {
  const now = Math.floor(Date.now() / 1000)
  return [
    base64url({ alg: 'HS256', typ: 'JWT' }),
    base64url({ sub: STUDENT.id, email: STUDENT.email, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600 }),
    'e2e-signature',
  ].join('.')
}

async function fakeSupabaseAuth(page) {
  await page.route(`${AUTH_URL}/auth/v1/**`, async (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/token')) {
      const { email, password } = route.request().postDataJSON() ?? {}
      if (email !== STUDENT.email || password !== STUDENT.password) {
        return route.fulfill({ status: 400, json: { code: 'invalid_credentials', message: 'Invalid login credentials' } })
      }
      const now = Math.floor(Date.now() / 1000)
      return route.fulfill({
        json: {
          access_token: accessToken(),
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: now + 3600,
          refresh_token: 'e2e-refresh-token',
          user: { id: STUDENT.id, aud: 'authenticated', role: 'authenticated', email: STUDENT.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() },
        },
      })
    }
    if (url.pathname.endsWith('/logout')) return route.fulfill({ status: 204 })
    return route.fulfill({ status: 404, json: { message: 'not faked in the system tests' } })
  })
}

/** Signs in through the real login page and waits for the dashboard with the student's tasks. */
export async function signIn(page) {
  await fakeSupabaseAuth(page)
  await page.goto('/login')
  await page.getByLabel('Email').fill(STUDENT.email)
  await page.getByLabel('Password').fill(STUDENT.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'My tasks' })).toBeVisible()
}
