// Talking to the Task Hub extension from the dashboard (User Story 2.2.5, AB#634).
//
// The extension runs dashboard_bridge.js on this page (extension/README.md). The page and that script
// share the window, so they talk with window.postMessage, same origin only:
//
//   page -> extension   { source: "taskhub-dashboard", type: "SYNC_NOW", id }
//   extension -> page   { source: "taskhub-extension", type: "READY" }
//                       { source: "taskhub-extension", type: "SYNC_RESULT", id, result }
//
// The page needs no extension id: the bridge marks <html data-taskhub-extension="ready">.

const PAGE = 'taskhub-dashboard'
const EXTENSION = 'taskhub-extension'
// The extension may open Moodle in a background tab (30 s at most) and then send the tasks.
export const SYNC_TIMEOUT_MS = 90 * 1000

const fromExtension = (event, win) =>
  event.source === win && event.origin === win.location.origin && event.data && event.data.source === EXTENSION

/** Whether the extension's bridge is on this page. */
export function extensionIsHere(doc = document) {
  return doc.documentElement.dataset.taskhubExtension === 'ready'
}

/** Calls `callback` when the bridge arrives after the page (READY). Returns a function that stops listening. */
export function onExtensionReady(callback, win = window) {
  const listener = (event) => {
    if (fromExtension(event, win) && event.data.type === 'READY') callback()
  }
  win.addEventListener('message', listener)
  return () => win.removeEventListener('message', listener)
}

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/**
 * Asks the extension to sync with Moodle now. Resolves with its answer, { success, data, error }, where
 * data is { status: 'SYNCED' | 'NOT_SIGNED_IN' | 'MOODLE_LOGIN' | 'BUSY', syncedCount? }. Rejects with
 * code 'TIMEOUT' when no answer comes.
 */
// After Chrome starts, the extension reaches a dashboard tab that Chrome brought back a few seconds after it
// loaded (AB#634, found in the review of PR 147): wait that long for it before saying it is not there.
export const EXTENSION_WAIT_MS = 5000

/** Resolves true when the extension's bridge is on the page, or arrives within `timeoutMs`; false if not. */
export function waitForExtension({ win = window, doc = document, timeoutMs = EXTENSION_WAIT_MS } = {}) {
  if (extensionIsHere(doc)) return Promise.resolve(true)
  return new Promise((resolve) => {
    let stop = () => {}
    const timer = setTimeout(() => {
      stop()
      resolve(extensionIsHere(doc))
    }, timeoutMs)
    stop = onExtensionReady(() => {
      clearTimeout(timer)
      stop()
      resolve(true)
    }, win)
  })
}

export function askExtensionToSync({ win = window, timeoutMs = SYNC_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const id = newId()
    const listener = (event) => {
      if (fromExtension(event, win) && event.data.type === 'SYNC_RESULT' && event.data.id === id) {
        stop()
        resolve(event.data.result ?? { success: false })
      }
    }
    const timer = setTimeout(() => {
      stop()
      reject(Object.assign(new Error('The extension did not answer.'), { code: 'TIMEOUT' }))
    }, timeoutMs)
    function stop() {
      clearTimeout(timer)
      win.removeEventListener('message', listener)
    }
    win.addEventListener('message', listener)
    win.postMessage({ source: PAGE, type: 'SYNC_NOW', id }, win.location.origin)
  })
}

export const MESSAGE_SOURCES = { PAGE, EXTENSION }
