/**
 * Parity between the local filter and real bd (Collier wave «Ein
 * Datenbestand, ein Blick», package 5): for random filter selections,
 * filtering the one `bd list --all` dataset locally must return the
 * same issues as asking bd with those filters.
 *
 * Runs only with `BD_PARITY_WORKSPACE=<dir>` pointing at a bd
 * workspace (the nightly `bd-matrix` workflow seeds one with
 * `scripts/make-fixture.sh` for the oldest and newest supported bd).
 * Priority, type and assignee use one value at a time: the bd CLI
 * keeps only the last of repeated flags for those.
 */
import { execFileSync } from 'node:child_process'
import { describe, it, expect } from 'vitest'
import * as fc from 'fast-check'
import type { IssueRow } from '@/lib/tauri-bindings'
import { filterIssues, type IssueFilterSelection } from './issue-filter'
import { selectionArb } from '@/test/issue-arbitraries'

const workspace = process.env.BD_PARITY_WORKSPACE
// The bd matrix sets COLLIER_REQUIRE_BD: a missing workspace must fail
// the run there, not skip the parity check unnoticed (F02).
const required = process.env.COLLIER_REQUIRE_BD !== undefined
const seed = Number(process.env.BD_PARITY_SEED ?? Date.now() % 2 ** 31)

describe.runIf(required)('bd parity prerequisites', () => {
  it('has a seeded bd workspace', () => {
    expect(workspace, 'BD_PARITY_WORKSPACE').toBeDefined()
  })
})

type RawIssue = Omit<IssueRow, 'labels'> & {
  labels?: (string | { name: string })[]
}

function bdList(args: string[]): IssueRow[] {
  const out = execFileSync('bd', ['list', '--all', ...args, '--json'], {
    cwd: workspace,
    encoding: 'utf8',
    env: { ...process.env, BD_JSON_ENVELOPE: '1' },
  })
  const parsed = JSON.parse(out) as RawIssue[] | { data: RawIssue[] | null }
  const issues = (Array.isArray(parsed) ? parsed : parsed.data) ?? []
  // bd emits labels as plain strings; the Rust layer hands the app
  // `{ name }` objects (`Label` in src-tauri/src/beads/types.rs).
  return issues.map(issue => ({
    ...issue,
    labels: (issue.labels ?? []).map(label =>
      typeof label === 'string' ? { name: label } : label
    ),
  }))
}

function toArgs(sel: IssueFilterSelection, status?: string): string[] {
  return [
    ...(status === undefined ? [] : ['--status', status]),
    ...sel.priority.flatMap(p => ['--priority', String(p)]),
    ...sel.type.flatMap(t => ['--type', t]),
    ...sel.labels.flatMap(l => ['--label', l]),
    ...sel.assignees.flatMap(a => ['--assignee', a]),
  ]
}

/**
 * What bd returns for `sel`. Several statuses are asked one at a time
 * and united: bd 1.4 ORs repeated `--status` flags, but bd 1.3.4 keeps
 * only the last one.
 */
function bdFiltered(sel: IssueFilterSelection): IssueRow[] {
  if (sel.status.length === 0) return bdList(toArgs(sel))
  const byId = new Map<string, IssueRow>()
  for (const status of sel.status) {
    for (const issue of bdList(toArgs(sel, status))) byId.set(issue.id, issue)
  }
  return [...byId.values()]
}

const ids = (issues: IssueRow[]) => issues.map(i => i.id).sort()

describe.skipIf(workspace === undefined)('local filter vs. bd', () => {
  it('returns what bd returns for the same filters', () => {
    // Rerun a failure with BD_PARITY_SEED=<seed>.
    console.info(`bd parity seed ${seed}`)
    const all = bdList([])
    expect(all.length).toBeGreaterThan(0)
    const pools = {
      statuses: [...new Set(all.map(i => i.status))],
      // `bd list --all` leaves gates out; the app loads them apart.
      types: [...new Set(all.map(i => i.issue_type))].filter(t => t !== 'gate'),
      labels: [...new Set(all.flatMap(i => i.labels.map(l => l.name)))],
      assignees: [
        ...new Set(all.flatMap(i => (i.assignee ? [i.assignee] : []))),
      ],
    }
    fc.assert(
      fc.property(selectionArb(pools, true), sel => {
        expect(ids(filterIssues(all, sel))).toEqual(ids(bdFiltered(sel)))
      }),
      { numRuns: Number(process.env.BD_PARITY_RUNS ?? 60), seed }
    )
  }, 600_000)
})
