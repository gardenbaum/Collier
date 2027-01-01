/* eslint-disable @typescript-eslint/no-explicit-any -- axe results inside browser.execute are untyped */
/**
 * WCAG 2.2 AA in the running app (wave 2027 B5): axe-core runs in the
 * real webview against every view, in light and dark, with the rules
 * jsdom cannot check (colour contrast, target size, focusable scroll
 * areas) switched on.
 */
import { browser, expect, $$ } from '@wdio/globals'
import { openFixtureWorkspace, sidebarView } from './helpers'

const VIEWS = [
  'attention',
  'list',
  'ready',
  'blocked',
  'search',
  'status',
  'epic',
  'graph',
  'gates',
  'templates',
  'reports',
  'agents',
  'activity',
  'swarm',
  'worktree',
  'sync',
  'connections',
  'safety',
  'duplicates',
  'memories',
  'raw',
]

interface Finding {
  id: string
  impact: string | null
  help: string
  targets: string[]
}

async function audit(): Promise<Finding[]> {
  return browser.execute(async () => {
    const axe = (globalThis as any).__collierAxe__
    const result = await axe.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      },
      resultTypes: ['violations'],
    })
    // A tree item is named by its title (WAI-ARIA tree pattern); its
    // visible text also holds the status, the id and, for an epic, the
    // whole child group, so label-in-name cannot hold for it.
    const keep = (v: any, n: any) =>
      !(
        v.id === 'label-content-name-mismatch' &&
        n.html.startsWith('<li') &&
        n.html.includes('role="treeitem"')
      )
    return result.violations
      .map((v: any) => ({
        ...v,
        nodes: v.nodes.filter((n: any) => keep(v, n)),
      }))
      .filter((v: any) => v.nodes.length > 0)
      .map((v: any) => ({
        id: v.id as string,
        impact: v.impact as string | null,
        help: v.help as string,
        targets: v.nodes
          .slice(0, 5)
          .map((n: any) =>
            [n.target.join(' '), n.any?.[0]?.message]
              .filter(Boolean)
              .join(' : ')
          ) as string[],
      }))
  })
}

async function setTheme(theme: 'light' | 'dark') {
  await browser.execute((t: string) => {
    const root = document.documentElement
    root.classList.remove('light', 'dark')
    root.classList.add(t)
  }, theme)
}

describe('WCAG 2.2 AA (axe in the app)', () => {
  const report: string[] = []

  before(async () => {
    await openFixtureWorkspace('v2-axe')
    await browser.waitUntil(
      () => browser.execute(() => Boolean((globalThis as any).__collierAxe__)),
      { timeout: 10_000, timeoutMsg: 'axe-core did not load in the E2E build' }
    )
    // Check the settled look: no fade or zoom still running.
    await browser.execute(() => {
      const style = document.createElement('style')
      style.textContent =
        '*,*::before,*::after{animation:none!important;transition:none!important}'
      document.head.append(style)
    })
  })

  after(async () => {
    await setTheme('light')
  })

  for (const theme of ['light', 'dark'] as const) {
    it(`finds no violation in any view (${theme})`, async () => {
      await setTheme(theme)
      for (const view of VIEWS) {
        await (await sidebarView(view)).click()
        await browser.pause(1000)
        for (const f of await audit()) {
          report.push(
            `${theme}/${view}: ${f.id} (${f.impact}) ${f.help} → ${f.targets.join(' | ')}`
          )
        }
      }
      if (report.length > 0) console.log(report.join('\n'))
      expect(report).toEqual([])
    })
  }

  for (const theme of ['light', 'dark'] as const)
    it(`finds no violation in the detail, the palette and the dialogs (${theme})`, async () => {
      await setTheme(theme)
      const found: string[] = []
      const check = async (place: string) => {
        const where = `${theme}/${place}`
        await browser.pause(800)
        for (const f of await audit()) {
          found.push(
            `${where}: ${f.id} (${f.impact}) ${f.help} → ${f.targets.join(' | ')}`
          )
        }
      }
      await (await sidebarView('list')).click()
      await browser.pause(800)
      const rows = await $$('[data-issue-id]')
      await rows[2]?.click()
      await check('detail')
      await browser.keys(['Control', 'k'])
      await check('palette')
      await browser.keys(['Escape'])
      await browser.pause(300)
      await browser.keys(['Control', ','])
      await check('preferences')
      await browser.keys(['Escape'])
      await browser.pause(300)
      await browser.keys(['?'])
      await check('shortcuts')
      await browser.keys(['Escape'])
      await browser.pause(300)
      await browser.keys(['Control', 'n'])
      await check('new issue')
      await browser.keys(['Escape'])
      if (found.length > 0) console.log(found.join('\n'))
      expect(found).toEqual([])
    })
})
