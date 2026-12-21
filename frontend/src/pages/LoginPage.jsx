import { useState } from 'react'
import { Link } from 'react-router-dom'
import { SUPABASE_ANON_KEY, SUPABASE_URL } from '../config'
import { supabase } from '../supabase'
import PasswordInput from '../components/PasswordInput'
import LanguageToggle from '../components/LanguageToggle'
import { useT } from '../i18n'

// PLACEHOLDER until User Story 1.1.2 (AB#188, student sign-in). Just enough to get a
// Supabase session so the dashboard can call the API. Password reset (US 1.1.3) starts from the
// "Forgot password?" link, and a new student creates an account from "Create account" (US 1.1.5).
export default function LoginPage() {
  const t = useT()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password })
    if (signInError) {
      // Only a real "invalid credentials" answer means a wrong password. Anything else
      // (server unreachable, bad URL or key) is shown as it is, so it can be fixed.
      const badCredentials = signInError.code === 'invalid_credentials' || /invalid login credentials/i.test(signInError.message)
      setError(badCredentials ? t('Wrong email or password.') : t('Could not sign in: {reason}', { reason: signInError.message }))
    }
    setBusy(false)
    // On success, App sees the new session and opens the dashboard.
  }

  return (
    <main className="login">
      <LanguageToggle className="page-lang" />
      <h1>{t('Smart Student Task Hub')}</h1>
      {(!SUPABASE_URL || !SUPABASE_ANON_KEY) && (
        <p role="alert" className="error-text">
          {t('Sign-in is not configured: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in the root .env, then restart npm run dev.')}
        </p>
      )}
      <form onSubmit={handleSubmit}>
        <label>
          {t('Email')}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        <PasswordInput label={t('Password')} value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
        {error && <p role="alert" className="error-text">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? t('Signing in…') : t('Sign in')}</button>
        <Link to="/forgot-password">{t('Forgot password?')}</Link>
        <Link to="/signup">{t('Create account')}</Link>
      </form>
    </main>
  )
}
