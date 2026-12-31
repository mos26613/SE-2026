import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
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
 * The menu of the phone and tablet layout (User Story 4.1.7, AB#672), on every page of a signed-in student: a
 * bar at the bottom of a phone, and on a tablet a round button in the corner that opens the same links (User
 * Story 4.1.8). compact.css hides the button on a phone, and the closed menu on a tablet. The study assistant opens from it, on any
 * page, and fills the screen.
 *
 * App.jsx shows it only on small screens (useCompact.js). It marks <html data-compact>, and compact.css
 * arranges the pages by that mark, so nothing here touches the desktop layout.
 */
export default function CompactShell({ token }) {
  useT()
  const page = PAGES[useLocation().pathname.replace(/(.)\/$/, '$1')]
  const [chat, setChat] = useState(false)
  const [menu, setMenu] = useState(false) // the round button's menu, on a tablet
  const menuButton = useRef(null)

  useEffect(() => {
    if (!menu) return undefined
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      setMenu(false)
      menuButton.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [menu])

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
        setMenu(false)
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
      {menu && <div className="nav-shade" onClick={() => setMenu(false)} />}
      {!chat && (
        <button
          type="button"
          className="nav-toggle"
          ref={menuButton}
          aria-expanded={menu}
          aria-label={menu ? t('Close the menu') : t('Open the menu')}
          onClick={() => setMenu((open) => !open)}
        >
          <Icon name={menu ? 'close' : 'menu'} />
        </button>
      )}
      <nav className="compact-nav" data-open={menu || undefined} aria-label={t('Main menu')}>
        {link('tasks', '/', 'list', t('Tasks'))}
        {link('calendar', '/calendar', 'calendar', t('Calendar'))}
        <button type="button" className="nav-assistant" aria-expanded={chat} onClick={() => { setMenu(false); setChat((open) => !open) }}>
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
