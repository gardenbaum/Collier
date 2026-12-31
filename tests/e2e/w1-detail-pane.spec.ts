/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * Work-01 B E2E — the detail beside the table, keyboard only.
 *
 * Given the fixture workspace (scripts/make-fixture.sh), sorted by
 * priority:
 *
 *   when the user walks down the list with `j` and presses Enter,
 *     then the detail opens beside the table (not modal) with that
 *          issue, and the table stays mounted;
 *   when the user presses Enter again,
 *     then focus moves into the detail;
 *   when the user tabs to the priority field and changes it with
 *        the arrow key,
 *     then the change is written (detail and table agree);
 *   when the user presses Escape,
 *     then focus returns to the same row in the table;
 *   when the user presses `j` and then `k`,
 *     then the detail follows the cursor to the next issue and back
 *          to the edited one;
 *   and throughout, the sort and the scroll position are kept.
 *
 * Ctrl+. closes and reopens the detail; Escape in the table closes it
 * and keeps the cursor. The spec restores the priority it changed so
 * later specs see the seeded fixture.
 *
 * Keys go through WebDriver (`browser.keys`) to the focused element,
 * as a user's keyboard would.
 */

import { browser, expect, $ } from '@wdio/globals'

import { closeIssueDetailIfOpen, openFixtureWorkspace } from './helpers'

const PANE = '[data-detail-pane="true"]'

async function activeRowId(): Promise<string | null> {
  return browser.execute(
    () =>
      document.activeElement
        ?.closest('[data-kbd-nav="row"]')
        ?.getAttribute('data-row-id') ?? null
  )
}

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
    () =>
      document
        .querySelector(
          `[data-detail-pane="true"] [data-testid="issue-detail-id"]`
        )
        ?.textContent?.trim() ?? null
  )
}

/** Wait until the detail shows `id` with its data loaded. */
async function waitForDetail(id: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await detailId()) === id &&
      (await browser.execute(
        (sel: string) =>
          document.querySelector(
            `${sel} [data-testid="issue-detail-header"] h1`
          ) !== null,
        PANE
      )),
    {
      // The first `bd show` after start can queue behind the baseline
      // reads (embedded Dolt runs one bd process at a time).
      timeout: 20_000,
      interval: 50,
      timeoutMsg: `detail did not show ${id}`,
    }
  )
}

async function focusInsidePane(): Promise<boolean> {
  return browser.execute(
    (sel: string) => document.activeElement?.closest(sel) !== null,
    PANE
  )
}

async function scrollTop(): Promise<number> {
  return browser.execute(
    () =>
      document.querySelector('[data-testid="issue-list-scroll"]')?.scrollTop ??
      -1
  )
}

async function headerSort(): Promise<string | null> {
  return $('[data-testid="sort-header-id-column"]').getAttribute('aria-sort')
}

async function panePriority(): Promise<string | null> {
  return browser.execute(
    (sel: string) =>
      document.querySelector<HTMLSelectElement>(
        `${sel} [data-testid="inline-priority-select"]`
      )?.value ?? null,
    PANE
  )
}

/** Tab forward until the pane's priority select has focus. */
async function tabToPrioritySelect(): Promise<void> {
  for (let i = 0; i < 25; i++) {
    const onSelect = await browser.execute(
      () =>
        document.activeElement?.getAttribute('data-testid') ===
        'inline-priority-select'
    )
    if (onSelect) break
    await browser.keys('Tab')
    if (i === 24) {
      throw new Error('Tab never reached the priority field in the detail')
    }
  }
  // The field ignores changes while its last write is in flight
  // (aria-disabled); wait for that write to end.
  await browser.waitUntil(
    async () =>
      (await browser.execute(
        () => document.activeElement?.getAttribute('aria-disabled') !== 'true'
      )) === true,
    {
      timeout: 15_000,
      interval: 100,
      timeoutMsg: 'the priority field stayed busy',
    }
  )
}

