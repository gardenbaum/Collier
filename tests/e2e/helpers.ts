/// <reference types="webdriverio" />
/**
 * Shared helpers for the Collier E2E suite.
 *
 * `openFixtureWorkspace` is the single source of truth for the
 * "get the app to the fixture workspace" step. It exists because
 * the app persists the active workspace to localStorage (see
 * src/store/workspace-store.ts) and tauri-driver + WebKitWebDriver
 * keep the Tauri app's data dir alive across the wdio spec run --
 * so the first spec's "Use CWD" click is still visible to every
 * subsequent spec's app launch. Specs that hard-require
 * `data-testid="use-cwd-button"` therefore time out at 30s on
 * every spec after the first.
 *
 * The helper waits for EITHER the bootstrap button OR the issue
 * list to appear, then proceeds down whichever path is actually
 * open. Either way, by the time it returns the issue list view
 * is mounted and at least one row has rendered.
 *
 * `getCachedIssueField` is the read-from-cache counterpart to
 * the DOM-attribute waits every spec used to do. The DOM is a
 * *windowed* projection of the TanStack Query cache (only ~15
 * rows are mounted at a time by `@tanstack/react-virtual`), so a
 * test that polls `data-issue-status` for a row the virtualizer
 * has unmounted will burn its full timeout polling `null` even
 * when the watcher has already patched the cache. Reading the
 * cache directly via the page-context `queryClient` bypasses the
 * virtualizer entirely — the cache always holds every issue
 * regardless of what's in the DOM, and the watcher's batches
 * (`beads-watcher-batch`) patch it synchronously. The handle is exposed by `src/main.tsx` under
 * the build-time `VITE_E2E` flag (production builds do not ship
 * the handle).
 */

import { browser, $, $$ } from '@wdio/globals'

/**
 * Open the workspace switcher dropdown if it is not already open.
 *
 * Why this helper exists: the Radix DropdownMenu renders its content
 * in a portal appended to document.body. Once open, the menu overlay
 * sits on top of the trigger button, and WebdriverIO's element.click()
 * refuses to fire ("element not interactable" — the centre point is
 * owned by the portal, not the trigger). The retry loop burns ~10s per
 * attempt and times the suite out.
 *
 * We dispatch a real DOM `pointerdown` event via `browser.execute`
 * so we bypass the WebDriver interactability check AND hit the
 * Radix DropdownMenuTrigger handler, which listens exclusively for
 * `pointerdown` (NOT `click`) to toggle the menu open — see the
 * Radix source comment in the implementation below. We still gate on
 * the trigger's `data-state="open"` so we don't *toggle* an
 * already-open menu shut. After the click we wait for
 * `[data-testid="workspace-switcher-menu"]` to be displayed so
 * callers can assert against its contents without a race.
 */
