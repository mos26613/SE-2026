import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { emailProblem, passwordProblem, signUp } from '../api'
import PasswordInput from '../components/PasswordInput'
import LanguageToggle from '../components/LanguageToggle'
import { useT } from '../i18n'
import '../lazyPages.css'

// US 1.1.5 (AB#580): a new student creates an account from the dashboard. The endpoint is
// POST /api/auth/signup (US 1.1.1); Supabase then emails a link to confirm the address, and the
// student signs in on the sign-in page after clicking it. The browser checks the email and the
// password with the same rules as the server, so most mistakes are shown before anything is sent.
//
// The form opens step by step, and every check is shown next to its field while typing (review of
// PR #116, Bug AB#605): a valid email opens the password; a password that meets every rule (a list
// that ticks as the student types) opens "Repeat password"; matching passwords enable
// "Create account". Each field has at most one message at a time, worked out from what is in the
// fields now, so an old message never stays behind. The alert under the form is only for the
// server's answer (email already registered, too many attempts, no connection).
export default function SignupPage() {
  const t = useT()
  const ids = { email: useId(), password: useId(), confirm: useId() }
  const [email, setEmail] = useState('')
  const [emailLeft, setEmailLeft] = useState(false) // the student left the email box once
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [serverError, setServerError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null) // { message, email } once the account was created

  // Everything below comes from the fields as they are now: nothing is left over from an earlier try.
  const emailOk = emailProblem(email) === ''
  const rules = passwordRules(password)
  const passwordOk = emailOk && passwordProblem(password) === ''
  const matches = passwordOk && confirm === password
  // One message per field, or none.
  const emailMessage = !emailOk && email !== '' && (emailLeft || email.includes('@')) ? emailProblem(email) : ''
  const passwordMessage = !emailOk
    ? t('Enter a valid email first.')
    : rules.every((r) => r.ok) && !passwordOk && password !== '' ? passwordProblem(password) : '' // too long
  const confirmMessage = !passwordOk
    ? t('First choose a password that meets every rule.')
    : confirm === '' ? '' : matches ? t('The passwords match.') : t('The two passwords do not match.')

  function change(setter) {
    return (event) => {
      setter(event.target.value)
      setServerError('') // the server's answer was about the old values
    }
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (!matches || busy) return
    setBusy(true)
    try {
      setDone(await signUp(email, password))
    } catch (err) {
      setServerError(err.message)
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
      <form onSubmit={handleSubmit} noValidate className="signup-form">
        <div className="field">
          <label>
            {t('Email')}
            <input
              type="email"
              value={email}
              onChange={change(setEmail)}
              onBlur={() => setEmailLeft(true)}
              required
              autoComplete="email"
              aria-invalid={emailMessage ? true : undefined}
              aria-describedby={emailMessage ? ids.email : undefined}
            />
          </label>
          {emailMessage && <p id={ids.email} className="field-message error-text">{emailMessage}</p>}
        </div>

        <div className="field">
          <PasswordInput
            label={t('Password')}
            value={password}
            onChange={change(setPassword)}
            disabled={!emailOk}
            required
            autoComplete="new-password"
            aria-describedby={ids.password}
          />
          <div id={ids.password}>
            {passwordMessage && <p className={`field-message ${emailOk ? 'error-text' : 'hint'}`}>{passwordMessage}</p>}
            {emailOk && (
              <ul className="password-rules" aria-label={t('Password rules')}>
                {rules.map((rule) => (
                  <li key={rule.text} className={rule.ok ? 'ok' : ''}>
                    <span aria-hidden="true">{rule.ok ? '✓' : '○'}</span> {t(rule.text)}
                    <span className="visually-hidden">{rule.ok ? t('(done)') : t('(missing)')}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="field">
          <PasswordInput
            label={t('Repeat password')}
            value={confirm}
            onChange={change(setConfirm)}
            disabled={!passwordOk}
            required
            autoComplete="new-password"
            aria-invalid={passwordOk && confirm !== '' && !matches ? true : undefined}
            aria-describedby={confirmMessage ? ids.confirm : undefined}
          />
          {confirmMessage && (
            <p id={ids.confirm} className={`field-message ${!passwordOk ? 'hint' : matches ? 'ok-text' : 'error-text'}`}>
              {confirmMessage}
            </p>
          )}
        </div>

        {serverError && <p role="alert" className="error-text">{serverError}</p>}
        <button type="submit" disabled={!matches || busy}>{busy ? t('Creating account…') : t('Create account')}</button>
        <Link to="/login">{t('Already have an account? Sign in')}</Link>
      </form>
    </main>
  )
}

/** The password rules as a checklist: the same rules as PASSWORD_RULES and the server (routers/auth.py). */
function passwordRules(password) {
  return [
    { text: 'At least 8 characters', ok: password.length >= 8 },
    { text: 'An uppercase letter (A-Z)', ok: /[A-Z]/.test(password) },
    { text: 'A digit (0-9)', ok: /\d/.test(password) },
  ]
}
