import { useSyncExternalStore } from 'react'

// The phone and tablet layout (US 4.1.7, AB#672): narrow screens, and touch screens up to a large tablet held
// sideways. A laptop with a touch screen has a mouse as its main pointer, so it keeps the desktop layout.
export const COMPACT_QUERY = '(max-width: 1023px), (pointer: coarse) and (max-width: 1400px)'

const query = () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(COMPACT_QUERY) : null)

export const isCompact = () => Boolean(query()?.matches)

function subscribe(listener) {
  const media = query()
  media?.addEventListener?.('change', listener)
  return () => media?.removeEventListener?.('change', listener)
}

/** Whether to show the phone and tablet layout; follows the screen when it is turned or resized. */
export function useCompact() {
  return useSyncExternalStore(subscribe, isCompact, () => false)
}
