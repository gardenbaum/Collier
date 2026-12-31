/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * Tempo-01 package 7b E2E — two views side by side.
 *
 *   - Ctrl+\ splits: the list on the left (active, framed), the
 *     board on the right.
 *   - Ctrl+Alt+→ makes the right half active; a status chip in the
 *     sidebar then filters only the right half.
 *   - A click into the left half makes it active again, with its own
 *     filter (none).
 *   - Ctrl+\ joins the halves back into one view.
 */

import { browser, expect, $, $$ } from '@wdio/globals'

import { closeIssueDetailIfOpen, openFixtureWorkspace } from './helpers'

async function activeHalf(): Promise<string | null> {
  return browser.execute(
    () =>
      document
        .querySelector('[data-half-active="true"]')
        ?.getAttribute('data-testid') ?? null
  )
}

async function boardCards(): Promise<number> {
  return browser.execute(
    () =>
      document.querySelectorAll(
        '[data-testid="split-half-right"] [data-testid^="board-card-"]'
      ).length
  )
}

async function waitFor(check: () => Promise<boolean>, what: string) {
  await browser.waitUntil(check, {
    timeout: 10_000,
    interval: 100,
    timeoutMsg: what,
  })
}

describe('Tempo-01 package 7b — split view', () => {
  before(async () => {
    await openFixtureWorkspace('w5-split-view')
    await closeIssueDetailIfOpen()
  })

  after(async () => {
    // Leave the list as one view behind for the next spec: join from
    // the left half (the list), whatever failed above.
    if (await $('[data-testid="split-view"]').isExisting()) {
      await browser.keys(['Control', 'Alt', 'ArrowLeft'])
      await browser.keys(['Control', '\\'])
    }
  })

  it('splits into list and board, and filters each half on its own', async () => {
    await browser.keys(['Control', '\\'])
    await $('[data-testid="split-view"]').waitForExist({ timeout: 5_000 })
    expect(await activeHalf()).toBe('split-half-left')
    await $(
      '[data-testid="split-half-right"] [data-testid="issue-board-view"]'
    ).waitForExist({ timeout: 10_000 })
    await waitFor(async () => (await boardCards()) > 0, 'board shows cards')
    const before = await boardCards()

    await browser.keys(['Control', 'Alt', 'ArrowRight'])
    await waitFor(
      async () => (await activeHalf()) === 'split-half-right',
      'right half active'
    )
    await $('[data-testid="sidebar-filter-status-chip-closed"]').click()
    await waitFor(
      async () => (await boardCards()) < before,
      'the right half is filtered'
    )
    const leftRows = await browser.execute(
      () =>
        document.querySelectorAll(
          '[data-testid="split-half-left"] [data-testid="issue-row"]'
        ).length
    )
    expect(leftRows).toBeGreaterThan(0)

    // A click into the left half makes it active, with no filter. Click
    // the ID cell: the row's centre can land on the status cell, whose
    // select (now as wide as the status name) would take the click.
    await (
      await $$(
        '[data-testid="split-half-left"] [data-testid="issue-row"] [data-column="id"]'
      )
    )[0]?.click()
    await waitFor(
      async () => (await activeHalf()) === 'split-half-left',
      'left half active after a click'
    )
    expect(
      await $('[data-testid="sidebar-filter-status-chip-closed"]').getAttribute(
        'aria-pressed'
      )
    ).not.toBe('true')
    await closeIssueDetailIfOpen()

    // Back on the right, clear its filter for the next spec.
    await browser.keys(['Control', 'Alt', 'ArrowRight'])
    await waitFor(
      async () => (await activeHalf()) === 'split-half-right',
      'right half active again'
    )
    await $('[data-testid="sidebar-filter-status-chip-closed"]').click()
    await waitFor(
      async () => (await boardCards()) === before,
      'right filter cleared'
    )
  })

  it('joins the halves with Ctrl+\\, keeping the active half', async () => {
    // The right half (the board) is active.
    await browser.keys(['Control', '\\'])
    await waitFor(
      async () => !(await $('[data-testid="split-view"]').isExisting()),
      'one view again'
    )
    await $('[data-testid="issue-board-view"]').waitForExist({
      timeout: 5_000,
    })
    // Back to the list for the next spec.
    await $('[data-testid="issue-layout-list"]').click()
    await $('[data-testid="issue-list-view"]').waitForExist({
      timeout: 5_000,
    })
  })
})
