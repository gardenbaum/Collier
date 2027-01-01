#!/usr/bin/env node
/**
 * scripts/check-bundle-size.js — bundle-size budget guard.
 *
 * Reads the asset files emitted by `vite build` (when
 * `BUNDLE_ANALYZE=1` is set, rollup-plugin-visualizer also
 * emits a sidecar `dist/stats.json` we don't need here) and
 * asserts the per-chunk and total bundle sizes stay under the
 * budgets the M6 perf card set for the Tauri desktop build:
 *
 *   - Initial JS payload (the chunks loaded on the bootstrap
 *     screen) <= 600 KB gzipped.
 *   - Total bundle (every JS chunk in `dist/assets/`) <= 4 MB
 *     gzipped.
 *   - No single chunk >= 1.5 MB gzipped — such a chunk would
 *     defeat code splitting and block the initial render.
 *   - Web Worker chunks (`*.worker-<hash>.js`) count against
 *     their own budget instead of the total / per-chunk ones (see
 *     WORKER_CHUNK_BUDGET_KB). The current numbers are the
 *     constants below.
 *
 * We compute gzipped sizes on the fly (the visualizer's
 * sidecar JSON includes them, but its nested schema is brittle
 * and a custom gzip measurement is fast for a small number of
 * files). The Tauri app ships the gzipped bytes to the webview,
 * so gzipped is the budget that matters for cold-start latency.
 *
 * Exit code 0 on success, 1 on any budget breach. The script
 * prints the top-N largest chunks so a regression is easy to
 * diagnose without opening the treemap HTML.
 */
import {
  appendFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { gzipSync } from 'node:zlib'
import { resolve } from 'node:path'

const DIST_ASSETS = resolve('dist/assets')
// Machine-readable sizes of this build; the Quality workflow keeps the
// one from `main` as the baseline for PRs.
const SIZE_REPORT = resolve('dist/bundle-size.json')
// Optional baseline (a `bundle-size.json` from `main`). When set, the
// report shows the delta per chunk and warns on growth.
const BASELINE = process.env.BUNDLE_BASELINE
// Growth of the total gzipped size over the baseline that earns a
// warning (not a failure; the absolute budgets below decide that).
const GROWTH_WARN_PERCENT = 5

// Tauri desktop — the webview is local so cold-start is bounded
// by the disk + parse + execute path, not by network bytes, but
// the 600 KB initial-payload budget still keeps the splash-to-
// interactive time below ~1s on a cold cache (Chromium parses
// ~1MB JS in ~50ms on an M-series Mac; the same budget on a
// modest laptop keeps the parse budget under ~200ms).
//
// Baseline 15.12.2026 (v0.2.0): initial 340 KB, total 341 KB, largest
// chunk 223 KB gzipped. The budgets sit roughly 25 % above that so a
// regression trips the Quality workflow long before it hurts, while
// ordinary feature work still fits. Raise them deliberately, in the
// same PR as the growth, with the reason in the commit message.
//
// 24.12.2026 (v0.5.0, PR 351): total 450 → 500 KB. The total reached
// 453 KB with the GitHub bridge; the wave «Collier verbindet» adds
// five more tool views. Those load lazily, so the initial payload
// budget stays at 425 KB.
//
// 26.12.2026 (Tempo-01 package 7, PR 378): total 500 → 540 KB. The
// issue tabs (and next the split view) are part of the window, not a
// lazy view, and took the total to 501 KB; the initial payload is at
// 402 KB of its 425 KB, so start time is still guarded.
//
// 1.1.2027 (wave 2027 C8, PR 9): total 540 → 580 KB. The agent
// cockpit (agent log, formula runs, notifications, MCP settings,
// timeline) took the total to 542 KB, and the waves A and B that
// follow add server connections and onboarding. The initial payload
// is at 393 KB of its 425 KB (de/fr load on demand since C3).
const INITIAL_PAYLOAD_BUDGET_KB = 425
const TOTAL_BUNDLE_BUDGET_KB = 580
const SINGLE_CHUNK_BUDGET_KB = 300
// Web Worker chunks (`*.worker-<hash>.js`) start only when their
// feature runs — today the dependency-graph layout worker, which
// carries the ELK layout engine (~440 KB gzipped). They never touch
// the bootstrap path, so they are left out of the total and the
// per-chunk budget above and get a budget of their own.
const WORKER_CHUNK_BUDGET_KB = 500

// Initial-entry chunks (loaded on the bootstrap screen). For
// Collier this is `main.js` + `window.js` (the shared webview
// runtime). `quick-pane.js` is a separate entry that's only
// loaded when the user opens the quick-pane window; it
// contributes to total bundle size but not to the initial
// bootstrap payload.
const INITIAL_ENTRY_NAMES = ['main', 'window']

function fmtKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KB`
}

function listJsChunks() {
  let entries
  try {
    entries = readdirSync(DIST_ASSETS)
  } catch (err) {
    console.error(
      `FATAL: ${DIST_ASSETS} not found. Run \`bun run build:analyze\` first.\n  ${err.message}`
    )
    process.exit(1)
  }
  const chunks = []
  for (const name of entries) {
    if (!name.endsWith('.js')) continue
    const full = resolve(DIST_ASSETS, name)
    const raw = readFileSync(full)
    const gzip = gzipSync(raw, { level: 9 }).length
    chunks.push({
      name,
      // `main-RHZUyCNp.js` -> `main`: stable across builds, so a chunk
      // can be matched with its baseline counterpart.
      key: name.replace(/-[\w-]{8}\.js$/, ''),
      rawBytes: raw.length,
      gzipBytes: gzip,
      // Heuristic: a chunk is initial if its filename starts
      // with one of the bootstrap entry names. The vite hash
      // suffix (`-Dt2dolUT`) doesn't change the prefix, so a
      // startsWith check is sufficient.
      isInitial: INITIAL_ENTRY_NAMES.some(prefix =>
        name.startsWith(`${prefix}-`)
      ),
      isWorker: /\.worker-[\w-]{8}\.js$/.test(name),
    })
  }
  return chunks
}

