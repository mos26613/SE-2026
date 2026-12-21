// Sign-in for the system tests. The dashboard talks to Supabase Auth itself only to sign in, sign
// out, and read the session that a password reset email link opens. The run has no Supabase project,
// so this file answers those calls. Every system test uses it: add here what a new test needs.
//
// Sign-up (US 1.1.5) and "forgot password" (US 1.1.3) do NOT go to Supabase from the browser: the
// dashboard sends them to our backend (POST /api/auth/signup, /api/auth/reset-password-request,
// /api/auth/reset-password-confirm), which in the test run is in dev mode and keeps the accounts in
// memory. So those flows run through the real backend, and only these helpers are needed:
//   - addAccount(email, password): after a test signs up a new student, lets them sign in here.
//   - openPasswordResetLink(page): opens the reset page the way the link in the email does.
//   - resetLinkFor(request, email): the real reset token the backend made for `email` (dev mode keeps
//     it instead of emailing it). Pass it to openPasswordResetLink() to test the whole reset.
// A sign-in with an address that is not one of the accounts here is checked by the real backend
// (POST /api/auth/login, dev mode), so a student who signed up or reset their password through the
// backend signs in with the password the backend has, and the old one is refused.
// Any other Supabase Auth call fails with a 404 that names it, so a missing piece shows at once.
import { expect } from '@playwright/test'
import { API_URL, AUTH_URL } from './env.js'

export const STUDENT = {
  id: '00000000-0000-0000-0000-000000000001', // the backend's dev-mode student (backend/app/auth.py)
  email: 'student.e2e@example.com',
  password: 'e2e-Password-1',
}

// The accounts the fake sign-in accepts: the test student, and any a test adds with addAccount().
// Every account is the backend's one dev-mode student, so they all see the same tasks.
const accounts = new Map([[STUDENT.email, STUDENT.password]])

// Real reset tokens from the backend (resetLinkFor) -> the email they belong to, for /auth/v1/user.
const recoveryTokens = new Map()

/** Does the real backend accept this email and password? (POST /api/auth/login, dev mode.) */
async function backendAccepts(email, password) {
  const response = await fetch(`${API_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  return response.ok
}

/** Lets `email` / `password` sign in through the login page (for a test that signed up a new student). */
export function addAccount(email, password) {
  accounts.set(email.trim().toLowerCase(), password)
}

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')

function user(email) {
  return { id: STUDENT.id, aud: 'authenticated', role: 'authenticated', email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() }
}

function accessToken(email) {
  const now = Math.floor(Date.now() / 1000)
  return [
    base64url({ alg: 'HS256', typ: 'JWT' }),
    base64url({ sub: STUDENT.id, email, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600 }),
    'e2e-signature',
  ].join('.')
}

function emailFromToken(authorization = '') {
  try {
    return JSON.parse(Buffer.from(authorization.replace(/^Bearer /, '').split('.')[1], 'base64url')).email
  } catch {
    return null
  }
}

/** Answers Supabase Auth for this page. signIn() and openPasswordResetLink() call it; call it yourself before page.goto() otherwise. */
export async function fakeSupabaseAuth(page) {
  await page.route(`${AUTH_URL}/auth/v1/**`, async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace(/^\/auth\/v1/, '')

    // Sign in with email and password (the login page).
    if (path === '/token') {
      const { email = '', password } = request.postDataJSON() ?? {}
      const address = email.trim().toLowerCase()
      const accepted = accounts.has(address) ? accounts.get(address) === password : await backendAccepts(address, password)
      if (!accepted) {
        return route.fulfill({ status: 400, json: { code: 'invalid_credentials', message: 'Invalid login credentials' } })
      }
      const now = Math.floor(Date.now() / 1000)
      return route.fulfill({
        json: { access_token: accessToken(address), token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, refresh_token: 'e2e-refresh-token', user: user(address) },
      })
    }
    // Who the session belongs to: supabase-js asks this when a reset link opens the page.
    if (path === '/user' && request.method() === 'GET') {
      const token = (request.headers().authorization ?? '').replace(/^Bearer /, '')
      const email = recoveryTokens.get(token) ?? emailFromToken(request.headers().authorization)
      return email ? route.fulfill({ json: user(email) }) : route.fulfill({ status: 401, json: { message: 'invalid token' } })
    }
    if (path === '/logout') return route.fulfill({ status: 204 })
    return route.fulfill({ status: 404, json: { message: `Supabase Auth ${request.method()} ${path} is not faked in frontend/e2e/auth.js` } })
  })
}

/** Signs in through the real login page and waits for the dashboard. */
export async function signIn(page, { email = STUDENT.email, password = STUDENT.password } = {}) {
  await fakeSupabaseAuth(page)
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'My tasks' })).toBeVisible()
}

/**
 * Opens /reset-password the way the link in the reset email does (#access_token=...&type=recovery),
 * for `email`. The page then shows the new-password form; the new password goes to the real backend.
 * Pass `token` from resetLinkFor() for the real link; without it the backend refuses the change.
 */
export async function openPasswordResetLink(page, email = STUDENT.email, token = null) {
  await fakeSupabaseAuth(page)
  if (token) recoveryTokens.set(token, email.trim().toLowerCase())
  const hash = new URLSearchParams({
    access_token: token ?? accessToken(email.trim().toLowerCase()),
    expires_in: '3600',
    expires_at: String(Math.floor(Date.now() / 1000) + 3600),
    refresh_token: 'e2e-refresh-token',
    token_type: 'bearer',
    type: 'recovery',
  })
  await page.goto(`/reset-password#${hash}`)
}

/**
 * The reset token the backend made for `email` after "Send reset link": the one the email would carry.
 * Dev mode sends no email and keeps it (GET /api/auth/dev/reset-link, which does not exist outside dev mode).
 */
export async function resetLinkFor(request, email) {
  const response = await request.get(`${API_URL}/api/auth/dev/reset-link`, { params: { email } })
  expect(response.ok(), `no reset link for ${email}`).toBeTruthy()
  return (await response.json()).access_token
}

/** Registers a new student in the real backend (POST /api/auth/signup), as the sign-up page does. */
export async function registerStudent(request, email, password) {
  const response = await request.post(`${API_URL}/api/auth/signup`, { data: { email, password } })
  expect(response.status(), await response.text()).toBe(201)
}

