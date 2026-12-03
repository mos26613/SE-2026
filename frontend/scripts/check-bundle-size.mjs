// Run after `vite build` (it is part of `npm run build`): fails the build when the first page load is
// over its size budget. US 4.1.2 (AB#20); see scripts/bundleBudget.js and docs/performance/dashboard_load.md.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUDGET, checkBudget, downloadMs, gzippedKB, initialAssets } from './bundleBudget.js'

const dist = process.argv[2] ?? 'dist'
const files = initialAssets(readFileSync(join(dist, 'index.html'), 'utf8'))
const sizes = Object.fromEntries(files.map((f) => [f, gzippedKB(readFileSync(join(dist, f)))]))
const { total, over, ok } = checkBudget(sizes)

console.log('\nFirst page load (gzipped):')
for (const [file, kB] of Object.entries(sizes)) console.log(`  ${kB.toFixed(1).padStart(7)} kB  ${file}`)
console.log(`  JS ${total.js.toFixed(1)} kB of ${BUDGET.js} kB, CSS ${total.css.toFixed(1)} kB of ${BUDGET.css} kB`)
console.log(`  Download on slow 4G: about ${downloadMs(total.js + total.css)} ms\n`)

if (!ok) {
  console.error(`Over the size budget (${over.join(', ')}). Load the new code lazily, or see docs/performance/dashboard_load.md.`)
  process.exit(1)
}