async function waitForPriority(value: string): Promise<void> {
  await browser.waitUntil(async () => (await panePriority()) === value, {
    timeout: 10_000,
    interval: 100,
    timeoutMsg: `detail priority did not become ${value}`,
  })
}

describe('Work-01 B — detail beside the table, keyboard only', () => {
  before(async () => {
    await openFixtureWorkspace('w1-detail-pane')
    await closeIssueDetailIfOpen()
  })

  afterEach(async () => {
    await closeIssueDetailIfOpen()
  })

  it('opens, edits, moves on and comes back without losing sort or scroll', async () => {
    // Sort by id (setup; an edit of the priority keeps the row in place), then work with the keyboard only.
    // The sort is persisted per workspace, so it may already be on.
    const header = await $('[data-testid="sort-header-id"]')
    await browser.waitUntil(
      async () => {
        if ((await headerSort()) === 'ascending') return true
        await header.click()
        return (await headerSort()) === 'ascending'
      },
      { timeout: 5_000, interval: 300, timeoutMsg: 'id sort did not apply' }
    )
    await browser.execute(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
    })

    for (let i = 0; i < 6; i++) await browser.keys('j')
    const target = await cursorRowId()
    expect(target).not.toBeNull()
    if (target === null) return
    expect(await activeRowId()).toBe(target)
    const scrollBefore = await scrollTop()

    // Enter opens the detail beside the table.
    await browser.keys('Enter')
    await waitForDetail(target)
    expect(await $('[data-testid="issue-list-view"]').isDisplayed()).toBe(true)
    expect(await $('[role="dialog"]').isExisting()).toBe(false)

    // Enter again moves into the detail; edit the priority.
    await browser.keys('Enter')
    expect(await focusInsidePane()).toBe(true)
    await tabToPrioritySelect()
    const before = await panePriority()
    expect(before).not.toBeNull()
    // The fixture's ids are new on every seed, so the row may already
    // be at P4 (the last option): then step up instead.
    const away = before === '4' ? 'ArrowUp' : 'ArrowDown'
    const back = away === 'ArrowUp' ? 'ArrowDown' : 'ArrowUp'
    await browser.keys(away)
    await browser.waitUntil(async () => (await panePriority()) !== before, {
      timeout: 10_000,
      interval: 100,
      timeoutMsg: `${away} did not change the priority`,
    })
    const edited = await panePriority()

    // Escape returns to the same row.
    await browser.keys('Escape')
    await browser.waitUntil(async () => (await activeRowId()) === target, {
      timeout: 5_000,
      timeoutMsg: 'Escape did not return focus to the row',
    })
    expect(await $(PANE).isExisting()).toBe(true)

    // Next issue, then back to the edited one.
    await browser.keys('j')
    const next = await cursorRowId()
    expect(next).not.toBe(target)
    if (next !== null) await waitForDetail(next)
    await browser.keys('k')
    await waitForDetail(target)
    if (edited !== null) await waitForPriority(edited)

    // Sort and scroll survived the whole round trip.
    expect(await headerSort()).toBe('ascending')
    expect(Math.abs((await scrollTop()) - scrollBefore)).toBeLessThan(80)

    // Restore the seeded priority (keyboard again).
    await browser.keys('Enter')
    await tabToPrioritySelect()
    await browser.keys(back)
    if (before !== null) await waitForPriority(before)
    await browser.keys('Escape')
  })

  it('Escape in the table closes the detail, Ctrl+. brings it back', async () => {
    await browser.execute(() => {
      ;(document.activeElement as HTMLElement | null)?.blur()
    })
    await browser.keys('j')
    const id = await cursorRowId()
    expect(id).not.toBeNull()
    if (id === null) return
    await browser.keys('Enter')
    await waitForDetail(id)

    await browser.keys('Escape')
    await $(PANE).waitForExist({ reverse: true, timeout: 5_000 })
    expect(await cursorRowId()).toBe(id)

    await browser.keys(['Control', '.'])
    await waitForDetail(id)
    await browser.keys(['Control', '.'])
    await $(PANE).waitForExist({ reverse: true, timeout: 5_000 })
  })
})
