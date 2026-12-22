import { useEffect, useRef, useState } from 'react'
import { askExtensionToSync, extensionIsHere, onExtensionReady } from '../extensionBridge'
import { useT } from '../i18n'
import Icon from './Icon'
import './SyncNowButton.css'

// Moodle's login page, as in the extension (popup.js, US 2.4.2).
export const MOODLE_LOGIN_URL = 'https://moodle.jct.ac.il/login/index.php'

/**
 * What a finished sync changed, in words: the new tasks and the tasks that changed on Moodle, or that
 * nothing changed. `data` is the extension's answer: { syncedCount, created, updated }.
 */
export function describeSync(data, t) {
  const read = Number(data?.syncedCount) || 0
  const created = Number(data?.created) || 0
  const updated = Number(data?.updated) || 0
  if (read === 0) return t('No tasks were found on Moodle.')
  if (created === 0 && updated === 0) return t('No changes on Moodle: the list is up to date.')
  const parts = []
  if (created > 0) parts.push(created === 1 ? t('One new task from Moodle.') : t('{count} new tasks from Moodle.', { count: created }))
  if (updated > 0) parts.push(updated === 1 ? t('One task changed on Moodle.') : t('{count} tasks changed on Moodle.', { count: updated }))
  return parts.join(' ')
}

/**
 * "Sync from Moodle" (User Story 2.2.5, AB#634), next to "Last update from Moodle". The dashboard
 * cannot read Moodle, so it asks the Task Hub extension (extensionBridge.js), which reads an open Moodle
 * tab or opens one in the background. When the sync ends, `onSynced` loads the list again.
 * The answer is said under the button (role="status"): what changed on Moodle, or what to do first.
 */
export default function SyncNowButton({ onSynced }) {
  const t = useT()
  const [here, setHere] = useState(() => extensionIsHere())
  const [syncing, setSyncing] = useState(false)
  const [message, setMessage] = useState(null) // { kind: 'ok' | 'info' | 'error', text, login? }
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    // The extension runs its bridge when the page has loaded, perhaps after this button appeared.
    const stop = onExtensionReady(() => setHere(true))
    return () => {
      mounted.current = false
      stop()
    }
  }, [])

  async function sync() {
    if (!here && !extensionIsHere()) {
      setMessage({ kind: 'info', text: t('To sync from here, install the Task Hub extension in Chrome and sign in to it.') })
      return
    }
    setHere(true)
    setSyncing(true)
    setMessage(null)
    let next
    try {
      const answer = await askExtensionToSync()
      const status = answer?.success ? answer.data?.status : null
      if (status === 'SYNCED') {
        next = { kind: 'ok', text: describeSync(answer.data, t) }
        onSynced?.()
      } else if (status === 'NOT_SIGNED_IN') {
        next = { kind: 'info', text: t('Sign in to the Task Hub extension first (click its icon in the toolbar).') }
      } else if (status === 'MOODLE_LOGIN') {
        next = { kind: 'info', text: t('Log in to Moodle first, then sync again.'), login: true }
      } else if (status === 'BUSY') {
        next = { kind: 'info', text: t('A sync is already running. Try again in a moment.') }
      } else {
        next = { kind: 'error', text: t('The sync did not work. Try again, or use Sync Now in the extension.') }
      }
    } catch {
      next = { kind: 'error', text: t('The extension did not answer. Refresh the page and try again.') }
    }
    if (!mounted.current) return
    setSyncing(false)
    setMessage(next)
  }

  return (
    <div className="sync-now">
      <button
        type="button"
        className={`sync-now-button${syncing ? ' syncing' : ''}`}
        onClick={sync}
        disabled={syncing}
        title={t('Ask the extension to bring the tasks from Moodle now')}
      >
        <Icon name="refresh" />
        {syncing ? t('Syncing…') : t('Sync from Moodle')}
      </button>
      {message && (
        <p className={`sync-now-message ${message.kind}`} role="status">
          {message.text}
          {message.login && (
            <>
              {' '}
              <a href={MOODLE_LOGIN_URL} target="_blank" rel="noreferrer">{t('Log in to Moodle')}</a>
            </>
          )}
        </p>
      )}
    </div>
  )
}
