import { useCallback, useLayoutEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import ChatPanel, { clearChatHistory } from '../components/ChatPanel'
import Icon from '../components/Icon'
import { t, useT } from '../i18n'
import { supabase } from '../supabase'
import { clearDashboardCache } from '../tasks/dashboardCache'
import './compact.css'

export { default as CompactTop } from './CompactTop'

// Which menu item is the current one, by the address. An address that is not here (Google's sign-in
// return, the password pages) has no menu bar.
const PAGES = { '/': 'tasks', '/calendar': 'calendar', '/google': 'calendar', '/google/export': 'calendar', '/appeal': 'appeal', '/redact': 'appeal', '/trash': 'trash' }

/**
 * The menu bar of the phone and tablet layout (User Story 4.1.7, AB#672): at the bottom of a phone, at
 * the side of a tablet, on every page of a signed-in student. The study assistant opens from it, on any
 * page: full screen above the bar on a phone, beside the page on a tablet.
 *
 * App.jsx shows it only on small screens (useCompact.js). It marks <html data-compact>, and compact.css
 * arranges the pages by that mark, so nothing here touches the desktop layout.
 */
export default function CompactShell({ token }) {
  useT()
  const page = PAGES[useLocation().pathname.replace(/(.)\/$/, '$1')]
  const [chat, setChat] = useState(false)

  useLayoutEffect(() => {
    const root = document.documentElement
    if (page) root.dataset.compact = chat ? 'chat' : 'page'
    return () => {
      delete root.dataset.compact
    }
  }, [page, chat])

  const signOut = useCallback(() => {
    clearChatHistory()
    clearDashboardCache()
    return supabase.auth.signOut()
  }, [])

  if (!page) return null

  const link = (key, to, icon, label) => (
    <Link
      to={to}
      aria-current={page === key && !chat ? 'page' : undefined}
      onClick={(event) => {
        setChat(false)
        if (page === 'tasks' && key === 'tasks') {
          event.preventDefault() // already here: keep the filter in the address, go back to the top
          if (!chat) window.scrollTo?.({ top: 0, behavior: 'smooth' })
        }
      }}
    >
      <span className="nav-icon"><Icon name={icon} /></span>
      {label}
    </Link>
  )

  return (
    <>
      <nav className="compact-nav" aria-label={t('Main menu')}>
        {link('tasks', '/', 'list', t('Tasks'))}
        {link('calendar', '/calendar', 'calendar', t('Calendar'))}
        <button type="button" className="nav-assistant" aria-expanded={chat} onClick={() => setChat((open) => !open)}>
          <span className="nav-icon"><Icon name="sparkles" /></span>
          {t('AI Assistant')}
        </button>
        {link('appeal', '/appeal', 'scale', t('Appeal'))}
        {link('trash', '/trash', 'trash', t('Trash'))}
      </nav>
      <ChatPanel token={token} onUnauthorized={signOut} open={chat} onClose={() => setChat(false)} />
    </>
  )
}
