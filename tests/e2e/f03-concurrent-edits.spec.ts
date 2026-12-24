/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * Collier-Native-01 F03: concurrent edits as a desktop scenario.
 *
 * Two isolated workspaces (`/tmp/e2e-f03-a`, `/tmp/e2e-f03-b`, five
 * issues each, seeded and registered by e2e.yml) so no other spec
 * sees the writes. One seeded run combines:
 *
 *   - an external bd author on A (title change, one comment, a gate),
 *   - a local inline priority edit on another issue of A,
 *   - the gate type filter switched on and off,
 *   - a switch A → B → A while both writes are in flight.
 *
 * Synchronisation uses signals only: the external author is a child
 * process whose exit is awaited, the local edit is done when bd shows
 * it, and the app is done when its caches equal bd. Fixed sleeps are
 * never the only wait.
 *
 * Then the app must agree with bd: the A list cache, the gate cache,
 * the board and the detail drawer show what `bd list` / `bd show`
 * show; the comment exists once; no B issue appears under A.
 *
 * `F03_SEED` picks the issues and the new priority; the seed is
 * printed so a failure can be replayed. The e2e-stress job runs this
 * spec ten times (F03_REPEAT) on demand.
 */
import { browser, expect, $ } from '@wdio/globals'
import { execFile, execFileSync } from 'node:child_process'

import { openFixtureWorkspace, openWorkspaceSwitcher } from './helpers'

const A = '/tmp/e2e-f03-a'
const B = '/tmp/e2e-f03-b'
const SEED = Number(process.env.F03_SEED ?? Date.now() % 1_000_000)

interface BdIssue {
  id: string
  title: string
  status: string
  priority: number
  issue_type?: string
}

/** Small deterministic PRNG (mulberry32) for the seeded choices. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

function bdEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, BD_JSON_ENVELOPE: '1' }
  delete env.BD_SYNC_REMOTE
  return env
}

function bdJson<T>(cwd: string, args: string[]): T {
  const out = execFileSync('bd', [...args, '--json'], {
    cwd,
    encoding: 'utf8',
    env: bdEnv(),
  })
  const parsed = JSON.parse(out) as T | { data: T }
  return (
    parsed !== null && typeof parsed === 'object' && 'data' in parsed
      ? parsed.data
      : parsed
  ) as T
}

/** Run bd in the background; resolves when the process exits. */
function bdAsync(cwd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('bd', args, { cwd, env: bdEnv() }, error =>
      error ? reject(error) : resolve()
    )
  })
}

const norm = (i: BdIssue) => `${i.id}|${i.title}|${i.status}|${i.priority}`

/** Every list cache entry for `cwd`: [filters, rows]. */
async function listCaches(cwd: string): Promise<[unknown, BdIssue[]][]> {
  return browser.execute((repo: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = (globalThis as any).__collierQueryClient__
    if (!client) return []
    // The unfiltered list is the workspace rows store; filtered
    // variants (if any) are query cache entries.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = (globalThis as any).__collierRows__
    const store = rows === undefined ? [] : [[{}, rows(repo)]]
    return store.concat(
      client
        .getQueryCache()
        .getAll()
        .filter(
          (q: { queryKey: unknown[] }) =>
            q.queryKey[0] === 'beads' &&
            q.queryKey[1] === 'list' &&
            q.queryKey[2] === repo
        )
        .map((q: { queryKey: unknown[]; state: { data: unknown } }) => [
          q.queryKey[3] ?? null,
          Array.isArray(q.state.data) ? q.state.data : [],
        ])
    )
  }, cwd) as Promise<[unknown, BdIssue[]][]>
}

/** The unfiltered list cache for `cwd` (filters `{}`), if loaded. */
async function unfilteredList(cwd: string): Promise<BdIssue[] | null> {
  const entries = await listCaches(cwd)
  const hit = entries.find(
    ([filters]) =>
      filters !== null &&
      typeof filters === 'object' &&
      Object.keys(filters).length === 0
  )
  return hit ? hit[1] : null
}

async function switchTo(path: string): Promise<void> {
  await openWorkspaceSwitcher()
  const clicked = await browser.execute((target: string) => {
    const match = Array.from(
      document.querySelectorAll('[data-testid="workspace-switcher-item"]')
    ).find(r => r.getAttribute('data-workspace-path') === target)
    if (match instanceof HTMLElement) {
      match.click()
      return true
    }
    return false
  }, path)
  if (!clicked) {
    throw new Error(
      `[f03] ${path} is not in the workspace switcher; e2e.yml must register it`
    )
  }
}

