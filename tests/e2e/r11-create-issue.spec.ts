/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * R11 — create an issue from the app (Collier-k7h).
 *
 * Given the fixture workspace (25 issues),
 *   when the user clicks "New issue" in the page header,
 *     then the IssueCreateForm dialog opens;
 *   when the user cancels,
 *     then the dialog closes and nothing is created;
 *   when the user fills in a title and submits,
 *     then the dialog closes and the detail drawer opens on the new issue.
 *
 * The after-hook deletes the created issue so the other specs keep
 * seeing the pristine 25-issue fixture.
 */

import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { browser, expect, $ } from '@wdio/globals'

import {
  openFixtureWorkspace,
  closeIssueDetail,
  closeIssueDetailIfOpen,
} from './helpers'

const fixtureDir = (() => {
  if (process.env.E2E_FIXTURE_DIR) return process.env.E2E_FIXTURE_DIR
  if (process.env.CI) return '/tmp/e2e-workspace'
  return process.cwd()
})()

const marker = Date.now().toString(36)
const issueTitle = `R11 created from the app ${marker}`

async function openCreateForm(): Promise<void> {
  const button = await $('[data-testid="page-header-new-issue"]')
  await button.waitForClickable({ timeout: 10_000 })
  await button.click()
  await $('[data-testid="create-form"]').waitForDisplayed({
    timeout: 5_000,
    timeoutMsg: 'create-issue dialog did not open',
  })
}

async function waitForCreateFormClosed(): Promise<void> {
  await $('[data-testid="create-form"]').waitForExist({
    timeout: 15_000,
    reverse: true,
    timeoutMsg: 'create-issue dialog did not close',
  })
}

describe('R11 — create issue', () => {
  let createdIssueId = ''

  before(async () => {
    await openFixtureWorkspace('r11-create-issue')
  })

  afterEach(async () => {
    await closeIssueDetailIfOpen()
  })

  after(() => {
    if (!createdIssueId) return
    try {
      execFileSync('bd', ['delete', '--quiet', '--force', createdIssueId], {
        cwd: fixtureDir,
        stdio: 'pipe',
        env: { ...process.env, BEADS_DIR: path.join(fixtureDir, '.beads') },
      })
    } catch (err) {
      console.warn('[r11-create-issue] cleanup failed:', err)
    }
  })

  it('opens the dialog and cancels without creating', async () => {
    await openCreateForm()
    await $('[data-testid="create-cancel"]').click()
    await waitForCreateFormClosed()
  })

  it('creates an issue and opens it in the detail drawer', async () => {
    await openCreateForm()
    await $('[data-testid="create-title"]').setValue(issueTitle)
    await $('[data-testid="create-submit"]').click()
    await waitForCreateFormClosed()

    const idEl = await $('[data-testid="issue-detail-id"]')
    await idEl.waitForDisplayed({ timeout: 15_000 })
    createdIssueId = (await idEl.getText()).trim()
    expect(createdIssueId).not.toBe('')

    await browser.waitUntil(
      async () => {
        const header = await $('[data-testid="issue-detail-header"]')
        return (await header.getText()).includes(issueTitle)
      },
      {
        timeout: 15_000,
        timeoutMsg: 'detail drawer never showed the created issue',
      }
    )

    await closeIssueDetail()
  })
})
