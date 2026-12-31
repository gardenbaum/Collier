/**
 * Accessibility check with axe-core for component tests.
 *
 * jsdom has no layout, so rules that need rendered geometry or
 * computed colours (contrast, target size, scrollable regions) are
 * off; those are covered by the design tokens and the live runs.
 * Everything else (names, roles, ARIA use, labels, list and table
 * structure, duplicate ids) is checked as in a browser.
 */
import axe from 'axe-core'

const OFF_IN_JSDOM = [
  'color-contrast',
  'color-contrast-enhanced',
  'target-size',
  'scrollable-region-focusable',
  // A component is tested on its own, not inside a page with
  // landmarks and a main heading.
  'region',
  'landmark-one-main',
  'page-has-heading-one',
]

/** Violations of `node` as `rule: target, target` lines, empty if none. */
export async function axeViolations(node: Element): Promise<string[]> {
  const result = await axe.run(node, {
    rules: Object.fromEntries(OFF_IN_JSDOM.map(id => [id, { enabled: false }])),
  })
  return result.violations.map(
    v =>
      `${v.id} (${v.impact ?? 'n/a'}): ${v.nodes
        .slice(0, 5)
        .map(n => n.target.join(' '))
        .join(', ')}`
  )
}
