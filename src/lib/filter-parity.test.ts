/**
 * Filter parity and cost (Collier-Native-01 E06). The cases live in
 * `src/test/fixtures/filter-parity.json`; the Rust side checks the
 * same file (`bindings::types` tests). List and board both filter
 * through `filterIssues`; the board must hold exactly the list's ids.
 */
import { describe, expect, it } from 'vitest'
import type { IssueRow } from '@/lib/tauri-bindings'
import { buildBoard } from '@/lib/board'
import { filterIssues, type IssueFilterSelection } from '@/lib/issue-filter'
import fixture from '@/test/fixtures/filter-parity.json'

const EMPTY: IssueFilterSelection = {
  status: [],
  priority: [],
  type: [],
  labels: [],
  assignees: [],
}

const issues = fixture.issues as unknown as IssueRow[]
const STATUSES = ['open', 'in_progress', 'blocked', 'closed']

describe('filter parity (shared fixture)', () => {
  for (const testCase of fixture.cases) {
    it(testCase.name, () => {
      const selection = { ...EMPTY, ...testCase.select } as IssueFilterSelection
      const list = filterIssues(issues, selection).map(i => i.id)
      expect(list).toEqual(testCase.expect)
      const board = buildBoard(
        filterIssues(issues, selection),
        STATUSES,
        'none'
      )
        .flatMap(lane => lane.columns.flatMap(c => c.issues.map(i => i.id)))
        .sort()
      expect(board).toEqual([...testCase.expect].sort())
    })
  }
})

/** Deterministic 10,000-issue workspace. */
function workspace(count: number): IssueRow[] {
  let seed = 42
  const next = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
    return seed % n
  }
  const statuses = ['open', 'in_progress', 'blocked', 'closed', 'review']
  const types = ['bug', 'feature', 'task', 'epic', 'chore']
  const labels = ['ui', 'infra', 'docs', 'urgent', 'backend', 'perf']
  const people = [null, 'ada', 'bob', 'cleo', 'dan']
  return Array.from({ length: count }, (_, i) => ({
    id: `w-${i}`,
    title: `Issue ${i}`,
    status: statuses[next(5)] ?? 'open',
    priority: next(5) as IssueRow['priority'],
    issue_type: types[next(5)] as IssueRow['issue_type'],
    created_at: '2026-12-01T00:00:00Z',
    assignee: people[next(5)],
    labels: Array.from({ length: next(3) }, () => ({
      name: labels[next(6)] ?? 'ui',
      color: null,
    })),
    dependency_count: 0,
    dependent_count: 0,
    comment_count: 0,
  }))
}

function percentile(sorted: number[], pct: number): number {
  const at = Math.min(
    sorted.length - 1,
    Math.ceil((pct / 100) * sorted.length) - 1
  )
  return sorted[Math.max(0, at)] ?? 0
}

describe('filter cost at 10,000 issues', () => {
  it('filters and builds the board locally well within a frame budget', () => {
    const data = workspace(10_000)
    const selections: IssueFilterSelection[] = [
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
    const samples: number[] = []
    for (let round = 0; round < 40; round++) {
      for (const selection of selections) {
        const started = performance.now()
        const filtered = filterIssues(data, selection)
        buildBoard(filtered, STATUSES, 'assignee')
        samples.push(performance.now() - started)
      }
    }
    samples.sort((a, b) => a - b)
    const p50 = percentile(samples, 50)
    const p95 = percentile(samples, 95)
    console.info(
      `E06 filter+board at 10k issues: p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms`
    )
    // Generous ceiling for slow CI runners; the measured values go
    // into docs/developer/filter-semantics.md.
    expect(p95).toBeLessThan(100)
  })
})
