import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { PASSWORD_RULES, confirmPasswordReset } from '../api'
import { supabase } from '../supabase'

const EXPIRED = 'This reset link is invalid or has expired.'

// The link in the reset email opens this page. supabase-js reads the recovery token from the
// address and starts a short "recovery session"; we send that token to our API together with the
// new password (US 1.1.3, AB#189). The API changes the password and signs every device out.
export default function ResetPasswordPage() {
  const [token, setToken] = useState(undefined) // undefined = still checking, null = no valid link
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    // An expired or used link comes back as #error_code=otp_expired in the address.
    if (/error_code=|error=/.test(window.location.hash)) {
      setToken(null)
      return undefined
    }
    supabase.auth.getSession().then(({ data }) => setToken(data.session?.access_token ?? null))
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY' && session) setToken(session.access_token)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    if (password !== confirm) {
      setError('The two passwords do not match.')
      return
    }
    setBusy(true)
    try {
      await confirmPasswordReset(token, password)
      // The server already revoked every session; drop the one kept in this browser too.
      await supabase.auth.signOut({ scope: 'local' })
      setDone(true)
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  if (token === undefined) return null

  if (done) {
    return (
      <main className="login">
        <h1>Password changed</h1>
        <p role="status">Your password was changed and you were signed out on all devices.</p>
        <Link to="/login">Sign in with your new password</Link>
      </main>
    )
  }

  if (token === null) {
    return (
      <main className="login">
        <h1>Reset your password</h1>
        <p role="alert" className="error-text">{EXPIRED} Please request a new one.</p>
        <Link to="/forgot-password">Request a new link</Link>
      </main>
    )
  }

  return (
    <main className="login">
      <h1>Choose a new password</h1>
      <form onSubmit={handleSubmit}>
        <label>
          New password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
        </label>
        <label>
          Repeat new password
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
        </label>
        <small>{PASSWORD_RULES}</small>
        {error && <p role="alert" className="error-text">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Change password'}</button>
      </form>
    </main>
  )
}
