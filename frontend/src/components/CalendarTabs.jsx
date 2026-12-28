import { Link } from 'react-router-dom'
import Icon from './Icon'
import { useT } from '../i18n'
import '../lazyPages.css'

/**
 * The tabs of the Calendar page (User Story 4.3.5, AB#607): the app's semester calendar, Google
 * Calendar, and exporting the deadlines to a file. Each tab has its own address, so a tab can be
 * linked to, reloaded and bookmarked:
 *   /calendar               Semester calendar (the default)
 *   /calendar?tab=google    Google Calendar (also /google, where Google's sign-in returns)
 *   /calendar?tab=export    Export (.ics / .csv)
 */
export const CALENDAR_TABS = [
  { key: 'calendar', label: 'Semester calendar', to: '/calendar', icon: 'calendar' },
  { key: 'google', label: 'Google Calendar', to: '/calendar?tab=google', icon: 'refresh' },
  { key: 'export', label: 'Export', to: '/calendar?tab=export', icon: 'download' },
]

const KEYS = new Set(CALENDAR_TABS.map((t) => t.key))

/** The tab a URL's query string asks for; anything else (or nothing) is the semester calendar. */
export function tabFromSearch(search) {
  const tab = new URLSearchParams(search).get('tab')
  return KEYS.has(tab) ? tab : 'calendar'
}

export default function CalendarTabs({ active }) {
  const t = useT()
  return (
    <nav className="calendar-tabs" aria-label={t('Calendar sections')}>
      {CALENDAR_TABS.map((tab) => (
        <Link
          key={tab.key}
          to={tab.to}
          className={`calendar-tab${tab.key === active ? ' active' : ''}`}
          aria-current={tab.key === active ? 'page' : undefined}
        >
          <Icon name={tab.icon} />
          {t(tab.label)}
        </Link>
      ))}
    </nav>
  )
}
