// User Story 4.1.2 (AB#20): the size budget that `npm run build` checks (scripts/check-bundle-size.mjs).
import { describe, expect, it } from 'vitest'
import { BUDGET, checkBudget, downloadMs, gzippedKB, initialAssets } from '../../scripts/bundleBudget.js'

const BUILT_HTML = `<!doctype html>
<html lang="en">
  <head>
    <script type="module" crossorigin src="/assets/index-abc.js"></script>
    <link rel="modulepreload" crossorigin href="/assets/vendor-def.js">
    <link rel="stylesheet" crossorigin href="/assets/index-ghi.css">
    <link rel="preconnect" href="https://api.example.test" crossorigin="">
    <link rel="icon" href="/favicon.ico">
  </head>
  <body><div id="root"></div></body>
</html>`

describe('bundle budget', () => {
  it('counts the files index.html loads up front, and nothing else', () => {
    expect(initialAssets(BUILT_HTML)).toEqual(['/assets/index-abc.js', '/assets/vendor-def.js', '/assets/index-ghi.css'])
  })

  it('passes under the budget and names what is over it', () => {
    expect(checkBudget({ 'a.js': 60, 'b.js': 40, 'c.css': 3 })).toEqual({ total: { js: 100, css: 3 }, over: [], ok: true })
    const result = checkBudget({ 'a.js': BUDGET.js + 1, 'c.css': 1 })
    expect(result.ok).toBe(false)
    expect(result.over).toEqual(['js'])
  })

  it('measures the gzipped size', () => {
    const text = 'const task = "homework";\n'.repeat(2000) // 50 kB that compresses well
    expect(gzippedKB(text)).toBeLessThan(2)
  })

  it('estimates the download on slow 4G: 5 round trips plus the size over 200 kB/s', () => {
    expect(downloadMs(0)).toBe(750)
    expect(downloadMs(200)).toBe(1750)
    // The whole budget downloads in well under the 3 seconds of the Story, leaving time for the API.
    expect(downloadMs(BUDGET.js + BUDGET.css)).toBeLessThan(1500)
  })
})
