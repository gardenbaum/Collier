/**
 * Invariants of the local issue list (Collier wave «Ein Datenbestand,
 * ein Blick», package 5): filtering and sorting the one dataset must
 * never invent, drop or duplicate issues. The parity with real bd is
 * checked nightly in `issue-filter.bd-parity.test.ts`.
 */
import { describe, it, expect } from 'vitest'
import * as fc from 'fast-check'
import { filterIssues, matchesFilters } from './issue-filter'
import { sortIssues, type SortState } from './issue-sort'
import {
  DEFAULT_POOLS,
  issuesArb,
  selectionArb,
} from '@/test/issue-arbitraries'

const selection = selectionArb(DEFAULT_POOLS)
const sortArb: fc.Arbitrary<SortState> = fc.record({
  key: fc.constantFrom('id', 'status', 'priority', 'type', 'assignee'),
  direction: fc.constantFrom('asc', 'desc'),
})

describe('local issue list invariants', () => {
  it('filtering keeps exactly the matching issues, in order', () => {
    fc.assert(
      fc.property(issuesArb, selection, (issues, sel) => {
        const shown = filterIssues(issues, sel)
        expect(shown).toEqual(issues.filter(i => matchesFilters(i, sel)))
      })
    )
  })

  it('every shown issue satisfies each set dimension', () => {
    fc.assert(
      fc.property(issuesArb, selection, (issues, sel) => {
        for (const issue of filterIssues(issues, sel)) {
          const labels = (issue.labels ?? []).map(l => l.name)
          if (sel.status.length > 0) {
            expect(sel.status).toContain(issue.status)
          }
          if (sel.type.length > 0) expect(sel.type).toContain(issue.issue_type)
          for (const label of sel.labels) expect(labels).toContain(label)
          if (sel.assignees.length > 0) {
            expect(sel.assignees).toContain(issue.assignee)
          }
          if (sel.priority.length > 0) {
            expect(sel.priority).toContain(Number(issue.priority))
          }
        }
      })
    )
  })

  it('narrowing a selection never adds issues', () => {
    fc.assert(
      fc.property(
        issuesArb,
        selection,
        fc.constantFrom(...DEFAULT_POOLS.labels),
        (issues, sel, extraLabel) => {
          const wider = new Set(filterIssues(issues, sel).map(i => i.id))
          const narrower = filterIssues(issues, {
            ...sel,
            labels: [...new Set([...sel.labels, extraLabel])],
          })
          for (const issue of narrower) expect(wider.has(issue.id)).toBe(true)
        }
      )
    )
  })

  it('sorting is a permutation and does not depend on input order', () => {
    fc.assert(
      fc.property(issuesArb, sortArb, (issues, sort) => {
        const sorted = sortIssues(issues, sort)
        expect(sorted.map(i => i.id).sort()).toEqual(
          issues.map(i => i.id).sort()
        )
        const reversed = sortIssues([...issues].reverse(), sort)
        expect(reversed.map(i => i.id)).toEqual(sorted.map(i => i.id))
      })
    )
  })
})
