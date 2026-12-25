/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * Work-01 C E2E — five areas and the palette's issue search,
 * keyboard only.
 *
 *   - Ctrl+Shift+2 opens Plan: the sidebar lists Plan's views, the
 *     filter chips are gone; Ctrl+Shift+1 returns to Work with its
 *     views and the chips.
 *   - In the area tablist, the arrow keys move between the areas.
 *   - Each area remembers its last view.
 *   - Ctrl+K, a few letters of an issue title, Enter: the issue opens
 *     in the detail beside the list.
 *   - The workspace menu holds no tool views any more.
 */

import { browser, expect, $ } from '@wdio/globals'

import { closeIssueDetailIfOpen, openFixtureWorkspace } from './helpers'

async function selectedArea(): Promise<string | null> {
  return browser.execute(
    () =>
      document
        .querySelector('[data-testid="sidebar-areas"] [aria-selected="true"]')
        ?.getAttribute('data-testid') ?? null
  )
}

async function waitForArea(area: string): Promise<void> {
  await browser.waitUntil(
    async () => (await selectedArea()) === `sidebar-area-${area}`,
    { timeout: 5_000, interval: 100, timeoutMsg: `area ${area} not selected` }
  )
}

describe('Work-01 C — areas and palette issue search', () => {
  before(async () => {
    await openFixtureWorkspace('w2-areas')
    await closeIssueDetailIfOpen()
  })

  afterEach(async () => {
    await closeIssueDetailIfOpen()
  })

  it('switches areas with Ctrl+Shift+digit and the arrow keys', async () => {
    await browser.keys(['Control', 'Shift', '2'])
    await waitForArea('plan')
    expect(await $('[data-testid="sidebar-view-graph"]').isExisting()).toBe(
      true
    )
    expect(await $('[data-testid="sidebar-view-list"]').isExisting()).toBe(
      false
    )
    expect(
      await $('[data-testid="sidebar-filter-status-chip-open"]').isExisting()
    ).toBe(false)

    // Plan remembers the graph.
    await $('[data-testid="sidebar-view-graph"]').click()
    await browser.keys(['Control', 'Shift', '1'])
    await waitForArea('work')
    expect(await $('[data-testid="sidebar-view-list"]').isExisting()).toBe(true)
    await browser.keys(['Control', 'Shift', '2'])
    await waitForArea('plan')
    expect(
      await $('[data-testid="sidebar-view-graph"]').getAttribute('data-active')
    ).toBe('true')

    // Arrow keys inside the tablist.
    await $('[data-testid="sidebar-area-plan"]').click()
    await browser.keys('ArrowRight')
    await waitForArea('agents')
    expect(
      await browser.execute(() =>
        document.activeElement?.getAttribute('data-testid')
      )
    ).toBe('sidebar-area-agents')
    await browser.keys('Home')
    await waitForArea('work')
    await $('[data-testid="sidebar-view-list"]').click()
  })

  it('finds an issue by title in the palette and opens it beside the list', async () => {
    // The first row's title, from bd through the app's own command.
    const title = await browser.execute(async () => {
      const id = document
        .querySelector('[data-testid="issue-row"]')
        ?.getAttribute('data-row-id')
      const raw = localStorage.getItem('collier-workspace')
      const cwd = raw ? (JSON.parse(raw).state?.repoPath as string) : null
      if (!id || !cwd) return null
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const invoke = (window as any).__TAURI_INTERNALS__.invoke
      const issue = await invoke('bd_show', { cwd, id })
      return (issue?.title as string | undefined) ?? null
    })
    expect(title).not.toBeNull()
    if (title === null) return
    const query = title.trim().slice(0, 12)

    await browser.keys(['Control', 'k'])
    const input = await $('[cmdk-input]')
    await input.waitForDisplayed({ timeout: 5_000 })
    await browser.keys(query.split(''))
    const hit = await $('[data-testid="palette-issue-result"]')
    await hit.waitForExist({ timeout: 5_000 })
    const id = await hit.getAttribute('data-issue-id')

    await browser.keys('Enter')
    await browser.waitUntil(
      async () =>
        (await browser.execute(
          () =>
            document
              .querySelector(
                '[data-detail-pane="true"] [data-testid="issue-detail-id"]'
              )
              ?.textContent?.trim() ?? null
        )) === id,
      { timeout: 10_000, timeoutMsg: 'palette did not open the issue' }
    )
    expect(await $('[data-testid="issue-list-view"]').isDisplayed()).toBe(true)
  })
})