export async function openWorkspaceSwitcher(): Promise<void> {
  // ponytail: read `data-state` and trigger via `browser.execute`
  // so the click happens in the page context — WebDriver's
  // `element.click()` refuses to fire when the Radix portal
  // overlays the trigger and the centre point is owned by the
  // menu, not the trigger button. We still gate on the trigger's
  // `data-state` so we don't *toggle* an already-open menu shut.
  const alreadyOpen = await browser.execute(
    () =>
      document
        .querySelector('[data-testid="workspace-switcher-trigger"]')
        ?.getAttribute('data-state') === 'open'
  )
  if (!alreadyOpen) {
    // Dispatch a real `pointerdown` event (NOT a synthetic
    // `element.click()`). Radix `DropdownMenuTrigger` listens
    // exclusively on `pointerdown` to toggle the menu — see
    // node_modules/@radix-ui/react-dropdown-menu/dist/index.mjs:
    //
    //   onPointerDown: composeEventHandlers(props.onPointerDown, (event) => {
    //     if (!disabled && event.button === 0 && event.ctrlKey === false) {
    //       context.onOpenToggle();
    //       if (!context.open) event.preventDefault();
    //     }
    //   })
    //
    // `trigger.click()` only fires a `click` event, so the menu
    // never opens — the post-workspace-switch re-open path of
    // the r9 spec was failing with "workspace-switcher-menu did
    // not appear within 5000ms" because of exactly this gap.
    // Dispatching `pointerdown` with the same options Radix
    // expects (button=0, ctrlKey=false, cancelable=true so the
    // `event.preventDefault()` inside Radix doesn't throw on an
    // un-cancelable event) reaches the handler.
    await browser.execute(() => {
      const trigger = document.querySelector(
        '[data-testid="workspace-switcher-trigger"]'
      ) as HTMLElement | null
      if (!trigger) return
      const event = new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: 1,
        ctrlKey: false,
        pointerType: 'mouse',
        isPrimary: true,
      })
      trigger.dispatchEvent(event)
    })
  }
  // Wait for the menu via `browser.execute` rather than wdio's
  // `$().waitForDisplayed`. The Radix portal sometimes re-mounts
  // the menu during the open animation; a wdio element handle
  // captured mid-mount has a stale WebDriver reference and
  // `waitForDisplayed` reports `still not displayed after 5000ms`.
  // Page-context DOM lookup re-queries on every iteration so a
  // transient remount just retries until the menu stabilises.
  await browser.waitUntil(
    async () =>
      (await browser.execute(
        () =>
          document.querySelector('[data-testid="workspace-switcher-menu"]') !==
          null
      )) === true,
    {
      timeout: 5_000,
      interval: 100,
      timeoutMsg: 'workspace-switcher-menu did not appear within 5000ms',
    }
  )
}

/**
 * Open the fixture workspace and wait for the first issue row to
 * render. `specLabel` is a short tag (e.g. "r1", "r3", "smoke")
 * used as a log prefix so the CI log clearly shows which spec
 * each line belongs to.
 *
 * Specs that need the full 25-issue fixture (not just one row)
 * should follow this with their own `browser.waitUntil` against
 * the `[data-testid="list-footer"]` text. Keeping that out of
 * this helper means the M0 smoke spec stays cheap.
 */
