/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * R13 E2E — sync with a Dolt remote from the app (Collier-7g9).
 *
 * Given the fixture workspace (embedded Dolt) with an extra `file://`
 * Dolt remote named `e2e-r13`,
 *
 *   when the user presses "Push" in the sync view,
 *     then the remote receives the database (a second clone can be
 *     created from it);
 *   when that second clone changes an issue and pushes,
 *     and the user presses "Pull" in the sync view,
 *     then the change shows up in the app.
 *
 * Also asserts the sync view names the storage (embedded Dolt) and
 * the remote kind (local folder).
 *
 * `after` removes the remote, reverts the title and deletes the
 * temporary directories, so later specs see the plain fixture.
 */
import { browser, expect, $ } from '@wdio/globals'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'

import {
  getCachedIssue,
  openFixtureWorkspace,
  openWorkspaceSwitcher,
} from './helpers'

const FIXTURE = '/tmp/e2e-workspace'
const FIXTURE_IDS_PATH = `${FIXTURE}/.fixture-ids.json`
const REMOTE_DIR = '/tmp/e2e-r13-remote'
const CLONE_DIR = '/tmp/e2e-r13-clone'
const REMOTE_NAME = 'e2e-r13'
const NEW_TITLE = 'Changed on another machine (r13)'

/** bd without the cloud session's sync remote, so nothing here can
 *  reach a real Dolt server. */
function bd(cwd: string, args: string[]): string {
  const env: NodeJS.ProcessEnv = { ...process.env, BD_NON_INTERACTIVE: '1' }
  delete env.BD_SYNC_REMOTE
  return execFileSync('bd', args, { cwd, env, stdio: 'pipe' }).toString()
}

async function waitForOutcome(outcome: string, label: string) {
  await browser.waitUntil(
    async () =>
      (await $('[data-testid="sync-last-run"]').getAttribute(
        'data-outcome'
      )) === outcome,
    {
      timeout: 60_000,
      interval: 250,
      timeoutMsg: `${label}: sync-last-run never reached "${outcome}"`,
    }
  )
}

describe('Collier R13 remote sync', () => {
  let targetId = ''
  let originalTitle = ''

  before(async () => {
    await openFixtureWorkspace('r13')
    rmSync(REMOTE_DIR, { recursive: true, force: true })
    rmSync(CLONE_DIR, { recursive: true, force: true })
    mkdirSync(REMOTE_DIR, { recursive: true })
    bd(FIXTURE, ['dolt', 'remote', 'add', REMOTE_NAME, `file://${REMOTE_DIR}`])

    const ids = JSON.parse(readFileSync(FIXTURE_IDS_PATH, 'utf8')) as Record<
      string,
      string
    >
    targetId = Object.values(ids)[0] ?? ''
    expect(targetId).toBeTruthy()
    const shown = JSON.parse(bd(FIXTURE, ['show', targetId, '--json'])) as
      | { title: string }[]
      | { title: string }
      | { data: { title: string }[] | { title: string } }
    const data = 'data' in shown ? shown.data : shown
    originalTitle = (Array.isArray(data) ? data[0] : data)?.title ?? ''
    expect(originalTitle).toBeTruthy()
  })

  after(() => {
    try {
      bd(FIXTURE, ['dolt', 'remote', 'remove', REMOTE_NAME])
    } catch {
      // best effort
    }
    if (targetId && originalTitle) {
      bd(FIXTURE, ['update', '--quiet', targetId, '--title', originalTitle])
    }
    rmSync(REMOTE_DIR, { recursive: true, force: true })
    rmSync(CLONE_DIR, { recursive: true, force: true })
  })

  it('pushes to and pulls from a Dolt remote', async () => {
    // The sync view lives in the workspace menu, not the sidebar.
    await openWorkspaceSwitcher()
    await browser.waitUntil(
      () =>
        browser.execute(() => {
          const item = document.querySelector(
            '[data-testid="workspace-switcher-view-sync"]'
          )
          if (!(item instanceof HTMLElement)) return false
          item.click()
          return true
        }),
      { timeout: 10_000, interval: 250 }
    )
    // The storage line renders before bd answers; wait for its mode.
    await browser.waitUntil(
      async () =>
        (await $('[data-testid="sync-storage"]').getAttribute('data-mode')) ===
        'embedded',
      {
        timeout: 30_000,
        interval: 250,
        timeoutMsg: 'sync view never reported embedded storage',
      }
    )

    const row = await $(
      `[data-testid="sync-remote"][data-remote-name="${REMOTE_NAME}"]`
    )
    await row.waitForExist({ timeout: 30_000 })
    expect(
      await row.$('[data-testid="sync-remote-kind"]').getAttribute('data-kind')
    ).toBe('local_folder')

    // Push the fixture into the empty remote.
    await row.$('[data-testid="sync-run-push"]').click()
    await waitForOutcome('ok', 'push')

    // Another machine clones it, changes an issue and pushes.
    mkdirSync(CLONE_DIR, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: CLONE_DIR })
    bd(CLONE_DIR, [
      'init',
      '--quiet',
      '--skip-hooks',
      '--skip-agents',
      '-p',
      targetId.slice(0, targetId.lastIndexOf('-')),
      '--remote',
      `file://${REMOTE_DIR}`,
    ])
    bd(CLONE_DIR, ['update', '--quiet', targetId, '--title', NEW_TITLE])
    bd(CLONE_DIR, ['dolt', 'push'])

    // Pull in the app: the change arrives.
    await row.$('[data-testid="sync-run-pull"]').click()
    await waitForOutcome('ok', 'pull')
    await browser.waitUntil(
      async () => (await getCachedIssue(targetId))?.title === NEW_TITLE,
      {
        timeout: 15_000,
        interval: 250,
        timeoutMsg: 'pulled title never reached the issue cache',
      }
    )
  })
})
