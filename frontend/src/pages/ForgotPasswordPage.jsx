import { useState } from 'react'
import { Link } from 'react-router-dom'
import { requestPasswordReset } from '../api'

// US 1.1.3 (AB#189): ask for a password reset email. The answer is the same for every address,
// so this page never tells whether an account exists.
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setMessage('')
    try {
      setMessage(await requestPasswordReset(email))
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  return (
    <main className="login">
      <h1>Reset your password</h1>
      <p>Enter your email and we will send you a link to choose a new password.</p>
      <form onSubmit={handleSubmit}>
        <label>
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        {error && <p role="alert" className="error-text">{error}</p>}
        {message && <p role="status">{message}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send reset link'}</button>
        <Link to="/login">Back to sign in</Link>
      </form>
    </main>
  )
}