export async function openFixtureWorkspace(specLabel: string): Promise<void> {
  // Window title comes from tauri.conf.json -> app.windows[0].title
  // (and from index.html's <title>; both are "Collier"). Read
  // document.title via execute() because wdio 9's types dropped
  // the W3C getTitle shorthand -- both reach the same string in
  // a Tauri webview. Asserting on the title up front means a
  // spec failure that's actually "the app never launched" shows
  // up here with the right label, not buried in the row wait.
  // A fresh WebView2 session can attach before the first page has
  // loaded (title still ""), so give the page a moment.
  // WebView2 can attach the session to the hidden Quick Pane window
  // instead of the main one (seen on Windows): switch to the window
  // whose title is Collier.
  let title: unknown = ''
  await browser
    .waitUntil(
      async () => {
        title = await browser.execute(() => document.title)
        if (title === 'Quick Pane') {
          for (const handle of await browser.getWindowHandles()) {
            await browser.switchToWindow(handle)
            title = await browser.execute(() => document.title)
            if (title === 'Collier') break
          }
        }
        return title === 'Collier'
      },
      { timeout: 15_000, interval: 250 }
    )
    .catch(() => undefined)
  if (title !== 'Collier') {
    throw new Error(
      `[e2e:${specLabel}] expected window title "Collier" but got "${String(title)}" -- app likely failed to launch`
    )
  }

  // 1. Wait for either the bootstrap button OR the issue list view
  //    to be present in the DOM. Whichever shows up tells us
  //    whether the app is at the bootstrap screen (first spec of
  //    a fresh localStorage) or already inside a persisted
  //    workspace (every spec after the first in a single CI run).
  await browser.waitUntil(
    async () => {
      const useCwd = await $('[data-testid="use-cwd-button"]')
      const list = await $('[data-testid="issue-list-view"]')
      return (await useCwd.isExisting()) || (await list.isExisting())
    },
    {
      timeout: 30_000,
      interval: 250,
      timeoutMsg: 'neither bootstrap button nor issue list appeared within 30s',
    }
  )

  // 2. Click the bootstrap button only if it is present. If the
  //    app is already inside a persisted workspace (the common
  //    case for specs 2-5 in a CI run), proceed straight to
  //    waiting for the issue list.
  const useCwdButton = await $('[data-testid="use-cwd-button"]')
  if (await useCwdButton.isExisting()) {
    console.log(`[e2e:${specLabel}] clicking use-cwd-button (bootstrap path)`)
    await useCwdButton.click()
  } else {
    console.log(
      `[e2e:${specLabel}] already inside a workspace (persisted localStorage)`
    )
  }

  // 3. Wait for the React Query behind <IssueListView /> to mount.
  //    Xvfb start + Dolt cold-start is ~2-5s on CI; the first
  //    `bd list` call after that takes 5-30s.
  const list = await $('[data-testid="issue-list-view"]')
  await list.waitForDisplayed({ timeout: 30_000 })

  // 4. Log the loading / error / empty sibling states for CI
  //    diagnostics. The row wait below is what unblocks the test;
  //    if it never unblocks, these logs tell us whether we hit a
  //    real error, a slow load, or just an empty fixture.
  //    They come and go while the query runs, and WebKit answers a
  //    lookup of an element that is just being removed with "stale
  //    element reference", so a failed look must not fail the spec.
  try {
    const loading = await $('[data-testid="list-loading"]')
    const errorDiv = await $('[data-testid="list-error"]')
    const empty = await $('[data-testid="list-empty"]')
    if (await loading.isExisting()) {
      console.log(
        `[e2e:${specLabel}] list-loading is visible (query in flight)`
      )
    }
    if (await errorDiv.isExisting()) {
      const err = await errorDiv.getText()
      console.log(`[e2e:${specLabel}] list-error is visible: ${err}`)
    }
    if (await empty.isExisting()) {
      console.log(
        `[e2e:${specLabel}] list-empty is visible (query returned 0 issues)`
      )
    }
  } catch (error) {
    console.log(`[e2e:${specLabel}] list state changed while logging: ${error}`)
  }

  // 5. Reset the persisted filter selection to empty BEFORE the row
  //    wait. Each spec gets a fresh Tauri app launch but the
  //    localStorage (which lives in the Tauri data dir on disk) is
  //    shared across the wdio worker processes within a single CI
  //    run -- so an earlier spec's AND-composition test (r2-filters)
  //    leaves `status=[open] priority=[1]` persisted, and the next
  //    spec's first `bd list` query is then `bd list --all --status
  //    open --priority 1 --json`. That narrower query never resolves
  //    within 150s on the CI runner (Dolt's hot cache from the
  //    previous spec's subprocess apparently wedges the new one),
  //    so the first-row wait times out. Clicking `filter-clear-all`
  //    BEFORE the row wait is a no-op when no filter is active, and
  //    when a filter IS persisted it both clears the in-memory store
  //    AND writes the empty state back to localStorage (zustand
  //    persist middleware) so this spec's `bd list` (and the next
  //    spec's) fires with the empty filter. The clearAll click
  //    happens before the row wait intentionally: if the row wait
  //    times out anyway, the filter has still been cleared, so the
  //    NEXT spec starts clean.
  const clearAll = await $('[data-testid="filter-clear-all"]')
  if (await clearAll.isExisting()) {
    console.log(
      `[e2e:${specLabel}] clearing persisted filter (filter-clear-all exists)`
    )
    await clearAll.click()
    // Give the persisted clear a beat to flush before we hand off;
    // the React commit + the persist write are async.
    await browser
      .waitUntil(
        async () =>
          (await clearAll.isExisting()) && !(await clearAll.isDisplayed()),
        {
          timeout: 5_000,
          interval: 100,
          timeoutMsg: 'clearAll did not disappear',
        }
      )
      .catch(() => {
        // Best-effort: if the chip doesn't disappear (e.g. layout
        // quirk), the click still fired and the store is cleared.
      })
  }

  // 6. Wait for at least one issue row to mount before handing off.
  //    Every `bd` call is capped by the runner's 10s subprocess
  //    timeout (src-tauri/src/beads/runner.rs) and the list query
  //    retries once (src/lib/query-client.ts), so a list that never
  //    renders has surfaced as `list-error` well within 30s;
  //    steady-state is ~1-2s.
  await waitForFirstIssueRow(30_000)

  // Diagnostic: log the total count the footer reports and the
  // rendered row count. Specs that need the "full fixture"
  // assertion read the footer; this log makes a mismatch (e.g.
  // footer says 17 but the fixture seeded 25) visible in the CI
  // log without waiting for the assertion to time out.
  const footerText = await browser.execute(
    () =>
      document.querySelector('[data-testid="list-footer"]')?.textContent ?? null
  )
  const renderedRowCount = (await $$('[data-testid="issue-row"]')).length
  console.log(
    `[e2e:${specLabel}] post-open: footer="${String(footerText)}" renderedRows=${renderedRowCount}`
  )
  // The footer must sit inside the window (lj0.11): a fixed-height
  // row area once pushed it to y≈906 in a 780 px WebView2 viewport.
  const view = await browser.execute(() => {
    const rect = document
      .querySelector('[data-testid="list-footer"]')
      ?.getBoundingClientRect()
    return {
      h: window.innerHeight,
      bottom: rect === undefined ? null : rect.bottom,
    }
  })
  console.log(`[e2e:${specLabel}] footer view=${JSON.stringify(view)}`)
  if (view.bottom === null || view.bottom > view.h) {
    throw new Error(
      `[e2e:${specLabel}] list footer outside the window: ${JSON.stringify(view)}`
    )
  }
}

