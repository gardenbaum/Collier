/// <reference types="mocha" />
/// <reference types="webdriverio" />
/**
 * M1 spec R4 E2E — issue detail panel completeness.
 *
 * Given the fixture workspace from scripts/make-fixture.sh
 * (25 Beads issues; TASK_LOGIN has 2 deps + a deterministic
 * description; TASK_BUG1 has 1 dep + a deterministic description),
 *
 *   when the user opens the detail drawer for TASK_LOGIN,
 *     then the description text renders (matches the prose the
 *          fixture seeded),
 *      and the Deps tab shows 2 navigable dependency rows
 *          (one each to TASK_REFAC and TASK_OAUTH),
 *      and the metadata <dl> renders type / priority / status /
 *          owner / created date.
 *
 *   when the user clicks Edit on the description, types a new
 *        value, and clicks Save,
 *     then the new text replaces the old one (optimistic + watcher
 *          reconcile) and persists across drawer close / reopen.
 *
 * Runs in CI under Xvfb (see .github/workflows/ci.yml). Local
 * execution requires `tauri-driver` + a built Collier binary --
 * not part of `bun run check:all`; E2E is its own CI job.
 *
 * Selectors target the `data-testid` attributes baked into
 * `src/components/beads/issues/IssueDetailView.tsx`,
 * `src/components/beads/issues/InlineDescriptionEdit.tsx`, and
 * `src/components/beads/dependencies/DependencyListView.tsx`.
 *
 * The "open the fixture workspace" step is shared via
 * `tests/e2e/helpers.ts` -- see that file for the isolation
 * rationale. Spec-specific waits (full fixture footer + reading
 * `.fixture-ids.json`) live below.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { browser, expect, $ } from '@wdio/globals'

import {
  closeIssueDetail,
  closeIssueDetailIfOpen,
  openFixtureWorkspace,
} from './helpers'

interface FixtureIds {
  TASK_LOGIN: string
  TASK_BUG1: string
  TASK_REFAC: string
  TASK_OAUTH: string
  TASK_INV: string
}

/**
 * Path to the E2E fixture's `.fixture-ids.json` file. The CI
 * workflow exports `E2E_FIXTURE_DIR=/tmp/e2e-workspace` for the
 * e2e job (see `.github/workflows/ci.yml`); the wdio CWD is the
 * repo root, not the fixture dir, so a bare
 * `'.fixture-ids.json'` lookup blows up with ENOENT under CI.
 *
 * Resolution order:
 *   1. `E2E_FIXTURE_DIR` env var (set by the CI workflow).
 *   2. `/tmp/e2e-workspace` (the canonical CI fixture dir; we
 *      probe this so a missing env var on a local dev box still
 *      picks up the freshly-generated fixture under CI's
 *      conventional path).
 *   3. Bare `.fixture-ids.json` next to the wdio CWD (lets a
 *      developer running `bun run test:e2e` from a checkout that
 *      happens to have the fixture at its root still work).
 */
const FIXTURE_IDS_PATH = (() => {
  if (process.env.E2E_FIXTURE_DIR) {
    return path.join(process.env.E2E_FIXTURE_DIR, '.fixture-ids.json')
  }
  // ponytail: the CI workflow always writes the fixture to
  // /tmp/e2e-workspace. If the env var didn't make it to the wdio
  // worker (wdio 9's `runnerEnv` doesn't always inherit every
  // parent key — see wdio.config.ts), probe the canonical CI
  // path so the spec still finds the file. `existsSync` is a
  // cheap fs.stat, no fd held.
  const ciFixture = '/tmp/e2e-workspace/.fixture-ids.json'
  if (existsSync(ciFixture)) {
    return ciFixture
  }
  return '.fixture-ids.json'
})()

function readFixtureIds(): FixtureIds {
  // ponytail: Beads hashes issue IDs from a per-repo random
  // component, so the IDs in scripts/make-fixture.sh are not
  // deterministic across runs. The fixture script writes the
  // resolved IDs to `.fixture-ids.json`; this spec consumes them
  // by role (TASK_LOGIN, TASK_BUG1, …) instead of hard-coding
  // the hashes.
  const raw = readFileSync(FIXTURE_IDS_PATH, 'utf8')
  return JSON.parse(raw) as FixtureIds
}

