import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { disconnectGoogle, fetchGoogleStatus, startGoogleConnect } from '../api'
import { supabase } from '../supabase'
import CalendarStatusPanel from '../components/CalendarStatusPanel'
import BackLink from '../components/BackLink'
import Icon from '../components/Icon'

/**
 * Connect or disconnect a Google account (User Story 4.4.1, AB#31). Page: /google, linked from the
 * dashboard header. "Connect" sends the browser to Google's consent screen; Google sends it back to
 * /google/callback (GoogleCallbackPage), which finishes the connection and returns here.
 *
 * The app asks only for its own calendar (calendar.app.created): it can add a "Moodle deadlines"
 * calendar and its events (US 4.4.2-4.4.4), and cannot read the student's other calendars.
 *
 * When connected, the status panel (US 4.4.4, AB#459) shows the calendar's last sync with Moodle and
 * the events the sync updated; if Google refused the access, the page asks to connect again.
 */
export default function GoogleCalendarPage({ token, redirect = (url) => window.location.assign(url), embedded = false }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [state, setState] = useState({ status: 'loading', google: null, error: '' })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(location.state?.notice || '')

  const handleError = useCallback(
    async (err) => {
      if (err.status === 401) {
        await supabase.auth.signOut()
        navigate('/login', { replace: true })
        return
      }
      setState((s) => ({ ...s, status: s.google ? 'ready' : 'error', error: err.message }))
    },
    [navigate],
  )

  const load = useCallback(async () => {
    setState({ status: 'loading', google: null, error: '' })
    try {
      setState({ status: 'ready', google: await fetchGoogleStatus(token), error: '' })
    } catch (err) {
      await handleError(err)
    }
  }, [token, handleError])

  useEffect(() => {
    load()
  }, [load])

  async function connect() {
    setBusy(true)
    setNotice('')
    try {
      redirect(await startGoogleConnect(token))
    } catch (err) {
      setBusy(false)
      await handleError(err)
    }
  }

  async function disconnect() {
    setBusy(true)
    setNotice('')
    try {
      const google = await disconnectGoogle(token)
      setState({ status: 'ready', google, error: '' })
      setNotice('Your Google account was disconnected.')
    } catch (err) {
      await handleError(err)
    } finally {
      setBusy(false)
    }
  }

  const google = state.google

  return (
    <div className={embedded ? 'google-page' : 'dashboard google-page'}>
      {/* Inside the Calendar page's tabs (US 4.3.5): no page header, the export link stays. */}
      {embedded ? (
        <nav className="header-links tab-links">
          <Link to="/google/export" className="page-button">
            <span className="page-button-icon"><Icon name="upload" /></span>
            Export deadlines to Google Calendar
          </Link>
        </nav>
      ) : (
        <header className="dashboard-header">
          <BackLink to="/">Back to my tasks</BackLink>
          <h1>Google Calendar</h1>
          <nav className="header-links">
            <Link to="/google/export">Export deadlines</Link>
          </nav>
        </header>
      )}

      <main>
        {notice && <p className="google-notice" role="status">{notice}</p>}

        {state.status === 'loading' && <p className="status" role="status">Checking your Google connection…</p>}

        {state.status === 'error' && (
          <div className="status error" role="alert">
            <p>{state.error}</p>
            <button type="button" onClick={load}>Retry</button>
          </div>
        )}

        {state.status === 'ready' && google && (
          <section className="google-panel" aria-label="Google connection">
            {!google.available && !google.connected && (
              <p>Connecting a Google account is not available on this server yet.</p>
            )}

            {google.connected ? (
              <>
                <p>
                  Connected as <strong dir="auto">{google.google_email || 'your Google account'}</strong>.
                </p>
                {google.reconnect_needed && (
                  <div className="google-reconnect" role="alert">
                    <p>
                      Your Google connection has expired or was removed, so your calendar is not being updated.
                      Connect again to keep it in sync with Moodle.
                    </p>
                    <button type="button" onClick={connect} disabled={busy || !google.available}>
                      {busy ? 'Opening Google…' : 'Connect again'}
                    </button>
                  </div>
                )}
                <CalendarStatusPanel token={token} google={google} onError={handleError} />
                <p className="google-hint">
                  The app can only add and update its own &quot;Moodle deadlines&quot; calendar. It cannot read
                  your other calendars.
                </p>
                <button type="button" onClick={disconnect} disabled={busy}>
                  {busy ? 'Disconnecting…' : 'Disconnect Google Calendar'}
                </button>
              </>
            ) : (
              google.available && (
                <>
                  <p>Connect your Google account to add your Moodle deadlines to Google Calendar.</p>
                  <p className="google-hint">
                    Google will ask you to allow access to a calendar the app creates. It cannot read your other
                    calendars.
                  </p>
                  <button type="button" onClick={connect} disabled={busy}>
                    {busy ? 'Opening Google…' : 'Connect Google Calendar'}
                  </button>
                </>
              )
            )}

            {state.error && <p className="google-error" role="alert">{state.error}</p>}
          </section>
        )}
      </main>
    </div>
  )
}
