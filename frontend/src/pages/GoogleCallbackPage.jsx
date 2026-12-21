import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { finishGoogleConnect } from '../api'
import LanguageToggle from '../components/LanguageToggle'
import { t, useT } from '../i18n'

/**
 * Where Google sends the browser back after the consent screen (User Story 4.4.1, AB#31):
 * /google/callback?code=...&state=...  or  ?error=access_denied when the student cancelled.
 *
 * - The code is removed from the address bar at once, so it does not stay in the history.
 * - It is sent to the backend only once, even when React runs the effect twice (dev mode):
 *   a code works one time, and a second try would show an error after a success.
 * - The backend checks that the state was made for this student in the last 10 minutes.
 * Then the student goes back to /google with a message.
 */
export default function GoogleCallbackPage({ token, location = window.location, history = window.history }) {
  useT()
  const navigate = useNavigate()
  const started = useRef(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (started.current) return
    started.current = true

    const params = new URLSearchParams(location.search)
    const code = params.get('code')
    const state = params.get('state')
    const googleError = params.get('error')
    history.replaceState(null, '', location.pathname) // drop code and state from the address bar

    if (googleError) {
      navigate('/google', {
        replace: true,
        state: { notice: googleError === 'access_denied' ? t('You cancelled the connection. Nothing was connected.') : t('Google did not connect your account. Please try again.') },
      })
      return
    }
    if (!token) {
      setError(t('Please sign in, then click Connect Google Calendar again.'))
      return
    }
    if (!code || !state) {
      setError(t('This page was opened without an answer from Google. Please click Connect Google Calendar again.'))
      return
    }

    finishGoogleConnect(token, code, state)
      .then((google) =>
        navigate('/google', {
          replace: true,
          state: { notice: google.google_email ? t('Connected as {email}.', { email: google.google_email }) : t('Connected.') },
        }),
      )
      .catch((err) => setError(err.message))
  }, [token, location, history, navigate])

  return (
    <div className="dashboard google-page">
      <LanguageToggle className="page-lang" />
      <header className="dashboard-header">
        <h1>{t('Google Calendar')}</h1>
      </header>
      <main>
        {error ? (
          <div className="status error" role="alert">
            <p>{error}</p>
            <p>{token ? <Link to="/google">{t('Back to Google Calendar')}</Link> : <Link to="/login">{t('Sign in')}</Link>}</p>
          </div>
        ) : (
          <p className="status" role="status">{t('Connecting your Google account…')}</p>
        )}
      </main>
    </div>
  )
}
