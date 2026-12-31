/**
 * Binding performance targets of the frontend (Tempo-02 package 0,
 * Collier-lj0.1). The table and where every other target is checked
 * live in docs/developer/performance-targets.md.
 *
 * Each case runs the real code on generated rows: the median must stay
 * under the target, the p95 under three times the target (CI runners
 * and coverage instrumentation jitter; a real regression moves the
 * median). 10,000 issues is the binding size, 50,000 the measuring
 * point.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { buildBoard } from '@/lib/board'
import { filterIssues, type IssueFilterSelection } from '@/lib/issue-filter'
import { sortIssues } from '@/lib/issue-sort'
import { searchIssues } from '@/lib/palette-issue-search'
import {
  applyBatchToRows,
  getWorkspaceRows,
  resetWorkspaceRowsForTests,
} from '@/lib/workspace-rows'
import { generatedRows, timed, type Timing } from '@/test/perf'
import { seedWorkspaceRows, watcherBatch } from '@/test/workspace-rows'

const STATUSES = ['open', 'in_progress', 'blocked', 'closed']
const EMPTY: IssueFilterSelection = {
  status: [],
  priority: [],
  type: [],
  labels: [],
  assignees: [],
}
const SELECTIONS: IssueFilterSelection[] = [
  { ...EMPTY, status: ['open'] },
  { ...EMPTY, priority: [0, 1] },
  { ...EMPTY, labels: ['ui', 'urgent'] },
  { ...EMPTY, assignees: ['ada', 'bob'], type: ['bug', 'feature'] },
  {
    status: ['open', 'in_progress', 'blocked'],
    priority: [0, 2],
    type: ['bug', 'task'],
    labels: ['ui'],
    assignees: ['ada'],
  },
]

function report(name: string, timing: Timing, target: number): void {
  console.info(
    `[targets] ${name}: p50 ${timing.p50.toFixed(2)} ms, p95 ${timing.p95.toFixed(2)} ms (target ${target} ms)`
  )
}

function expectWithin(name: string, timing: Timing, target: number): void {
  report(name, timing, target)
  expect(timing.p50, `${name} median`).toBeLessThan(target)
  expect(timing.p95, `${name} p95`).toBeLessThan(target * 3)
}

beforeEach(() => {
  resetWorkspaceRowsForTests()
})

describe.each([
  { size: 10_000, filterTarget: 10, deltaTarget: 5 },
  { size: 50_000, filterTarget: 50, deltaTarget: 15 },
])(
  'performance targets at $size issues',
  ({ size, filterTarget, deltaTarget }) => {
    const rows = generatedRows(size)

    it(`a filter change stays under ${filterTarget} ms`, () => {
      const timing = timed(round => {
        const selection = SELECTIONS[round % SELECTIONS.length] ?? EMPTY
        const filtered = filterIssues(rows, selection)
        sortIssues(filtered, { key: 'priority', direction: 'asc' })
        buildBoard(filtered, STATUSES, 'assignee')
      }, 50)
      expectWithin(`filter change, ${size}`, timing, filterTarget)
    })

    it(`one delta is applied under ${deltaTarget} ms`, () => {
      const cwd = `/perf/${size}`
      seedWorkspaceRows(cwd, rows)
      // The views read the row array after every change: it is part of
      // taking the delta over.
      getWorkspaceRows(cwd)
      const timing = timed(round => {
        const target = rows[(round * 7919) % rows.length]
        if (target === undefined) return
        applyBatchToRows(
          watcherBatch(cwd, {
            revision: round + 2,
            upserts: [{ ...target, title: `${target.title} (${round})` }],
          })
        )
        getWorkspaceRows(cwd)
      }, 50)
      expectWithin(`delta apply, ${size}`, timing, deltaTarget)
    })
  }
)

describe('performance targets of the search', () => {
  it('one keystroke of the issue search stays under 10 ms at 10,000 issues', () => {
    const rows = generatedRows(10_000)
    const queries = ['iss', 'w-12', 'issue 99', 'w-9', 'sue 4']
    const timing = timed(round => {
      searchIssues(rows, queries[round % queries.length] ?? 'iss')
    }, 50)
    expectWithin('search keystroke, 10000', timing, 10)
  })
})
