// The .env.example placeholders must count as "not configured" instead of crashing the app.
import { AuthClient } from '@supabase/auth-js'
import { describe, expect, it, vi } from 'vitest'
import { configured, supabaseUrl } from '../config'

describe('config', () => {
  it('accepts a real Supabase URL and key', () => {
    expect(supabaseUrl('https://abc.supabase.co')).toBe('https://abc.supabase.co')
    expect(configured('eyJhbGciOi.example')).toBe('eyJhbGciOi.example')
  })

  it('treats empty values and the .env.example placeholders as not set', () => {
    expect(supabaseUrl('')).toBe('')
    expect(supabaseUrl(undefined)).toBe('')
    expect(supabaseUrl('your-supabase-url-here')).toBe('')
    expect(configured('your-supabase-key-here')).toBe('')
  })

  it('treats a URL without http(s) as not set', () => {
    expect(supabaseUrl('abc.supabase.co')).toBe('')
  })

  it('never passes a value to the auth client that makes it throw', () => {
    for (const value of ['', 'your-supabase-url-here', 'abc.supabase.co']) {
      const url = new URL(supabaseUrl(value) || 'http://localhost')
      expect(() => new AuthClient({ url: new URL('auth/v1', `${url.href}`).href, autoRefreshToken: false })).not.toThrow()
    }
  })
})

// US 4.1.2: the browser loads only Supabase Auth, set up the way createClient() from supabase-js set
// it up, so requests and the saved session are the same as before.
describe('supabase auth client', () => {
  it('uses the project auth URL, the anon key and the session key supabase-js used', async () => {
    const { AUTH_SETTINGS, supabase } = await import('../supabase')
    expect(AUTH_SETTINGS).toEqual({
      url: 'http://supabase.test/auth/v1',
      headers: { Authorization: 'Bearer test-anon-key', apikey: 'test-anon-key' },
      storageKey: 'sb-supabase-auth-token', // `sb-<first part of the host>-auth-token`, as in supabase-js
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
      flowType: 'implicit',
    })
    for (const method of ['getSession', 'onAuthStateChange', 'signInWithPassword', 'signOut']) {
      expect(typeof supabase.auth[method]).toBe('function')
    }
  })

  it('signs in with the same request as before', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }))
    const auth = new AuthClient({ url: 'http://supabase.test/auth/v1', headers: { apikey: 'k', Authorization: 'Bearer k' }, fetch, autoRefreshToken: false, persistSession: false })
    await auth.signInWithPassword({ email: 'a@example.test', password: 'pw' })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('http://supabase.test/auth/v1/token?grant_type=password')
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('apikey')).toBe('k')
    expect(JSON.parse(init.body)).toMatchObject({ email: 'a@example.test', password: 'pw' })
  })
})