const chunks = listJsChunks()
if (chunks.length === 0) {
  console.error(
    `FATAL: no JS chunks found in ${DIST_ASSETS}. Did the build succeed?`
  )
  process.exit(1)
}

const appChunks = chunks.filter(c => !c.isWorker)
const workerChunks = chunks.filter(c => c.isWorker)
const totalRaw = appChunks.reduce((sum, c) => sum + c.rawBytes, 0)
const totalGzip = appChunks.reduce((sum, c) => sum + c.gzipBytes, 0)
const initialChunks = chunks.filter(c => c.isInitial)
const initialGzip = initialChunks.reduce((sum, c) => sum + c.gzipBytes, 0)

console.log('M6 perf — bundle-size budget check')
console.log('================================')
console.log(
  `  chunks:           ${chunks.length} (${initialChunks.length} initial)`
)
console.log(`  total uncompr.:   ${fmtKb(totalRaw)}`)
console.log(`  total gzipped:    ${fmtKb(totalGzip)}`)
console.log(
  `  initial gzipped:  ${fmtKb(initialGzip)} (budget: ${INITIAL_PAYLOAD_BUDGET_KB} KB)`
)
console.log('')

console.log('All chunks by gzipped size:')
const sorted = [...chunks].sort((a, b) => b.gzipBytes - a.gzipBytes)
for (const c of sorted) {
  const marker = c.isInitial ? '*' : c.isWorker ? 'w' : ' '
  console.log(
    `  ${marker} ${fmtKb(c.gzipBytes).padStart(10)} gz   ${fmtKb(c.rawBytes).padStart(10)} raw   ${c.name}`
  )
}
console.log('  (* = initial/entry chunk loaded on bootstrap, w = Web Worker)')

let failed = false
const failures = []

if (initialGzip > INITIAL_PAYLOAD_BUDGET_KB * 1024) {
  console.error(
    `\nFAIL: initial payload ${fmtKb(initialGzip)} exceeds budget ${INITIAL_PAYLOAD_BUDGET_KB} KB`
  )
  failures.push(
    `initial payload ${fmtKb(initialGzip)} > ${INITIAL_PAYLOAD_BUDGET_KB} KB`
  )
  failed = true
}

if (totalGzip > TOTAL_BUNDLE_BUDGET_KB * 1024) {
  console.error(
    `FAIL: total bundle ${fmtKb(totalGzip)} exceeds budget ${TOTAL_BUNDLE_BUDGET_KB} KB`
  )
  failures.push(
    `total bundle ${fmtKb(totalGzip)} > ${TOTAL_BUNDLE_BUDGET_KB} KB`
  )
  failed = true
}

const oversized = appChunks.filter(
  c => c.gzipBytes > SINGLE_CHUNK_BUDGET_KB * 1024
)
if (oversized.length > 0) {
  console.error(
    `\nFAIL: ${oversized.length} chunk(s) exceed the per-chunk budget of ${SINGLE_CHUNK_BUDGET_KB} KB gzipped:`
  )
  for (const c of oversized) {
    console.error(`  - ${fmtKb(c.gzipBytes)}  ${c.name}`)
    failures.push(
      `chunk ${c.name} ${fmtKb(c.gzipBytes)} > ${SINGLE_CHUNK_BUDGET_KB} KB`
    )
  }
  failed = true
}

const oversizedWorkers = workerChunks.filter(
  c => c.gzipBytes > WORKER_CHUNK_BUDGET_KB * 1024
)
if (oversizedWorkers.length > 0) {
  console.error(
    `\nFAIL: ${oversizedWorkers.length} worker chunk(s) exceed the worker budget of ${WORKER_CHUNK_BUDGET_KB} KB gzipped:`
  )
  for (const c of oversizedWorkers) {
    console.error(`  - ${fmtKb(c.gzipBytes)}  ${c.name}`)
    failures.push(
      `worker ${c.name} ${fmtKb(c.gzipBytes)} > ${WORKER_CHUNK_BUDGET_KB} KB`
    )
  }
  failed = true
}