/** Switch the gate type filter on or off (idempotent). */
async function setGateFilter(on: boolean): Promise<void> {
  const selector = '[data-testid="sidebar-filter-type-chip-gate"]'
  await $(selector).waitForExist({ timeout: 5_000 })
  await browser.execute(
    (sel: string, want: boolean) => {
      const el = document.querySelector(sel)
      if (
        el instanceof HTMLElement &&
        (el.dataset.active === 'true') !== want
      ) {
        el.click()
      }
    },
    selector,
    on
  )
  await browser.waitUntil(
    async () =>
      (await browser.execute(
        (sel: string) =>
          document.querySelector(sel)?.getAttribute('data-active'),
        selector
      )) === String(on),
    { timeout: 5_000, timeoutMsg: `[f03] gate filter never turned ${on}` }
  )
}

describe('Collier-Native-01 F03 concurrent edits', () => {
  before(async () => {
    console.info(`[f03] seed ${SEED} (replay with F03_SEED=${SEED})`)
    await openFixtureWorkspace('f03')
    await switchTo(A)
    await browser.waitUntil(
      async () => (await unfilteredList(A))?.length === 5,
      { timeout: 20_000, interval: 200, timeoutMsg: '[f03] A never loaded' }
    )
  })

  // Leave the app as the other specs expect it: default workspace,
  // no filter, list layout, no drawer.
  after(async () => {
    await browser.keys('Escape').catch(() => undefined)
    await setGateFilter(false).catch(() => undefined)
    await $('[data-testid="issue-layout-list"]')
      .then(b => b.click())
      .catch(() => undefined)
    await switchTo('/tmp/e2e-workspace')
    await browser.waitUntil(
      async () => (await unfilteredList('/tmp/e2e-workspace'))?.length === 25,
      {
        timeout: 20_000,
        interval: 200,
        timeoutMsg: '[f03] the default workspace never came back',
      }
    )
  })

  it('ends with list, gates, board and detail equal to bd', async () => {
    const random = rng(SEED)
    const issues = bdJson<BdIssue[]>(A, ['list', '--all'])
    const pick = (): BdIssue => {
      const issue = issues[Math.floor(random() * issues.length)]
      if (!issue) throw new Error('[f03] workspace A has no issues')
      return issue
    }
    const external = pick()
    let local = pick()
    while (local.id === external.id) local = pick()
    const priorities = ['0', '1', '2', '3', '4'].filter(
      p => p !== String(local.priority)
    )
    const newPriority =
      priorities[Math.floor(random() * priorities.length)] ?? '0'
    const marker = `f03-${SEED}`
    console.info(
      `[f03] external ${external.id}, local ${local.id} -> P${newPriority}`
    )

    // External author: one process chain, started before the local edit.
    const author = (async () => {
      await bdAsync(A, ['update', external.id, '--title', `ext ${marker}`])
      await bdAsync(A, ['comments', 'add', external.id, `comment ${marker}`])
      await bdAsync(A, [
        'gate',
        'create',
        '--blocks',
        external.id,
        '--reason',
        marker,
      ])
    })()

    // Local inline edit on the mounted row of `local`.
    await browser.waitUntil(
      async () =>
        browser.execute(
          (id: string) =>
            document.querySelector(
              `[data-testid="issue-row"][data-issue-id="${CSS.escape(id)}"]`
            ) !== null,
          local.id
        ),
      { timeout: 10_000, timeoutMsg: `[f03] row ${local.id} never mounted` }
    )
    await browser.execute(
      (id: string, priority: string) => {
        const row = document.querySelector(
          `[data-testid="issue-row"][data-issue-id="${CSS.escape(id)}"]`
        )
        const select = row?.querySelector(
          '[data-testid="inline-priority-select"]'
        ) as HTMLSelectElement | null
        if (!select) throw new Error('inline-priority-select not found')
        Object.getOwnPropertyDescriptor(
          window.HTMLSelectElement.prototype,
          'value'
        )?.set?.call(select, priority)
        select.dispatchEvent(new Event('change', { bubbles: true }))
      },
      local.id,
      newPriority
    )

    // Gate filter on, then A → B → A while both writes are in flight.
    await setGateFilter(true)
    await switchTo(B)
    await browser.waitUntil(
      async () => (await unfilteredList(B))?.length === 5,
      { timeout: 20_000, interval: 200, timeoutMsg: '[f03] B never loaded' }
    )
    await switchTo(A)

    // Signals: the author exited, bd shows the local edit.
    await author
    await browser.waitUntil(
      async () => {
        const [shown] = bdJson<BdIssue[]>(A, ['show', local.id])
        return String(shown?.priority) === newPriority
      },
      {
        timeout: 15_000,
        interval: 250,
        timeoutMsg: '[f03] local edit never reached bd',
      }
    )

    // Gates (filter still on, so the gate query is live): the gate
    // cache holds exactly what bd lists as gates.
    const bdGates = bdJson<BdIssue[]>(A, ['list', '--all', '--type', 'gate'])
    expect(bdGates.length).toBeGreaterThan(0)
    await browser.waitUntil(
      async () => {
        const gateEntry = (await listCaches(A)).find(([filters]) =>
          JSON.stringify(filters ?? {}).includes('gate')
        )
        const cached = (gateEntry?.[1] ?? []).map(g => g.id).sort()
        return (
          JSON.stringify(cached) ===
          JSON.stringify(bdGates.map(g => g.id).sort())
        )
      },
      { timeout: 15_000, interval: 250, timeoutMsg: '[f03] gate cache != bd' }
    )

    await setGateFilter(false)

    // The app converges on bd.
    const expected = () =>
      bdJson<BdIssue[]>(A, ['list', '--all']).map(norm).sort()
    let lastSeen: string[] = []
    await browser
      .waitUntil(
        async () => {
          lastSeen = ((await unfilteredList(A)) ?? []).map(norm).sort()
          return JSON.stringify(lastSeen) === JSON.stringify(expected())
        },
        {
          timeout: 20_000,
          interval: 250,
          timeoutMsg: '[f03] the A list never matched bd',
        }
      )
      .catch(error => {
        console.error(
          `[f03] seed ${SEED}\n  app: ${lastSeen.join('\n       ')}\n  bd:  ${expected().join('\n       ')}`
        )
        throw error
      })

    // No data from B under A, in any A cache.
    const bIds = new Set(
      bdJson<BdIssue[]>(B, ['list', '--all']).map(issue => issue.id)
    )
    for (const [, rows] of await listCaches(A)) {
      for (const row of rows) expect(bIds.has(row.id)).toBe(false)
    }

    // The comment exists exactly once.
    const comments = bdJson<{ text: string }[]>(A, ['comments', external.id])
    expect(comments.filter(c => c.text.includes(marker))).toHaveLength(1)

    // Detail: the external title shows in the drawer.
    await browser.execute((id: string) => {
      const row = document.querySelector(
        `[data-testid="issue-row"][data-issue-id="${CSS.escape(id)}"]`
      )
      if (row instanceof HTMLElement) row.click()
    }, external.id)
    const detail = await $('[data-testid="issue-detail-view"]')
    await detail.waitForDisplayed({ timeout: 10_000 })
    await browser.waitUntil(
      async () => (await detail.getText()).includes(`ext ${marker}`),
      { timeout: 10_000, timeoutMsg: '[f03] detail shows a stale title' }
    )

    await browser.keys('Escape')

    // Board: each column holds as many cards as bd has issues in it.
    const byStatus = new Map<string, number>()
    for (const issue of bdJson<BdIssue[]>(A, ['list', '--all'])) {
      byStatus.set(issue.status, (byStatus.get(issue.status) ?? 0) + 1)
    }
    await $('[data-testid="issue-layout-board"]').then(b => b.click())
    try {
      await browser.waitUntil(
        async () => {
          const shown = await browser.execute(() =>
            Array.from(
              document.querySelectorAll('[data-testid^="board-column-"]')
            )
              .filter(c => !c.getAttribute('data-testid')?.includes('scroll'))
              .map(c => [
                c.getAttribute('data-testid')?.replace('board-column-', ''),
                Number(c.querySelector('.tabular-nums')?.textContent ?? 0),
              ])
          )
          return [...byStatus].every(([status, count]) =>
            shown.some(([s, n]) => s === status && n === count)
          )
        },
        { timeout: 10_000, interval: 250, timeoutMsg: '[f03] board != bd' }
      )
    } finally {
      await $('[data-testid="issue-layout-list"]').then(b => b.click())
    }
  })
})