/**
 * The list footer's text from the DOM. WebDriver's getText() only
 * returns what it considers shown, which differs between WebKitGTK
 * and WebView2; the count in the footer is what the specs check.
 */
export async function listFooterText(): Promise<string> {
  const text = await browser.execute(
    () =>
      document.querySelector('[data-testid="list-footer"]')?.textContent ?? ''
  )
  return String(text)
}

/**
 * Close the issue detail drawer via its close button and wait until
 * the drawer has unmounted. The drawer renders a full-viewport
 * `fixed inset-0` backdrop that intercepts every click outside the
 * panel (e.g. the next test's sidebar click) for as long as it is
 * mounted, so a spec that opens the drawer must close it through
 * this helper before the next interaction.
 */
export async function closeIssueDetail(): Promise<void> {
  const closeButton = await $('[data-testid="issue-detail-close"]')
  await closeButton.waitForDisplayed({ timeout: 5_000 })
  await closeButton.click()
  await $('[data-testid="issue-detail-drawer"]').waitForExist({
    timeout: 5_000,
    reverse: true,
    timeoutMsg: 'issue detail drawer did not close within 5000ms',
  })
}

/**
 * `afterEach` cleanup: close the issue detail drawer if the test left
 * it mounted. A test that fails mid-way never reaches its own
 * `closeIssueDetail()`, and the drawer's backdrop then intercepts the
 * next test's first click ('element click intercepted'), turning one
 * failure into a cascade (Collier-40m).
 */
export async function closeIssueDetailIfOpen(): Promise<void> {
  if (await $('[data-testid="issue-detail-drawer"]').isExisting()) {
    await closeIssueDetail()
  }
}

const ISSUE_ROW_SELECTOR = '[data-testid="issue-row"]'

