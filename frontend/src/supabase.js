import { createClient } from '@supabase/supabase-js'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './config'

// The link in the password reset email opens the dashboard with "#access_token=...&type=recovery" in the
// address. supabase-js removes that from the address once it has started the recovery session, so it is
// remembered here, before the client is created. The reset page uses it to show the new-password form
// only to someone who really came from that link (US 1.1.3).
export const OPENED_FROM_RECOVERY_LINK = typeof window !== 'undefined' && /[#&]type=recovery(&|$)/.test(window.location.hash)

// Used only for signing in. Task data comes from our FastAPI backend, never straight
// from the database. supabase-js keeps the session in localStorage and refreshes it.
export const supabase = createClient(SUPABASE_URL || 'http://localhost', SUPABASE_ANON_KEY || 'missing-key')

export async function getAccessToken() {
  const { data } = await supabase.auth.getSession()
  return data.session?.access_token ?? null
}
