import { Link, useLocation } from 'react-router-dom'
import CalendarTabs, { tabFromSearch } from '../components/CalendarTabs'
import ExportMenu from '../components/ExportMenu'
import { supabase } from '../supabase'
import BulkExportPage from './BulkExportPage'
import CalendarPage from './CalendarPage'
import GoogleCalendarPage from './GoogleCalendarPage'
import BackLink from '../components/BackLink'
import Icon from '../components/Icon'
import PageTitle from '../components/PageTitle'
import { useT } from '../i18n'
import '../lazyPages.css'

/**
 * One Calendar page with tabs (User Story 4.3.5, AB#607), linked once from the dashboard header.
 * It opens on the app's semester calendar (US 4.3.3); the other tabs are Google Calendar (US 4.4.1,
 * 4.4.4, and its bulk export, US 4.4.3) and Export, the .ics / .csv download (US 3.4.2).
 *
 * The tab comes from the address (components/CalendarTabs.jsx). `tab` forces one: App.jsx opens
 * /google (where Google's sign-in returns, GoogleCallbackPage) on the Google tab, and /google/export
 * on the Google tab with the bulk export (`googleView="export"`), so the old addresses keep working.
 */
export default function CalendarHubPage({ token, tab: forcedTab, googleView = 'status' }) {
  const t = useT()
  const location = useLocation()
  const tab = forcedTab || tabFromSearch(location.search)

  async function signOut() {
    await supabase.auth.signOut()
  }

  return (
    <div className="calendar-hub">
      <header className="dashboard-header">
        <BackLink to="/">Back to my tasks</BackLink>
        <PageTitle icon="calendar">Calendar</PageTitle>
      </header>
      <CalendarTabs active={tab} />

      {tab === 'calendar' && <CalendarPage token={token} embedded />}
      {tab === 'google' && googleView === 'export' && <BulkExportPage token={token} embedded />}
      {tab === 'google' && googleView !== 'export' && <GoogleCalendarPage token={token} embedded />}
      {tab === 'export' && (
        <section className="export-tab" aria-label={t('Export')}>
          <h2><Icon name="download" className="section-icon" />{t('Export your deadlines')}</h2>
          <p>
            {t('Download all your upcoming deadlines in one file. Nothing is changed in your Google account or in Moodle.')}
          </p>
          <ul className="export-tab-help">
            <li>
              <strong>{t('Calendar file (.ics)')}</strong>: {t('opens in any calendar app (Google Calendar, Outlook, Apple Calendar). Import it once; it does not update by itself.')}
            </li>
            <li>
              <strong>{t('Spreadsheet (.csv)')}</strong>: {t('opens in Excel or Google Sheets.')}
            </li>
          </ul>
          <ExportMenu token={token} onUnauthorized={signOut} />
          <p className="hint">
            {t('To keep a calendar up to date automatically instead, use the')}{' '}
            <Link to="/calendar?tab=google">{t('Google Calendar')}</Link>{t(' tab.')}
          </p>
        </section>
      )}
    </div>
  )
}
