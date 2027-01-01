/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * Wave 2027 C9 — a simulated agent works through one issue while
 * Collier is open, the way a coding agent drives bd:
 *
 *   1. it claims TASK_DARK (`bd update --claim` as `agent-sim`)
 *      → the Agents view shows the work under agent-sim;
 *   2. it asks the person a question (label `human`)
 *      → «Needs you» lists the question;
 *   3. it drops the question and closes the issue
 *      → the work leaves the agent card and the timeline shows the
 *        close on agent-sim's lane.
 *
 * Nothing is clicked in between: every change arrives through the
 * watcher, as it would from a real agent in another terminal. The
 * `after` hook puts TASK_DARK back (open, unassigned, no label), so
 * the status distribution the other specs rely on stays the same.
 */
import { browser, expect, $ } from '@wdio/globals'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { getCachedIssue, openFixtureWorkspace, sidebarView } from './helpers'

const WORKSPACE = '/tmp/e2e-workspace'
const AGENT = 'agent-sim'

function agent(...args: string[]): void {
  execFileSync('bd', args, {
    cwd: WORKSPACE,
    stdio: 'pipe',
    env: { ...process.env, BD_ACTOR: AGENT },
  })
}

function quietly(...args: string[]): void {
  try {
    agent(...args)
  } catch (error) {
    console.log(`[e2e:c9] cleanup step failed: bd ${args.join(' ')}: ${error}`)
  }
}

describe('Wave 2027 C9 simulated agent', () => {
  let id = ''

  before(async () => {
    const ids = JSON.parse(
      readFileSync(`${WORKSPACE}/.fixture-ids.json`, 'utf8')
    ) as Record<string, string>
    id = ids.TASK_DARK ?? ''
    expect(id).toBeTruthy()
    await openFixtureWorkspace('c9')
  })

  after(async () => {
    if (id === '') return
    quietly('label', 'remove', id, 'human')
    quietly('reopen', id)
    quietly('update', id, '--status', 'open', '--assignee', '')
    await browser
      .waitUntil(
        async () => {
          const cached = await getCachedIssue(id)
          return cached?.status === 'open'
        },
        { timeout: 10_000, interval: 250 }
      )
      .catch(() => console.log('[e2e:c9] revert did not show in time'))
  })

  it('shows what the agent does, as it does it', async () => {
    await (await sidebarView('agents')).click()
    await $('[data-testid="agents-view"]').waitForExist({ timeout: 10_000 })

    // 1. The agent claims the issue.
    agent('update', id, '--claim')
    const work = $(`[data-testid="agent-work-${id}"]`)
    await work.waitForExist({
      timeout: 20_000,
      timeoutMsg: 'the claim never reached the Agents view',
    })
    expect(await work.getAttribute('data-agent')).toBe(AGENT)

    // 2. It asks the person.
    agent('label', 'add', id, 'human')
    await (await sidebarView('attention')).click()
    await $(
      `[data-testid="attention-item-${id}"][data-kind="human"]`
    ).waitForExist({
      timeout: 20_000,
      timeoutMsg: 'the question never reached Needs you',
    })

    // 3. It drops the question and closes the issue.
    agent('label', 'remove', id, 'human')
    agent('close', id, '--reason', 'done by the simulated agent')
    await (await sidebarView('agents')).click()
    await $(`[data-testid="agent-work-${id}"]`).waitForExist({
      timeout: 20_000,
      reverse: true,
      timeoutMsg: 'the closed issue stayed on the agent card',
    })
    const point = $(
      `[data-testid="agent-timeline-lane-${AGENT}"] [data-testid="agent-timeline-point"][data-kind="close"][data-issue="${id}"]`
    )
    await point.waitForExist({
      timeout: 20_000,
      timeoutMsg: 'the close never showed on the timeline',
    })
  })
})
