/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * R12 — issue actions in the detail drawer (Collier-amv).
 *
 * Creates a throwaway issue through the "New issue" dialog, then in its
 * detail drawer: adds and removes a label, closes it with a reason,
 * reopens it, and deletes it after typing its id. The delete closes
 * the drawer and removes the row, so the 25-issue fixture is left as
 * it was (the after-hook deletes the issue if a step failed earlier).
 */

import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { browser, expect, $ } from '@wdio/globals'

import { openFixtureWorkspace, closeIssueDetailIfOpen } from './helpers'

const fixtureDir = (() => {
  if (process.env.E2E_FIXTURE_DIR) return process.env.E2E_FIXTURE_DIR
  if (process.env.CI) return '/tmp/e2e-workspace'
  return process.cwd()
})()

const marker = Date.now().toString(36)
const issueTitle = `R12 issue actions ${marker}`
const label = `r12-${marker}`

async function headerText(): Promise<string> {
  return $('[data-testid="issue-detail-header"]').getText()
}

async function waitForStatus(status: string): Promise<void> {
  await browser.waitUntil(
    async () =>
      (await $(
        '[data-testid="issue-detail-header"] [data-testid="inline-status-select"]'
      ).getAttribute('data-status')) === status,
    { timeout: 15_000, timeoutMsg: `issue never reached status ${status}` }
  )
}

describe('R12 — issue actions', () => {
  let issueId = ''

  before(async () => {
    await openFixtureWorkspace('r12-issue-actions')
  })

  after(async () => {
    await closeIssueDetailIfOpen()
    if (!issueId) return
    try {
      execFileSync('bd', ['delete', '--quiet', '--force', issueId], {
        cwd: fixtureDir,
        stdio: 'pipe',
        env: { ...process.env, BEADS_DIR: path.join(fixtureDir, '.beads') },
      })
    } catch {
      // Already deleted by the last test — the expected path.
    }
  })

  it('creates a throwaway issue and opens it', async () => {
    const button = await $('[data-testid="page-header-new-issue"]')
    await button.waitForClickable({ timeout: 10_000 })
    await button.click()
    await $('[data-testid="create-title"]').setValue(issueTitle)
    await $('[data-testid="create-submit"]').click()

    const idEl = await $('[data-testid="issue-detail-id"]')
    await idEl.waitForDisplayed({ timeout: 15_000 })
    issueId = (await idEl.getText()).trim()
    expect(issueId).not.toBe('')
    await browser.waitUntil(
      async () => (await headerText()).includes(issueTitle),
      {
        timeout: 15_000,
        timeoutMsg: 'drawer never showed the created issue',
      }
    )
  })

  it('adds and removes a label', async () => {
    // The input sits folded behind «+ Label».
    await $('[data-testid="issue-label-open"]').click()
    await $('[data-testid="issue-label-input"]').setValue(label)
    await $('[data-testid="issue-label-add"]').click()
    // Scoped to the drawer: the list row behind it shows the chip too.
    const chip = await $(
      `[data-testid="issue-labels-edit"] [data-testid="label-chip"][data-label="${label}"]`
    )
    await chip.waitForDisplayed({ timeout: 15_000 })

    // The watcher may paint the chip before `bd label add` returns;
    // the remove button stays disabled until the add has finished.
    const remove = await chip.$('button')
    await remove.waitForEnabled({ timeout: 15_000 })
    await remove.click()
    await chip.waitForExist({
      timeout: 15_000,
      reverse: true,
      timeoutMsg: 'label chip never went away after remove',
    })
  })

  it('closes with a reason and reopens', async () => {
    await $('[data-testid="issue-action-close"]').click()
    await $('[data-testid="issue-close-reason"]').setValue('R12 done')
    await $('[data-testid="issue-close-confirm"]').click()
    await waitForStatus('closed')

    const reopen = await $('[data-testid="issue-action-reopen"]')
    await reopen.waitForClickable({ timeout: 10_000 })
    await reopen.click()
    await waitForStatus('open')
  })

  it('deletes after typing the id, closing the drawer', async () => {
    // The watcher may show status "open" before `bd reopen` returns;
    // the delete button stays disabled until the reopen has finished.
    // Delete sits in the «More» menu.
    const more = await $('[data-testid="issue-action-more"]')
    await more.waitForEnabled({ timeout: 15_000 })
    await more.click()
    const del = await $('[data-testid="issue-action-delete"]')
    await del.waitForDisplayed({ timeout: 5_000 })
    await del.click()
    const confirm = await $('[data-testid="issue-delete-confirm"]')
    await confirm.waitForDisplayed({ timeout: 5_000 })
    expect(await confirm.isEnabled()).toBe(false)

    await $('[data-testid="issue-delete-confirm-input"]').setValue(issueId)
    await confirm.waitForEnabled({ timeout: 5_000 })
    await confirm.click()

    await $('[data-testid="issue-detail-drawer"]').waitForExist({
      timeout: 15_000,
      reverse: true,
      timeoutMsg: 'drawer did not close after delete',
    })
    await $(
      `[data-testid="issue-row"][data-issue-id="${issueId}"]`
    ).waitForExist({
      timeout: 15_000,
      reverse: true,
      timeoutMsg: 'deleted issue is still listed',
    })
  })
})
