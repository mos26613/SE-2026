import { useState } from 'react'
import { Link } from 'react-router-dom'
import { requestPasswordReset } from '../api'
import LanguageToggle from '../components/LanguageToggle'
import { t, useT } from '../i18n'

// US 1.1.3 (AB#189): ask for a password reset email. The answer is the same for every address,
// so this page never tells whether an account exists.
export default function ForgotPasswordPage() {
  useT()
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
      setMessage(t(await requestPasswordReset(email))) // the server's message, in Hebrew too (Bug AB#626)
    } catch (err) {
      setError(err.message)
    }
    setBusy(false)
  }

  return (
    <main className="login">
      <LanguageToggle className="page-lang" />
      <h1>{t('Reset your password')}</h1>
      <p>{t('Enter your email and we will send you a link to choose a new password.')}</p>
      <form onSubmit={handleSubmit}>
        <label>
          {t('Email')}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        {error && <p role="alert" className="error-text">{error}</p>}
        {message && <p role="status">{message}</p>}
        <button type="submit" disabled={busy}>{busy ? t('Sending…') : t('Send reset link')}</button>
        <Link to="/login">{t('Back to sign in')}</Link>
      </form>
    </main>
  )
}