/**
 * Return every mounted issue row ordered by its virtualizer index
 * (`data-index`, rendered by `IssueListView`), i.e. top-to-bottom
 * list order.
 *
 * Neither DOM order nor `:nth-of-type()` is a reliable proxy for
 * list order: the virtualizer recycles/re-orders mounted rows as it
 * scrolls, and `:nth-of-type()` counts every sibling `<div>` in the
 * scroll container, so any extra wrapper silently shifts the index.
 */
export async function getRenderedIssueRows(): Promise<WebdriverIO.Element[]> {
  const rows = await $$(ISSUE_ROW_SELECTOR)
  const indexed = await Promise.all(
    Array.from(rows, async row => {
      const index = await row.getAttribute('data-index')
      if (index === null) {
        throw new Error('issue-row is missing its data-index attribute')
      }
      return { row, index: Number(index) }
    })
  )
  return indexed.sort((a, b) => a.index - b.index).map(({ row }) => row)
}

/**
 * Scroll the issue list until the row of `id` is mounted and in view.
 * The list is virtualised and fills the window (lj0.11), so a row
 * further down is not mounted until the list scrolls to it.
 */
export async function revealIssueRow(
  id: string,
  timeout = 5_000
): Promise<void> {
  await browser.waitUntil(
    async () =>
      browser.execute((rowId: string) => {
        const row = document.querySelector<HTMLElement>(
          `[data-testid="issue-row"][data-issue-id="${CSS.escape(rowId)}"]`
        )
        if (row !== null) {
          row.scrollIntoView({ block: 'nearest' })
          return true
        }
        const scroll = document.querySelector<HTMLElement>(
          '[data-testid="issue-list-scroll"]'
        )
        if (scroll === null) return false
        const atEnd =
          scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1
        scroll.scrollTop = atEnd
          ? 0
          : scroll.scrollTop + scroll.clientHeight * 0.8
        return false
      }, id),
    {
      timeout,
      interval: 150,
      timeoutMsg: `issue row ${id} never mounted in the list`,
    }
  )
}

/**
 * Wait until the issue list has at least one row mounted and the
 * top-most row (lowest `data-index`) is displayed, then return it.
 *
 * `$('[data-testid="issue-row"]')` is not an option: WebdriverIO's
 * strict `$()` throws as soon as more than one row matches, and
 * the virtualizer mounts ~15-20 rows at a time. `$$(...)[n]` past
 * the end only waits `waitforTimeout` (500ms), which is far too
 * short for the cold-start budget, so poll the row count here.
 */
export async function waitForFirstIssueRow(
  timeout: number
): Promise<WebdriverIO.Element> {
  let firstRow: WebdriverIO.Element | undefined
  await browser.waitUntil(
    async () => {
      ;[firstRow] = await getRenderedIssueRows()
      return firstRow !== undefined && (await firstRow.isDisplayed())
    },
    {
      timeout,
      interval: 250,
      timeoutMsg: `no issue row was displayed within ${timeout}ms`,
    }
  )
  if (firstRow === undefined) {
    throw new Error('waitForFirstIssueRow resolved without a row')
  }
  return firstRow
}

/**
 * Read an issue's field from the TanStack Query cache via the
 * page-context `queryClient` handle (exposed by `src/main.tsx`
 * under `import.meta.env.VITE_E2E === '1'`). Returns `null` when
 * the cache doesn't have the issue yet (spec needs to wait) or
 * when the handle isn't exposed (production build — would be a
 * test-environment misconfiguration).
 *
 * The cache key shape is `['beads', 'list', cwd]` where `cwd` is
 * the absolute path of the active workspace. We don't take `cwd`
 * as a parameter and instead iterate every list cache variant:
 * the active workspace's `cwd` is a runtime concern (localStorage
 * / workspace-switcher), and reading from any variant where the
 * issue exists is sufficient for the test's purpose (the spec is
 * asserting "this issue's field changed in the cache" — not
 * "this issue's field changed in the *active workspace's*
 * cache", which would just be an implementation detail of
 * `useWorkspaceList`). Falling back to iterating all list caches
 * makes the helper robust against fixture-path churn (e.g.
 * `/tmp` vs `/private/tmp` on macOS).
 *
 * The list cache stores `IssueRow[]` so we return either the
 * requested field (`status`, `priority`, …) or the whole issue.
 */
