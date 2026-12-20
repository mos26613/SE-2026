// Live countdown to a deadline (User Story 4.2.3, AB#25).
//
// Time zones and daylight saving time (task AB#69): the deadline is stored as an exact moment
// (ISO 8601 with an offset, e.g. 2026-12-05T23:59:00+02:00), and "now" is Date.now(), also an
// exact moment. The time left is the difference between two moments, so it is the same in any
// browser time zone and is not shifted by a DST change between now and the deadline.
//
// One shared clock (task AB#68): every timer on the page subscribes to the same interval, so 100
// task cards cost one timer, not 100. It ticks every second while any timer shows seconds (under
// an hour left), otherwise every 30 seconds, and stops when no timer is mounted.
import { useCallback, useSyncExternalStore } from 'react'
import { t } from '../i18n'

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The parts of the time between now and the deadline. null when there is no valid deadline. */
export function timeLeft(dueDate, now = Date.now()) {
  if (!dueDate) return null
  const due = new Date(dueDate).getTime()
  if (Number.isNaN(due)) return null
  const ms = due - now
  const abs = Math.abs(ms)
  return {
    ms,
    overdue: ms < 0,
    days: Math.floor(abs / DAY),
    hours: Math.floor((abs % DAY) / HOUR),
    minutes: Math.floor((abs % HOUR) / MINUTE),
    seconds: Math.floor((abs % MINUTE) / SECOND),
  }
}

/**
 * Short text for the card: "3d 4h", "5h 12m", "45m 09s", "Due now", "Overdue by 2h 5m".
 * Seconds are shown only in the last hour, where they matter.
 */
export function formatTimeLeft(left) {
  if (!left) return ''
  const { overdue, days, hours, minutes, seconds, ms } = left
  let text
  if (days > 0) text = t('{d}d {h}h', { d: days, h: hours })
  else if (hours > 0) text = t('{h}h {m}m', { h: hours, m: minutes })
  else if (!overdue && Math.abs(ms) < SECOND) return t('Due now')
  else text = t('{m}m {s}s', { m: minutes, s: String(seconds).padStart(2, '0') })
  return overdue ? t('Overdue by {time}', { time: text }) : t('{time} left', { time: text })
}

/** How often the shared clock should tick so that this timer stays correct. */
export function tickFor(left) {
  if (!left) return null
  return Math.abs(left.ms) < HOUR ? SECOND : 30 * SECOND
}

// --- the shared clock ----------------------------------------------------------------------

const listeners = new Map() // listener -> { every: the interval it needs (ms), last: when it last ran }
let timer = null
let timerEvery = null
let now = Date.now()

function restart() {
  const needed = listeners.size ? Math.min(...[...listeners.values()].map((l) => l.every)) : null
  if (needed === timerEvery) return
  if (timer) clearInterval(timer)
  timer = null
  timerEvery = needed
  if (needed) {
    timer = setInterval(() => {
      now = Date.now()
      // Each subscriber is woken at its own pace: a timer in its last hour every second, the
      // dashboard's sections and badges every 30 s, even while the clock ticks every second.
      listeners.forEach((entry, listener) => {
        if (now - entry.last >= entry.every - 50) {
          entry.last = now
          listener()
        }
      })
    }, needed)
  }
}

/** Subscribe to the shared clock; returns the unsubscribe function. Exported for the tests. */
export function subscribeClock(listener, every = 30 * SECOND) {
  now = Date.now()
  listeners.set(listener, { every, last: now })
  restart()
  return () => {
    listeners.delete(listener)
    restart()
  }
}

/** For the tests: how many intervals are running (0 or 1). */
export function activeIntervals() {
  return timer ? 1 : 0
}

/** The current time from the shared clock; re-renders when it ticks. */
export function useNow(every = 30 * SECOND) {
  // With no clock running yet, the stored time may be old: start from the real time.
  if (!timer) now = Date.now()
  const subscribe = useCallback((listener) => subscribeClock(listener, every), [every])
  return useSyncExternalStore(subscribe, () => now)
}