writeFileSync(
  SIZE_REPORT,
  JSON.stringify(
    {
      initialGzip,
      totalGzip,
      chunks: Object.fromEntries(chunks.map(c => [c.key, c.gzipBytes])),
    },
    null,
    2
  ) + '\n'
)

const comparison = compareWithBaseline()
writeStepSummary()

if (failed) {
  process.exit(1)
}

console.log(
  `\n✓ bundle-size budgets OK (initial=${fmtKb(initialGzip)}, total=${fmtKb(totalGzip)})`
)

// In GitHub Actions, append a Markdown report to the job summary so
// the Quality workflow shows the numbers without opening the log.
function writeStepSummary() {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) return
  const largest = sorted[0]
  const lines = [
    '### Bundle size',
    '',
    '| Measure | Gzipped | Budget |',
    '| --- | ---: | ---: |',
    `| Initial payload | ${fmtKb(initialGzip)} | ${INITIAL_PAYLOAD_BUDGET_KB} KB |`,
    `| Total bundle | ${fmtKb(totalGzip)} | ${TOTAL_BUNDLE_BUDGET_KB} KB |`,
    `| Largest chunk (${largest.name}) | ${fmtKb(largest.gzipBytes)} | ${SINGLE_CHUNK_BUDGET_KB} KB |`,
    '',
    failures.length === 0
      ? '✓ All budgets met.'
      : failures.map(f => `- ✗ ${f}`).join('\n'),
    '',
    ...comparison,
  ]
  appendFileSync(summaryPath, lines.join('\n'))
}

function fmtDelta(bytes, base) {
  const sign = bytes > 0 ? '+' : bytes < 0 ? '−' : '±'
  const pct =
    base > 0 ? ` (${sign}${((Math.abs(bytes) / base) * 100).toFixed(1)} %)` : ''
  return `${sign}${fmtKb(Math.abs(bytes))}${pct}`
}

// Compare with the baseline from `main`, if one was handed in. Logs the
// deltas, emits a GitHub warning on notable growth and returns Markdown
// lines for the job summary.
function compareWithBaseline() {
  if (!BASELINE) return []
  if (!existsSync(BASELINE)) {
    console.log(`\n(no baseline at ${BASELINE}, skipping comparison)`)
    return ['_No baseline from `main` yet, comparison skipped._', '']
  }
  const base = JSON.parse(readFileSync(BASELINE, 'utf8'))
  const keys = [
    ...new Set([...Object.keys(base.chunks), ...chunks.map(c => c.key)]),
  ].sort()
  const now = Object.fromEntries(chunks.map(c => [c.key, c.gzipBytes]))
  const rows = keys.map(key => {
    const before = base.chunks[key] ?? 0
    const after = now[key] ?? 0
    return { key, before, after, delta: after - before }
  })
  const totalDelta = totalGzip - base.totalGzip
  const initialDelta = initialGzip - base.initialGzip

  console.log('\nCompared with main:')
  console.log(`  total:   ${fmtDelta(totalDelta, base.totalGzip)}`)
  console.log(`  initial: ${fmtDelta(initialDelta, base.initialGzip)}`)
  for (const r of rows) {
    console.log(`  ${fmtDelta(r.delta, r.before).padStart(22)}   ${r.key}`)
  }

  const growth = base.totalGzip > 0 ? (totalDelta / base.totalGzip) * 100 : 0
  if (growth > GROWTH_WARN_PERCENT) {
    console.log(
      `::warning title=Bundle growth::Total gzipped bundle grew ${growth.toFixed(1)} % over main (${fmtDelta(totalDelta, base.totalGzip)}).`
    )
  }

  return [
    '#### Compared with `main`',
    '',
    '| Chunk | main | this build | Δ |',
    '| --- | ---: | ---: | ---: |',
    `| **Initial payload** | ${fmtKb(base.initialGzip)} | ${fmtKb(initialGzip)} | ${fmtDelta(initialDelta, base.initialGzip)} |`,
    `| **Total** | ${fmtKb(base.totalGzip)} | ${fmtKb(totalGzip)} | ${fmtDelta(totalDelta, base.totalGzip)} |`,
    ...rows.map(
      r =>
        `| ${r.key} | ${r.before ? fmtKb(r.before) : '–'} | ${r.after ? fmtKb(r.after) : '–'} | ${fmtDelta(r.delta, r.before)} |`
    ),
    '',
    growth > GROWTH_WARN_PERCENT
      ? `⚠ The total grew more than ${GROWTH_WARN_PERCENT} %.`
      : '',
    '',
  ]
}
