/**
 * Pure helpers for User Story 5.2.1 (AB#552): the marks a student puts on a file or on
 * pasted text before anything is sent to the AI. Nothing here detects personal data:
 * only what the student marks is hidden.
 */

import { t } from '../i18n'

/**
 * Marked text is replaced with this fixed word, whatever its length, in the app's language (Bug AB#626):
 * [hidden] in English, [הוסתר] in Hebrew. The backend reads both as the same marker.
 */
export const hiddenText = () => t('[hidden]')

/** A mark smaller than 1% of the page in either direction is treated as a stray click. */
export const MIN_MARK_SIZE = 0.01

const clamp01 = (n) => Math.min(1, Math.max(0, n))

/**
 * The rectangle between two points, as fractions of the page (0..1), so a mark stays on
 * the same spot whatever size the page is drawn at.
 */
export function rectFromPoints(a, b) {
  const x1 = clamp01(a.x)
  const y1 = clamp01(a.y)
  const x2 = clamp01(b.x)
  const y2 = clamp01(b.y)
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
}

export function isUsableRect(r) {
  return r.w >= MIN_MARK_SIZE && r.h >= MIN_MARK_SIZE
}

/**
 * Adds the range [start, end) to a list of text ranges. Overlapping or touching ranges are
 * merged, so one word is never hidden twice. Returns a new sorted list.
 */
export function addRange(ranges, start, end) {
  const s = Math.min(start, end)
  const e = Math.max(start, end)
  if (e <= s) return ranges
  const all = [...ranges, { start: s, end: e }].sort((p, q) => p.start - q.start)
  const merged = []
  for (const r of all) {
    const last = merged[merged.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else merged.push({ ...r })
  }
  return merged
}

export function removeRange(ranges, index) {
  return ranges.filter((_, i) => i !== index)
}

/**
 * The text split into plain and hidden parts, in order. `index` on a hidden part is its
 * position in `ranges`, for the remove button.
 */
export function splitText(text, ranges) {
  const parts = []
  let pos = 0
  ranges.forEach((r, index) => {
    if (r.start > pos) parts.push({ text: text.slice(pos, r.start), hidden: false })
    parts.push({ text: text.slice(r.start, r.end), hidden: true, index })
    pos = r.end
  })
  if (pos < text.length) parts.push({ text: text.slice(pos), hidden: false })
  return parts
}

/** The text as it may leave the browser: every marked range replaced with hiddenText(). */
export function redactText(text, ranges) {
  return splitText(text, ranges)
    .map((p) => (p.hidden ? hiddenText() : p.text))
    .join('')
}
