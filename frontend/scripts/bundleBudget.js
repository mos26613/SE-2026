/**
 * The size budget of the first page load (User Story 4.1.2, AB#20).
 *
 * The dashboard must show the student's tasks in under 3 seconds on a standard connection. The biggest
 * part of that time is downloading the JavaScript and CSS that index.html loads before anything appears,
 * so `npm run build` checks their gzipped size against BUDGET (scripts/check-bundle-size.mjs).
 * The numbers and the time calculation are in docs/performance/dashboard_load.md.
 */
import { gzipSync } from 'node:zlib'

// Gzipped kB, as this script measures them (Node's default gzip level; Vite's build report shows a few
// kB more). Measured after US 4.1.2: JS 108.7, CSS 3.0; before it, 148 kB of JS. The room above that
// is for normal growth; a new heavy library on the first page should be loaded lazily instead.
export const BUDGET = { js: 125, css: 10 }

// "Slow 4G", the connection Lighthouse uses for mobile: 150 ms round trip, 1.6 Mbit/s down.
export const SLOW_4G = { rttMs: 150, kBps: 1600 / 8 }

/** The files index.html loads up front: the entry script, the modules it preloads, the stylesheets. */
export function initialAssets(html) {
  const files = []
  for (const tag of html.match(/<(script|link)\b[^>]*>/g) ?? []) {
    const src = /\bsrc="([^"]+)"/.exec(tag)?.[1]
    const href = /\bhref="([^"]+)"/.exec(tag)?.[1]
    if (tag.startsWith('<script') && /type="module"/.test(tag) && src) files.push(src)
    else if (/rel="(modulepreload|stylesheet)"/.test(tag) && href) files.push(href)
  }
  return files.filter((f) => !/^https?:/.test(f))
}

export function gzippedKB(content) {
  return gzipSync(content).length / 1024
}

/** Sum the gzipped sizes of the files by kind, and compare with the budget. */
export function checkBudget(sizes, budget = BUDGET) {
  const total = { js: 0, css: 0 }
  for (const [file, kB] of Object.entries(sizes)) total[file.endsWith('.css') ? 'css' : 'js'] += kB
  const over = Object.keys(budget).filter((kind) => total[kind] > budget[kind])
  return { total, over, ok: over.length === 0 }
}

/**
 * How long the first download takes on slow 4G: connecting (DNS, TCP and TLS: 3 round trips),
 * the HTML (1), then the files (1 round trip plus their size over the bandwidth).
 */
export function downloadMs(totalKB, network = SLOW_4G) {
  return Math.round(5 * network.rttMs + (totalKB / network.kBps) * 1000)
}
