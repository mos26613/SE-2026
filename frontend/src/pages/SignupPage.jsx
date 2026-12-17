import { useState } from 'react'
import { Link } from 'react-router-dom'
import { PASSWORD_RULES, emailProblem, passwordProblem, signUp } from '../api'

// US 1.1.5 (AB#580): a new student creates an account from the dashboard. The endpoint is
// POST /api/auth/signup (US 1.1.1); Supabase then emails a link to confirm the address, and the
// student signs in on the sign-in page after clicking it. The browser checks the email and the
// password with the same rules as the server, so most mistakes are shown before anything is sent.
export default function SignupPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null) // { message, email } once the account was created

  async function handleSubmit(event) {
    event.preventDefault()
    const problem = emailProblem(email) || passwordProblem(password) ||
      (password !== confirm ? 'The two passwords do not match.' : '')
    setError(problem)
    if (problem) return
    setBusy(true)
    try {
      setDone(await signUp(email, password))
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  if (done) {
    return (
      <main className="login">
        <h1>Confirm your email</h1>
        <p role="status">
          We sent a confirmation link to <strong dir="ltr">{done.email}</strong>. Click it, then sign in.
        </p>
        <p className="hint">No email? Check the spam folder. The link can be used once.</p>
        <Link to="/login">Back to sign in</Link>
      </main>
    )
  }

  return (
    <main className="login">
      <h1>Create account</h1>
      <form onSubmit={handleSubmit} noValidate>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
        </label>
        <label>
          Repeat password
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
        </label>
        {/* The rule is shown once: as a hint, or as the error when the password breaks it (Bug 605). */}
        {error !== PASSWORD_RULES && <small>{PASSWORD_RULES}</small>}
        {error && <p role="alert" className="error-text">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
        <Link to="/login">Already have an account? Sign in</Link>
      </form>
    </main>
  )
}