export interface CachedIssueLike {
  id: string
  status?: unknown
  priority?: unknown
  title?: unknown
}

export async function getCachedIssue(
  issueId: string
): Promise<CachedIssueLike | null> {
  return browser.execute((id: string) => {
    // The handle is set by `src/main.tsx` when
    // `import.meta.env.VITE_E2E === '1'`. In a production build
    // it's absent and the helper returns `null` — the spec should
    // fail with a clear "E2E handle not exposed" message rather
    // than a generic timeout.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const client = (globalThis as any).__collierQueryClient__ as
      | {
          getQueryCache: () => {
            getAll: () => {
              queryKey: readonly unknown[]
              state: { data: unknown }
            }[]
          }
        }
      | undefined
    if (!client) return null
    // The list is the workspace rows store (`src/lib/workspace-rows`),
    // exposed as `__collierRows__` for E2E builds.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = (globalThis as any).__collierRows__ as
      (() => CachedIssueLike[]) | undefined
    const row = rows?.().find(i => i.id === id)
    if (row) return row
    const queries = client.getQueryCache().getAll()
    for (const q of queries) {
      const key = q.queryKey
      // The list cache is `['beads', 'list', ...]` — see
      // `src/store/issue-filter-store.ts` and the
      // `useQuery({ queryKey: ['beads', 'list', cwd, filters] })`
      // call in `IssueListView.tsx`. The show cache is
      // `['beads', 'show', cwd, id]` — a list row (`IssueRow`) and a
      // detail (`Issue`) share the fields read here, so we accept
      // either.
      const isBeadsList =
        Array.isArray(key) && key[0] === 'beads' && key[1] === 'list'
      const isBeadsShow =
        Array.isArray(key) && key[0] === 'beads' && key[1] === 'show'
      if (!isBeadsList && !isBeadsShow) continue
      const data = q.state.data as
        CachedIssueLike[] | CachedIssueLike | undefined
      if (Array.isArray(data)) {
        const match = data.find(i => i.id === id)
        if (match) return match
      } else if (data && typeof data === 'object' && data.id === id) {
        return data
      }
    }
    return null
  }, issueId)
}

/** The sidebar area of each view (mirrors `AREA_VIEWS` in src/lib/navigation.ts). */
const VIEW_AREA: Record<string, string> = {
  attention: 'work',
  list: 'work',
  ready: 'work',
  blocked: 'work',
  search: 'work',
  status: 'plan',
  epic: 'plan',
  graph: 'plan',
  gates: 'plan',
  templates: 'plan',
  reports: 'plan',
  agents: 'agents',
  activity: 'agents',
  swarm: 'agents',
  worktree: 'agents',
  sync: 'repository',
  connections: 'repository',
  safety: 'repository',
  duplicates: 'repository',
  memories: 'repository',
  raw: 'tools',
}

/**
 * The sidebar button of `view` (Work-01 C). The sidebar lists only
 * the active area's views, so open the view's area first when the
 * button is not on screen.
 */
export async function sidebarView(view: string): Promise<WebdriverIO.Element> {
  const selector = `[data-testid="sidebar-view-${view}"]`
  if (!(await $(selector).isExisting())) {
    const area = VIEW_AREA[view]
    if (area === undefined) throw new Error(`no sidebar area for view ${view}`)
    const tab = await $(`[data-testid="sidebar-area-${area}"]`)
    await tab.waitForClickable({ timeout: 10_000 })
    await tab.click()
    await $(selector).waitForExist({ timeout: 5_000 })
  }
  return $(selector)
}
