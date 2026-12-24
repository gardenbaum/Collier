/// <reference types="mocha" />
/**
 * App and WebView memory in a long run (Collier-8jw). Drives the
 * built desktop app under Xvfb for COLLIER_APP_MEMORY_MINUTES: it
 * cycles the main views, opens and closes issue details and changes
 * an issue from the terminal so the watcher keeps reading, and samples
 * the resident memory of the app and its WebKit processes every
 * COLLIER_APP_MEMORY_INTERVAL seconds. The report goes to
 * COLLIER_APP_MEMORY_OUT (JSON); endurance.yml prints its summary.
 *
 * Not part of the normal e2e run: wdio.conf.ts only picks up specs
 * directly in tests/e2e. Run it with tests/e2e/app-memory/wdio.conf.ts.
 */
import { execFileSync } from 'node:child_process'
import { browser } from '@wdio/globals'
import { writeFileSync } from 'node:fs'
import { openFixtureWorkspace } from '../helpers'
import {
  measure,
  readProcesses,
  summarize,
  type MemorySample,
} from './proc-memory'

const MINUTES = Number(process.env.COLLIER_APP_MEMORY_MINUTES ?? '5')
const INTERVAL_S = Number(process.env.COLLIER_APP_MEMORY_INTERVAL ?? '30')
const OUT = process.env.COLLIER_APP_MEMORY_OUT ?? '/tmp/app-memory.json'
const WORKSPACE = process.env.COLLIER_APP_MEMORY_WORKSPACE ?? process.cwd()
const VIEWS = ['list', 'graph', 'activity', 'reports', 'status', 'agents']

const env = { ...process.env }
delete env.BD_SYNC_REMOTE

const click = (selector: string) =>
  browser.execute(sel => {
    const el = document.querySelector(sel) as HTMLElement | null
    el?.click()
    return el !== null
  }, selector)

describe('app memory (Collier-8jw)', () => {
  it(`samples app and WebView memory for ${MINUTES} minutes`, async () => {
    await openFixtureWorkspace('app-memory')
    const ids = await browser.execute(() =>
      Array.from(document.querySelectorAll('[data-testid="issue-row"]'))
        .map(row => row.getAttribute('data-issue-id'))
        .filter((id): id is string => id !== null)
        .slice(0, 5)
    )
    if (ids.length === 0) throw new Error('no issue rows to open')

    const started = Date.now()
    const deadline = started + MINUTES * 60_000
    const samples: MemorySample[] = []
    let nextSample = started
    let cycle = 0
    while (Date.now() < deadline) {
      if (Date.now() >= nextSample) {
        const sample = measure(
          readProcesses(),
          Math.round((Date.now() - started) / 1000)
        )
        if (sample) samples.push(sample)
        nextSample += INTERVAL_S * 1000
      }
      const view = VIEWS[cycle % VIEWS.length] as string
      await click(`[data-testid="sidebar-view-${view}"]`)
      await browser.pause(1500)
      if (view === 'list') {
        const id = ids[cycle % ids.length] as string
        await click(`[data-testid="issue-row"][data-issue-id="${id}"]`)
        await browser.pause(1500)
        await browser.keys('Escape')
        // A change from outside: the watcher reads and the views refetch.
        execFileSync('bd', ['update', id, '--priority', String(cycle % 4)], {
          cwd: WORKSPACE,
          env,
          stdio: 'ignore',
        })
      }
      cycle += 1
    }
    const last = measure(
      readProcesses(),
      Math.round((Date.now() - started) / 1000)
    )
    if (last) samples.push(last)
    if (samples.length === 0)
      throw new Error('the collier process was never found')

    const report = {
      minutes: MINUTES,
      intervalSeconds: INTERVAL_S,
      cycles: cycle,
      samples,
      app: summarize(samples.map(s => s.appKb)),
      webkit: summarize(samples.map(s => s.webkitKb)),
      total: summarize(samples.map(s => s.totalKb)),
      maxProcesses: Math.max(...samples.map(s => s.processes)),
    }
    writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`)
    console.log(
      `[app-memory] ${samples.length} samples, ${cycle} cycles, total ${report.total?.first} → ${report.total?.last} kB (growth ${report.total?.growthPct} %)`
    )
  })
})
