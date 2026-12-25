/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * Work-01 D E2E — find views and issues again, keyboard only, and
 * keep them over an app restart.
 *
 *   - `s` on the cursor row stars the issue: it shows under
 *     Favorites in the Work area.
 *   - Opening issues records a history: Ctrl+[ goes back, Ctrl+]
 *     forward, Alt+← back again.
 *   - A saved filter is applied with Alt+1 from another area and is
 *     renamed with F2.
 *   - After a restart of the app the favourite, the saved filter and
 *     the history are still there.
 *
 * The spec removes what it adds (favourite, saved filter, status
 * filter); the wdio `after` hook clears the stores as well.
 */

import { browser, expect, $ } from '@wdio/globals'

import { closeIssueDetailIfOpen, openFixtureWorkspace } from './helpers'

const PANE = '[data-detail-pane="true"]'

async function cursorRowId(): Promise<string | null> {
  return browser.execute(
    () =>
      document
        .querySelector('[data-kbd-nav="row"][data-row-selected="true"]')
        ?.getAttribute('data-row-id') ?? null
  )
}

async function detailId(): Promise<string | null> {
  return browser.execute(
    (pane: string) =>
      document
        .querySelector(`${pane} [data-testid="issue-detail-id"]`)
        ?.textContent?.trim() ?? null,
    PANE
  )
}

async function waitForDetail(id: string | null): Promise<void> {
  await browser.waitUntil(async () => (await detailId()) === id, {
    timeout: 20_000,
    interval: 100,
    timeoutMsg: `detail did not show ${String(id)}`,
  })
}

async function waitForCursor(): Promise<string> {
  let id: string | null = null
  await browser.waitUntil(
    async () => {
      id = await cursorRowId()
      return id !== null
    },
    { timeout: 5_000, interval: 100, timeoutMsg: 'no cursor row' }
  )
  return id as unknown as string
}

async function focusBody(): Promise<void> {
  await browser.execute(() => {
    ;(document.activeElement as HTMLElement | null)?.blur()
  })
}

/** Wait past the history's coalescing window (800 ms). */
const settle = () => browser.pause(1_100)

describe('Work-01 D — favourites, history, saved filters', () => {
  let first = ''
  let second = ''

  before(async () => {
    await openFixtureWorkspace('w3-find-again')
    await closeIssueDetailIfOpen()
  })

  it('stars the cursor row with s', async () => {
    await focusBody()
    await browser.keys('j')
    first = await waitForCursor()
    await browser.keys('s')
    const favourite = await $(`[data-testid="sidebar-favorite-${first}"]`)
    await favourite.waitForExist({ timeout: 5_000 })
    // The detail's star agrees once the issue is open.
    await browser.keys('Enter')
    await waitForDetail(first)
    const star = await $(`${PANE} [data-testid="issue-detail-favorite"]`)
    await star.waitForExist({ timeout: 10_000 })
    expect(await star.getAttribute('aria-pressed')).toBe('true')
  })

  it('goes back and forward through opened issues', async () => {
    await settle()
    await focusBody()
    await browser.keys('j')
    second = await waitForCursor()
    expect(second).not.toBe(first)
    await waitForDetail(second)
    await settle()

    await browser.keys(['Control', '['])
    await waitForDetail(first)
    await browser.keys(['Control', ']'])
    await waitForDetail(second)
    await browser.keys(['Alt', 'ArrowLeft'])
    await waitForDetail(first)
    expect(await $('[data-testid="history-forward"]').isEnabled()).toBe(true)
  })

  it('applies a saved filter with Alt+1 and renames it with F2', async () => {
    await closeIssueDetailIfOpen()
    await $('[data-testid="sidebar-filter-status-chip-open"]').click()
    const save = await $('[data-testid="sidebar-saved-view-save"]')
    await save.waitForExist({ timeout: 5_000 })
    await save.click()
    const name = await $('[data-testid="sidebar-saved-view-name"]')
    await name.waitForExist({ timeout: 5_000 })
    await browser.pause(200)
    await name.click()
    await browser.keys('Status'.split(''))
    await browser.keys('Enter')
    await $('[data-testid="sidebar-saved-view-Status"]').waitForExist({
      timeout: 5_000,
    })
    // Clear the filter, leave for Plan, come back with Alt+1.
    await $('[data-testid="sidebar-filter-status-chip-open"]').click()
    await browser.keys(['Control', 'Shift', '2'])
    await $('[data-testid="sidebar-area-panel-plan"]').waitForExist({
      timeout: 5_000,
    })
    await focusBody()
    await browser.keys(['Alt', '1'])
    await $('[data-testid="issue-list-view"]').waitForDisplayed({
      timeout: 10_000,
    })
    await browser.keys(['Control', 'Shift', '1'])
    const chip = await $('[data-testid="sidebar-filter-status-chip-open"]')
    await chip.waitForExist({ timeout: 5_000 })
    expect(await chip.getAttribute('aria-pressed')).toBe('true')

    // F2 on the saved filter renames it.
    await browser.execute(() => {
      document
        .querySelector<HTMLElement>('[data-testid="sidebar-saved-view-Status"]')
        ?.focus()
    })
    await browser.keys('F2')
    const rename = await $('[data-testid="sidebar-saved-view-rename-input"]')
    await rename.waitForExist({ timeout: 5_000 })
    await browser.keys('Mein Filter'.split(''))
    await browser.keys('Enter')
    await $('[data-testid="sidebar-saved-view-Mein Filter"]').waitForExist({
      timeout: 5_000,
    })
  })

  it('keeps favourites, saved filters and history over a restart', async () => {
    await browser.reloadSession()
    await openFixtureWorkspace('w3-find-again (restarted)')
    await $(`[data-testid="sidebar-favorite-${first}"]`).waitForExist({
      timeout: 10_000,
    })
    expect(
      await $('[data-testid="sidebar-saved-view-Mein Filter"]').isExisting()
    ).toBe(true)
    const back = await $('[data-testid="history-back"]')
    await browser.waitUntil(async () => back.isEnabled(), {
      timeout: 5_000,
      timeoutMsg: 'history back not available after restart',
    })

    // Clean up: unstar, drop the saved filter, clear the status chip.
    await $(`[data-testid="sidebar-favorite-${first}"]`).click()
    await waitForDetail(first)
    await $(`${PANE} [data-testid="issue-detail-favorite"]`).click()
    await $(`[data-testid="sidebar-favorite-${first}"]`).waitForExist({
      reverse: true,
      timeout: 5_000,
    })
    await browser.execute(() => {
      document
        .querySelector<HTMLElement>(
          '[data-testid="sidebar-saved-view-Mein Filter"]'
        )
        ?.focus()
    })
    await browser.keys('Delete')
    await $('[data-testid="sidebar-saved-view-Mein Filter"]').waitForExist({
      reverse: true,
      timeout: 5_000,
    })
    const chip = await $('[data-testid="sidebar-filter-status-chip-open"]')
    if ((await chip.getAttribute('aria-pressed')) === 'true') await chip.click()
    await closeIssueDetailIfOpen()
  })
})
