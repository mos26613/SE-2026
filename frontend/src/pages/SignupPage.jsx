import { useState } from 'react'
import { Link } from 'react-router-dom'
import { PASSWORD_RULES, emailProblem, passwordProblem, signUp } from '../api'
import PasswordInput from '../components/PasswordInput'
import LanguageToggle from '../components/LanguageToggle'
import { useT } from '../i18n'

// US 1.1.5 (AB#580): a new student creates an account from the dashboard. The endpoint is
// POST /api/auth/signup (US 1.1.1); Supabase then emails a link to confirm the address, and the
// student signs in on the sign-in page after clicking it. The browser checks the email and the
// password with the same rules as the server, so most mistakes are shown before anything is sent.
export default function SignupPage() {
  const t = useT()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null) // { message, email } once the account was created

  async function handleSubmit(event) {
    event.preventDefault()
    const problem = emailProblem(email) || passwordProblem(password) ||
      (password !== confirm ? t('The two passwords do not match.') : '')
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
        <LanguageToggle className="page-lang" />
        <h1>{t('Confirm your email')}</h1>
        <p role="status">
          {t('We sent a confirmation link to')} <strong dir="ltr">{done.email}</strong>. {t('Click it, then sign in.')}
        </p>
        <p className="hint">{t('No email? Check the spam folder. The link can be used once.')}</p>
        <Link to="/login">{t('Back to sign in')}</Link>
      </main>
    )
  }

  return (
    <main className="login">
      <LanguageToggle className="page-lang" />
      <h1>{t('Create account')}</h1>
      <form onSubmit={handleSubmit} noValidate>
        <label>
          {t('Email')}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        <PasswordInput label={t('Password')} value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="new-password" />
        <PasswordInput label={t('Repeat password')} value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
        <small>{t(PASSWORD_RULES)}</small>
        {error && <p role="alert" className="error-text">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? t('Creating account…') : t('Create account')}</button>
        <Link to="/login">{t('Already have an account? Sign in')}</Link>
      </form>
    </main>
  )
}
