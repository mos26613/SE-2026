import { AuthClient } from '@supabase/auth-js'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './config'

// The link in the password reset email opens the dashboard with "#access_token=...&type=recovery" in the
// address. supabase-js removes that from the address once it has started the recovery session, so it is
// remembered here, before the client is created. The reset page uses it to show the new-password form
// only to someone who really came from that link (US 1.1.3).
export const OPENED_FROM_RECOVERY_LINK = typeof window !== 'undefined' && /[#&]type=recovery(&|$)/.test(window.location.hash)

// Used only for signing in. Task data comes from our FastAPI backend, never straight from the
// database, so the browser needs only Supabase Auth: `supabase.auth` is the same client that
// createClient() from @supabase/supabase-js builds, with the same settings, without the database,
// storage, realtime and functions clients it also brings (32 KB gzipped on every page load,
// US 4.1.2, AB#20). The session is kept in localStorage under the same key as before, so students
// who are signed in stay signed in.
const url = new URL(SUPABASE_URL || 'http://localhost')
const key = SUPABASE_ANON_KEY || 'missing-key'

export const AUTH_SETTINGS = {
  url: new URL('auth/v1', url.href.endsWith('/') ? url.href : `${url.href}/`).href,
  headers: { Authorization: `Bearer ${key}`, apikey: key },
  storageKey: `sb-${url.hostname.split('.')[0]}-auth-token`,
  autoRefreshToken: true,
  persistSession: true,
  detectSessionInUrl: true,
  flowType: 'implicit',
}

export const supabase = { auth: new AuthClient(AUTH_SETTINGS) }

export async function getAccessToken() {
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token ?? null
}