/**
 * Wait until the open drawer shows `expected` as the saved
 * description. `description-text` only renders in display mode, i.e.
 * after the save succeeded and the editor closed.
 */
async function waitForDescriptionText(
  expected: string,
  timeoutMsg: string
): Promise<void> {
  await browser.waitUntil(
    async () => {
      const text = await browser.execute(
        () =>
          document.querySelector('[data-testid="description-text"]')
            ?.textContent ?? ''
      )
      return text.includes(expected)
    },
    { timeout: 10_000, interval: 100, timeoutMsg }
  )
}

describe('Collier M1 R4 detail panel completeness', () => {
  let taskLoginId = ''
  let taskBug1Id = ''
  let taskRefacId = ''
  let taskOauthId = ''

  before(async () => {
    await openFixtureWorkspace('r4')

    // The footer reflects the total count. Wait for the full
    // fixture (25 issues) to be loaded before sampling -- a
    // partial fetch would short-circuit the persistence assertions
    // below.
    await browser.waitUntil(
      async () => {
        const footer = await $('[data-testid="list-footer"]')
        const text = await footer.getText()
        return text.includes('25 issues')
      },
      {
        timeout: 30_000,
        interval: 500,
        timeoutMsg: 'full fixture never loaded',
      }
    )

    // Capture the resolved fixture IDs for the assertions below.
    const ids = readFixtureIds()
    taskLoginId = ids.TASK_LOGIN
    taskBug1Id = ids.TASK_BUG1
    taskRefacId = ids.TASK_REFAC
    taskOauthId = ids.TASK_OAUTH
    // ponytail: bd 1.0.4 issue IDs are `<prefix>-<hash>` for
    // top-level issues and `<prefix>-<hash>.<counter>` for
    // children of an epic (the child counter disambiguates them
    // under the same hash as the parent epic). Earlier docs
    // (and this spec's original regex) treated IDs as a single
    // `\w+` tail, which silently rejected child IDs. The relaxed
    // pattern accepts both shapes without weakening the
    // "looks like a Beads ID" contract.
    expect(taskLoginId).toMatch(/^[a-z0-9-]+-\w+(\.\w+)?$/i)
  })

  // Every test opens the drawer; close it here instead of at the end
  // of each test, so a test that fails mid-way does not leave the
  // drawer's backdrop over the list and fail the next test with
  // 'element click intercepted' (Collier-40m).
  afterEach(closeIssueDetailIfOpen)

  it('opens TASK_LOGIN detail and renders description + metadata + labels + comments', async () => {
    // -- Given: TASK_LOGIN's row is rendered --
    const row = await $(
      `[data-testid="issue-row"][data-issue-id="${taskLoginId}"]`
    )
    await row.waitForDisplayed({ timeout: 5_000 })

    // -- When: open the detail drawer by clicking the title cell --
    // ponytail: the title cell is the only cell without an inline
    // edit control; clicking it bubbles to the row's onClick which
    // sets the workspace store's selectedIssueId, mounting the
    // drawer (see IssueDetailDrawer.tsx).
    const titleCell = await row.$('[data-column="title"]')
    await titleCell.click()

    const detail = await $('[data-testid="issue-detail-view"]')
    await detail.waitForDisplayed({ timeout: 5_000 })

    // -- Then: the description text renders (R4 acceptance) --
    // ponytail: fail fast with the actual error message if the
    // detail view shows "Failed to load issue" (the
    // showQuery.error is a BdError tagged-enum object, which
    // `String()` flattens to "[object Object]"; we serialise
    // it so the CI log shows the type + payload so the
    // underlying bd failure (NonZeroExit, NotFound, etc.) is
    // diagnosable without re-running locally).
    await browser.waitUntil(
      async () => {
        const text = await detail.getText()
        if (text.includes('Failed to load issue')) {
          const errDump = await browser.execute(
            (root: HTMLElement | null): string => {
              if (!root) return ''
              const el = root.querySelector(
                '[data-testid="issue-detail-header"]'
              )
              return el?.textContent ?? ''
            },
            await detail.getElement()
          )
          throw new Error(
            `bd show failed for TASK_LOGIN: ${errDump.replace(/\s+/g, ' ').trim()}`
          )
        }
        return text.includes('Replace the legacy login form')
      },
      {
        timeout: 5_000,
        interval: 100,
        timeoutMsg: 'description never rendered',
      }
    )

    // -- And: the metadata <dl> renders Type / Priority / Status /
    //    Owner / Created (R4 acceptance). The header badges
    //    already cover priority / status / type / assignee; we
    //    also verify the metadata dl because the spec calls it
    //    out separately.
    //
    // ponytail: the labels are rendered with CSS
    // `text-transform: uppercase` (see
    // `descriptionMetaLabelStyle` in IssueDetailView.tsx) so
    // `WebDriver.getElementText` returns the visually-uppercased
    // string. WebDriverIO's `getText()` reads the rendered text
    // after the CSS transform, not the raw DOM textContent, so
    // the assertions have to match what the user actually sees
    // on screen ("TYPE", "PRIORITY", "STATUS", "CREATED"), not
    // the underlying JSX text ("Type", "Priority", "Status",
    // "Created"). The previous attempt shipped this section with
    // mixed-case literals and CI run 28121828600 (PR #8)
    // surfaced it as the next failure after the overlay fix: the
    // four `expect(detailText).toContain(...)` calls all threw
    // because "Type" is not a substring of "TYPE" (JS .contains
    // is case-sensitive), the test bailed out before the comments
    // tab click, and the cleanup close-button click was never
    // reached — so the next spec started with the drawer still
    // open and WebDriverIO reported "click intercepted" on the
    // titleCell click. Two symptoms, one root cause.
    const detailText = await detail.getText()
    expect(detailText).toContain('TYPE')
    expect(detailText).toContain('PRIORITY')
    expect(detailText).toContain('STATUS')
    expect(detailText).toContain('CREATED')

    // -- And: the header renders a label-chip for at least one of
    //    TASK_LOGIN's labels (auth, frontend per the fixture).
    //    label-chip is rendered as <span data-testid="label-chip">.
    const labelChips = await detail.$$('[data-testid="label-chip"]')
    expect(labelChips.length).toBeGreaterThan(0)

    // -- And: the comments tab is reachable + has a known count.
    //    The fixture doesn't seed comments, but the tab must
    //    render so the user can read / post them (R4 spec).
    const commentsTab = await $('[data-testid="tab-comments"]')
    await commentsTab.waitForDisplayed({ timeout: 5_000 })
    await commentsTab.click()
    // The comments tab fires bd_comments on click; the fixture
    // returns [] for this issue (no seeded comments). We assert
    // on the "No comments yet." empty state OR the tab body
    // itself -- either confirms the tab mounted and queried.
    await browser.waitUntil(
      async () => {
        const text = await detail.getText()
        return (
          text.includes('No comments yet') ||
          text.includes('Loading') ||
          text.includes('Add a comment')
        )
      },
      {
        timeout: 5_000,
        interval: 100,
        timeoutMsg: 'comments tab never mounted',
      }
    )
  })

  it('switches to the Deps tab and renders 2 navigable dependency rows for TASK_LOGIN', async () => {
    // -- Given: TASK_LOGIN's detail is open --
    const row = await $(
      `[data-testid="issue-row"][data-issue-id="${taskLoginId}"]`
    )
    await row.waitForDisplayed({ timeout: 5_000 })
    const titleCell = await row.$('[data-column="title"]')
    await titleCell.click()
    const detail = await $('[data-testid="issue-detail-view"]')
    await detail.waitForDisplayed({ timeout: 5_000 })

    // -- When: switch to the Deps tab --
    const depsTab = await $('[data-testid="tab-deps"]')
    await depsTab.waitForDisplayed({ timeout: 5_000 })
    await depsTab.click()
    // A lost click must fail here, not as a missing dep section.
    await browser.waitUntil(
      async () => (await depsTab.getAttribute('aria-selected')) === 'true',
      {
        timeout: 5_000,
        interval: 100,
        timeoutMsg: 'Deps tab never became the selected tab',
      }
    )

    // -- Then: the outgoing `blocks` section ("Blocked by") appears
    //    with exactly 2 rows (TASK_REFAC and TASK_OAUTH block
    //    TASK_LOGIN per the fixture script).
    //
    // ponytail: the dep list comes from `bd show`, a subprocess that
    // queues behind every other bd process on embedded Dolt's lock;
    // CI run 48650385707 saw it land just after a 5 s budget (the
    // failure screenshot already shows both rows). The drawer now
    // seeds the list from its own `bd show` (Collier-40m), and the
    // budget matches the other bd-backed waits in this spec (10 s).
    // A `deps-error` alert is final (the query has already retried);
    // throwing it makes the timeout report the bd error instead of
    // the generic message (waitUntil rejects with the last error).
    await browser.waitUntil(
      async () => {
        const state = await browser.execute(
          (sectionTestId: string): { error: string | null; rows: number } => ({
            error:
              document.querySelector('[data-testid="deps-error"]')
                ?.textContent ?? null,
            rows: document.querySelectorAll(
              `[data-testid="${sectionTestId}"] [data-testid="dep-row"]`
            ).length,
          }),
          'deps-section-blocks'
        )
        if (state.error !== null) {
          throw new Error(`bd dep list failed for TASK_LOGIN: ${state.error}`)
        }
        return state.rows === 2
      },
      {
        timeout: 10_000,
        interval: 100,
        timeoutMsg: 'expected 2 dep rows in the Blocked by section',
      }
    )

    // -- And: each dep target id is a clickable link / button --
    // ponytail: the dep target is rendered as a <button> with
    // data-testid="dep-target-id" (the DependencyListView's
    // navigable surface). Its textContent is the issue id hash.
    // Read the rendered text via browser.execute so the assertion
    // is scoped to the section rather than the whole document.
    const targetIds = await browser.execute(
      (sectionTestId: string): string[] => {
        const sec = document.querySelector(`[data-testid="${sectionTestId}"]`)
        if (!sec) return []
        return Array.from(
          sec.querySelectorAll('[data-testid="dep-target-id"]')
        ).map(e => e.textContent?.trim() ?? '')
      },
      'deps-section-blocks'
    )
    expect(targetIds.sort()).toEqual([taskRefacId, taskOauthId].sort())
  })

  // Collier-njg: the incoming side. TASK_REFAC blocks TASK_LOGIN, so
  // REFAC's Deps tab lists LOGIN under the incoming "Blocks" section.
  it('shows TASK_LOGIN as blocked by TASK_REFAC from the REFAC side', async () => {
    const row = await $(
      `[data-testid="issue-row"][data-issue-id="${taskRefacId}"]`
    )
    await row.waitForDisplayed({ timeout: 5_000 })
    await (await row.$('[data-column="title"]')).click()
    await $('[data-testid="issue-detail-view"]').waitForDisplayed({
      timeout: 5_000,
    })

    const depsTab = await $('[data-testid="tab-deps"]')
    await depsTab.waitForDisplayed({ timeout: 5_000 })
    await depsTab.click()

    await browser.waitUntil(
      async () => {
        const ids = await browser.execute((): string[] =>
          Array.from(
            document.querySelectorAll(
              '[data-testid="deps-section-in-blocks"] [data-testid="dep-target-id"]'
            )
          ).map(e => e.textContent?.trim() ?? '')
        )
        return ids.includes(taskLoginId)
      },
      {
        timeout: 10_000,
        interval: 100,
        timeoutMsg: "TASK_LOGIN never appeared under REFAC's incoming Blocks",
      }
    )
  })

  it('edits the description via bd update and the new text persists', async () => {
    // -- Given: TASK_BUG1's detail is open (its description is the
    //    "Reproduce the cache-invalidation bug" prose the fixture
    //    seeds) --
    const row = await $(
      `[data-testid="issue-row"][data-issue-id="${taskBug1Id}"]`
    )
    await row.waitForDisplayed({ timeout: 5_000 })
    const titleCell = await row.$('[data-column="title"]')
    await titleCell.click()
    const detail = await $('[data-testid="issue-detail-view"]')
    await detail.waitForDisplayed({ timeout: 5_000 })

    await browser.waitUntil(
      async () => {
        const text = await detail.getText()
        return text.includes('Reproduce the cache-invalidation bug')
      },
      {
        timeout: 5_000,
        interval: 100,
        timeoutMsg: 'initial description never rendered',
      }
    )

    // -- When: click Edit, type a new description, click Save --
    const editButton = await $('[data-testid="inline-description-edit-button"]')
    await editButton.waitForDisplayed({ timeout: 5_000 })
    await editButton.click()

    const textarea = (await $(
      '[data-testid="inline-description-textarea"]'
    )) as unknown as WebdriverIO.Element
    await textarea.waitForDisplayed({ timeout: 5_000 })

    // ponytail: native setters + dispatch 'input' event so React
    // sees the change. The textarea is autofocused on open, so we
    // just set its value.
    const newDescription =
      'E2E R4 — edited via the description drawer at ' +
      new Date().toISOString()
    await browser.execute(
      ((value: string) => {
        const ta = document.querySelector(
          '[data-testid="inline-description-textarea"]'
        ) as HTMLTextAreaElement | null
        if (!ta) throw new Error('textarea not found')
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        )?.set
        setter?.call(ta, value)
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        ta.dispatchEvent(new Event('change', { bubbles: true }))
      }) as (...args: [string]) => void,
      newDescription
    )

    const saveButton = await $('[data-testid="inline-description-save"]')
    await saveButton.click()

    // -- Then: the save lands and the drawer shows the new text in
    //    display mode. Read `description-text` (rendered once the
    //    save has succeeded and the editor closed), not the whole
    //    drawer: the drawer text also contains the textarea's own
    //    value, which matched while `bd update` was still running,
    //    so the test went on to close the drawer mid-save and, in
    //    the cleanup below, could end the session before the
    //    restoring save landed (Collier-0it).
    await waitForDescriptionText(
      'E2E R4 — edited via the description drawer',
      'edited description never replaced the old text'
    )

    // -- And: bd persisted the change. Close + reopen the drawer;
    //    the new text must still be there.
    await closeIssueDetail()

    const rowAgain = await $(
      `[data-testid="issue-row"][data-issue-id="${taskBug1Id}"]`
    )
    await rowAgain.waitForDisplayed({ timeout: 5_000 })
    const titleCellAgain = await rowAgain.$('[data-column="title"]')
    await titleCellAgain.click()
    const detailAgain = await $('[data-testid="issue-detail-view"]')
    await detailAgain.waitForDisplayed({ timeout: 5_000 })

    await browser.waitUntil(
      async () => {
        const text = await detailAgain.getText()
        return text.includes('E2E R4 — edited via the description drawer')
      },
      {
        timeout: 10_000,
        interval: 200,
        timeoutMsg: 'edited description did not persist after close + reopen',
      }
    )

    // Clean up: restore the original description so re-runs are
    // idempotent. Use the UI itself rather than shelling out to
    // `bd` -- the test should only depend on the surface it covers.
    const editAgain = await $('[data-testid="inline-description-edit-button"]')
    await editAgain.click()
    await browser.execute(
      ((value: string) => {
        const ta = document.querySelector(
          '[data-testid="inline-description-textarea"]'
        ) as HTMLTextAreaElement | null
        if (!ta) throw new Error('textarea not found on cleanup')
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLTextAreaElement.prototype,
          'value'
        )?.set
        setter?.call(ta, value)
        ta.dispatchEvent(new Event('input', { bubbles: true }))
        ta.dispatchEvent(new Event('change', { bubbles: true }))
      }) as (...args: [string]) => void,
      'Reproduce the cache-invalidation bug on rapid refresh; document steps in the linked ticket.'
    )
    const saveAgain = await $('[data-testid="inline-description-save"]')
    await saveAgain.click()
    await waitForDescriptionText(
      'Reproduce the cache-invalidation bug',
      'cleanup save never landed'
    )
  })
})
