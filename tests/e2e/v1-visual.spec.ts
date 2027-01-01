/**
 * Visual regression (wave 2027 B4): screenshots of the main views in
 * light and dark, and of two views in German and French, compared
 * with the references in `tests/e2e/visual-reference/`.
 *
 * - A screenshot may differ from its reference in at most
 *   `MAX_DIFF_RATIO` of its pixels (pixelmatch, threshold 0.1), which
 *   leaves room for relative times such as «5m ago» and the clock.
 * - Every run writes the actual image, and a diff image where it
 *   differs, to `tests/e2e/visual-output/` (uploaded by CI).
 * - A missing reference is reported and written to the output folder
 *   without failing, so a new view can be added in one PR: download
 *   the CI artifact and commit the image. `VISUAL_UPDATE=1` writes the
 *   references directly (run it on the CI image only: fonts differ
 *   between machines).
 */
import { browser, expect } from '@wdio/globals'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'
import pixelmatch from 'pixelmatch'
import { openFixtureWorkspace, sidebarView } from './helpers'

const here = path.dirname(fileURLToPath(import.meta.url))
const REFERENCE_DIR = path.join(here, 'visual-reference')
const OUTPUT_DIR = path.join(here, 'visual-output')
const MAX_DIFF_RATIO = 0.005
const UPDATE = process.env.VISUAL_UPDATE === '1'

const VIEWS = [
  'list',
  'attention',
  'status',
  'epic',
  'gates',
  'templates',
  'agents',
  'activity',
  'sync',
  'safety',
]
const LANGUAGE_VIEWS = ['list', 'status']

/** No animation, transition or blinking caret in a screenshot. */
const FREEZE_CSS =
  '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}' +
  // Rows of equal priority come in id order and the fixture's ids are
  // random, so the list's rows keep their box but hide their content;
  // the epic, agents and status views show row content in fixed order.
  '[role="grid"] [data-issue-id] > *{visibility:hidden!important}'

async function setTheme(theme: 'light' | 'dark') {
  await browser.execute((t: string) => {
    const root = document.documentElement
    root.classList.remove('light', 'dark')
    root.classList.add(t)
  }, theme)
}

async function setLanguage(language: string) {
  await browser.execute(async (lng: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (globalThis as any).__collierI18n__.changeLanguage(lng)
  }, language)
}

const failures: string[] = []

/**
 * Same text on every run: the fixture's issue ids are random hashes
 * and times move, so both are replaced by fixed placeholders in the
 * page before the screenshot (text nodes only, React keeps working).
 * Scroll areas go back to the top.
 */
async function settle() {
  await browser.execute(() => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    const swaps: [RegExp, string][] = [
      [/e2e-[a-z]+(?:-[a-z]+)?(?:…|-)[0-9a-z]{3,4}(?:\.\d+)*/g, 'e2e-ID'],
      [/…[0-9a-z]{3,4}(?:\.\d+)*/g, '…ID'],
      [/\b\d{1,2}:\d{2}(?::\d{2})?(?:\s?[AP]M)?/g, '00:00'],
      [/\b\d+\s?(?:s|m|h|d|min|hr?s?)\b(?= ago| her| ago\b)/g, 'N'],
    ]
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT
    )
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      let text = node.nodeValue ?? ''
      for (const [pattern, fixed] of swaps) text = text.replace(pattern, fixed)
      if (text !== node.nodeValue) node.nodeValue = text
    }
    // The list shows an id as prefix and hash in two spans.
    for (const hash of document.querySelectorAll(
      '[data-testid="issue-id-text"] > span:last-child'
    )) {
      if (hash.firstChild) hash.firstChild.nodeValue = 'ID'
    }
    for (const el of document.querySelectorAll<HTMLElement>('*')) {
      if (el.scrollTop > 0) el.scrollTop = 0
    }
  })
}

async function capture(name: string) {
  await settle()
  await browser.pause(300)
  const actual = PNG.sync.read(
    Buffer.from(await browser.takeScreenshot(), 'base64')
  )
  fs.writeFileSync(path.join(OUTPUT_DIR, `${name}.png`), PNG.sync.write(actual))
  const referencePath = path.join(REFERENCE_DIR, `${name}.png`)
  if (UPDATE) {
    fs.writeFileSync(referencePath, PNG.sync.write(actual))
    return
  }
  if (!fs.existsSync(referencePath)) {
    console.warn(`[visual] no reference for ${name}, written to output`)
    return
  }
  const reference = PNG.sync.read(fs.readFileSync(referencePath))
  if (reference.width !== actual.width || reference.height !== actual.height) {
    failures.push(
      `${name}: size ${actual.width}×${actual.height}, reference ${reference.width}×${reference.height}`
    )
    return
  }
  const diff = new PNG({ width: actual.width, height: actual.height })
  const changed = pixelmatch(
    reference.data,
    actual.data,
    diff.data,
    actual.width,
    actual.height,
    { threshold: 0.1 }
  )
  const ratio = changed / (actual.width * actual.height)
  console.log(`[visual] ${name}: ${(ratio * 100).toFixed(2)} % changed`)
  if (changed > 0) {
    fs.writeFileSync(
      path.join(OUTPUT_DIR, `${name}.diff.png`),
      PNG.sync.write(diff)
    )
  }
  if (ratio > MAX_DIFF_RATIO) {
    failures.push(`${name}: ${(ratio * 100).toFixed(2)} % of pixels changed`)
  }
}

async function showView(view: string) {
  await (await sidebarView(view)).click()
  await browser.pause(300)
  // Each view starts its own queries on mount; capture its loaded or
  // empty state, not the loading placeholder, however slow the runner.
  await browser.waitUntil(
    () =>
      browser.execute(
        () =>
          document.querySelector(
            '[data-testid="loading-row"], [aria-busy="true"]'
          ) === null
      ),
    { timeout: 20_000, timeoutMsg: `${view} kept loading` }
  )
  await browser.pause(900)
}

describe('visual regression', () => {
  before(async () => {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true })
    fs.mkdirSync(REFERENCE_DIR, { recursive: true })
    await openFixtureWorkspace('v1-visual')
    await browser.execute((css: string) => {
      const style = document.createElement('style')
      style.dataset.visual = 'freeze'
      style.textContent = css
      document.head.append(style)
    }, FREEZE_CSS)
  })

  after(async () => {
    await setLanguage('en')
    await setTheme('light')
  })

  for (const theme of ['light', 'dark'] as const) {
    it(`matches the references in ${theme}`, async () => {
      await setTheme(theme)
      for (const view of VIEWS) {
        await showView(view)
        await capture(`${theme}-${view}`)
      }
    })
  }

  it('matches the references in German and French', async () => {
    await setTheme('light')
    for (const language of ['de', 'fr']) {
      await setLanguage(language)
      for (const view of LANGUAGE_VIEWS) {
        await showView(view)
        await capture(`light-${language}-${view}`)
      }
    }
    await setLanguage('en')
  })

  it('has no view beyond the allowed difference', () => {
    expect(failures).toEqual([])
  })
})
