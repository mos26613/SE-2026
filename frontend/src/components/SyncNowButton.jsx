import { useEffect, useRef, useState } from 'react'
import { askExtensionToSync, extensionIsHere, onExtensionReady, waitForExtension } from '../extensionBridge'
import { useT } from '../i18n'
import Icon from './Icon'
import './SyncNowButton.css'

// Moodle's login page, as in the extension (popup.js, US 2.4.2).
export const MOODLE_LOGIN_URL = 'https://moodle.jct.ac.il/login/index.php'

// The extension for this site, as a zip (AB#666): the dashboard's Docker image makes it with the site's
// address built in (frontend/Dockerfile, extension/scripts/package.mjs). Not there with `npm run dev`.
export const EXTENSION_ZIP_URL = '/task-hub-extension.zip'

// A success says what changed and then goes away by itself (review of PR 147); other answers stay
// until the next sync, because they ask the student to do something.
export const SUCCESS_MESSAGE_MS = 5000

/**
 * What a finished sync changed, in a few words, to sit next to the time: the new tasks and the tasks
 * that changed on Moodle, or that all is up to date. `data` is the extension's answer:
 * { syncedCount, created, updated }.
 */
export function describeSync(data, t) {
  const read = Number(data?.syncedCount) || 0
  const created = Number(data?.created) || 0
  const updated = Number(data?.updated) || 0
  if (read === 0) return t('No tasks on Moodle')
  if (created === 0 && updated === 0) return t('Everything is up to date')
  const parts = []
  if (created > 0) parts.push(created === 1 ? t('One new task') : t('{count} new tasks', { count: created }))
  if (updated > 0) parts.push(updated === 1 ? t('One task changed') : t('{count} tasks changed', { count: updated }))
  return parts.join(' · ')
}

/**
 * "Sync from Moodle" (User Story 2.2.5, AB#634): a refresh icon inside the "Last update from Moodle"
 * badge, and a short answer next to the time. The dashboard cannot read Moodle, so it asks the Task Hub
 * extension (extensionBridge.js), which reads an open Moodle tab or opens one in the background. When
 * the sync ends, `onSynced` loads the list again, and with it the new time.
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

  // A success goes away by itself; the time next to it already shows the new sync.
  useEffect(() => {
    if (message?.kind !== 'ok') return undefined
    const timer = setTimeout(() => setMessage(null), SUCCESS_MESSAGE_MS)
    return () => clearTimeout(timer)
  }, [message])

  async function sync() {
    setSyncing(true)
    setMessage(null)
    // Right after Chrome starts, the extension may reach this page a few seconds late: wait for it (the icon
    // spins meanwhile) before saying it is not installed.
    if (!here && !(await waitForExtension())) {
      if (!mounted.current) return
      setSyncing(false)
      setMessage({ kind: 'info', text: t('Install the Task Hub extension to sync from here'), download: true })
      return
    }
    setHere(true)
    let next
    try {
      const answer = await askExtensionToSync()
      const status = answer?.success ? answer.data?.status : null
      if (status === 'SYNCED') {
        next = { kind: 'ok', text: describeSync(answer.data, t) }
        onSynced?.()
      } else if (status === 'NOT_SIGNED_IN') {
        next = { kind: 'info', text: t('Sign in to the extension first') }
      } else if (status === 'MOODLE_LOGIN') {
        next = { kind: 'info', text: t('Log in to Moodle first'), login: true }
      } else if (status === 'BUSY') {
        next = { kind: 'info', text: t('A sync is already running') }
      } else {
        next = { kind: 'error', text: t('The sync failed. Try again.') }
      }
    } catch {
      next = { kind: 'error', text: t('The extension did not answer. Refresh the page.') }
    }
    if (!mounted.current) return
    setSyncing(false)
    setMessage(next)
  }

  const name = syncing ? t('Syncing…') : t('Sync from Moodle')
  return (
    <span className="sync-now">
      <button
        type="button"
        className={`sync-now-button${syncing ? ' syncing' : ''}`}
        onClick={sync}
        disabled={syncing}
        aria-label={name}
        title={name}
      >
        <Icon name="refresh" />
      </button>
      {/* Only while there is an answer, like the app's other status lines: an empty one would be a status on
          the page with nothing in it (and the dashboard's tests check that none is left after loading). */}
      {message && (
        <span className={`sync-now-message ${message.kind}`} role="status">
          {message.text}
          {message.login && (
            <>
              {' · '}
              <a href={MOODLE_LOGIN_URL} target="_blank" rel="noreferrer">{t('Log in')}</a>
            </>
          )}
          {message.download && (
            <>
              {' · '}
              <a href={EXTENSION_ZIP_URL} download>{t('Download the extension')}</a>
            </>
          )}
        </span>
      )}
    </span>
  )
}
