/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * Tempo-01 package 7 E2E — issue tabs in the detail's header.
 *
 *   - Enter opens the cursor row in the preview tab; j moves it on,
 *     the same tab shows the next issue (still one tab).
 *   - Ctrl+Enter keeps it: the next issue opens a new preview tab.
 *   - Ctrl+Tab and Ctrl+1 move between the tabs, the detail follows.
 *   - Ctrl+W closes the open tab, Ctrl+Shift+T brings it back.
 *   - The tabs survive a reload of the window.
 */

import { browser, expect } from '@wdio/globals'

import { closeIssueDetailIfOpen, openFixtureWorkspace } from './helpers'

interface TabState {
  ids: string[]
  preview: string[]
  active: string | null
}

async function tabState(): Promise<TabState> {
  return browser.execute(() => {
    const tabs = [
      ...document.querySelectorAll<HTMLElement>('[data-testid="issue-tab"]'),
    ]
    return {
      ids: tabs.map(tab => tab.dataset.issueTab ?? ''),
      preview: tabs
        .filter(tab => tab.dataset.preview === 'true')
        .map(tab => tab.dataset.issueTab ?? ''),
      active:
        tabs.find(tab => tab.getAttribute('aria-selected') === 'true')?.dataset
          .issueTab ?? null,
    }
  })
}

async function waitForTabs(
  check: (state: TabState) => boolean,
  what: string
): Promise<TabState> {
  let last: TabState = { ids: [], preview: [], active: null }
  await browser.waitUntil(
    async () => {
      last = await tabState()
      return check(last)
    },
    {
      timeout: 10_000,
      interval: 50,
      timeoutMsg: `tabs: ${what} (last: ${JSON.stringify(last)})`,
    }
  )
  return last
}

async function cursorRowId(): Promise<string | null> {
  return browser.execute(
    () =>
      document
        .querySelector('[data-kbd-nav="row"][data-row-selected="true"]')
        ?.getAttribute('data-row-id') ?? null
  )
}

/** Move focus back to the list, so the next keys go to the rows. */
async function focusList(): Promise<void> {
  await browser.execute(() => {
    document
      .querySelector<HTMLElement>(
        '[data-kbd-nav="row"][data-row-selected="true"]'
      )
      ?.focus()
  })
}

describe('Tempo-01 package 7 — issue tabs', () => {
  before(async () => {
    await openFixtureWorkspace('w4-issue-tabs')
    await closeIssueDetailIfOpen()
  })

  after(async () => {
    await closeIssueDetailIfOpen()
  })

  it('browses in one preview tab and keeps a tab on Ctrl+Enter', async () => {
    await browser.keys('j')
    const first = await cursorRowId()
    expect(first).not.toBeNull()
    await browser.keys('Enter')
    await waitForTabs(
      s => s.ids.length === 1 && s.preview[0] === first,
      'first issue in the preview tab'
    )

    await focusList()
    await browser.keys('j')
    const second = await cursorRowId()
    await waitForTabs(
      s => s.ids.length === 1 && s.preview[0] === second,
      'the preview tab follows j'
    )

    await browser.keys(['Control', 'Enter'])
    await waitForTabs(
      s => s.ids.length === 1 && s.preview.length === 0,
      'Ctrl+Enter keeps the tab'
    )

    await focusList()
    await browser.keys('j')
    const third = await cursorRowId()
    const state = await waitForTabs(
      s => s.ids.length === 2 && s.preview[0] === third,
      'a new preview tab after the kept one'
    )
    expect(state.ids[0]).toBe(second)
  })

  it('moves between tabs and closes and reopens one', async () => {
    const { ids } = await tabState()
    await browser.keys(['Control', '1'])
    await waitForTabs(s => s.active === ids[0], 'Ctrl+1 shows the first tab')
    await browser.keys(['Control', 'Tab'])
    await waitForTabs(s => s.active === ids[1], 'Ctrl+Tab shows the next tab')

    await browser.keys(['Control', 'w'])
    await waitForTabs(
      s => s.ids.length === 1 && s.active === ids[0],
      'Ctrl+W closes the open tab'
    )
    await browser.keys(['Control', 'Shift', 't'])
    await waitForTabs(
      s => s.ids.length === 2 && s.active === ids[1],
      'Ctrl+Shift+T reopens it'
    )
  })

  it('keeps the tabs after a reload', async () => {
    const before = await tabState()
    await browser.refresh()
    await browser.waitUntil(
      async () =>
        browser.execute(
          () => document.querySelector('[data-kbd-nav="row"]') !== null
        ),
      { timeout: 30_000, interval: 100, timeoutMsg: 'no rows after reload' }
    )
    // The detail starts closed; Ctrl+. brings back the tab shown last.
    await browser.keys(['Control', '.'])
    await waitForTabs(
      s => s.ids.join() === before.ids.join() && s.active === before.active,
      'the same tabs after a reload'
    )
  })
})
