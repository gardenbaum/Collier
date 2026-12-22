/**
 * fast-check generators for issues and filter selections, shared by
 * the property tests of the local issue list (`issue-filter`,
 * `issue-sort`) and the nightly parity test against real bd.
 */
import * as fc from 'fast-check'
import type { Issue } from '@/lib/bindings'
import type { IssueFilterSelection } from '@/lib/issue-filter'

export const STATUSES = [
  'open',
  'in_progress',
  'blocked',
  'deferred',
  'closed',
] as const
export const TYPES = ['bug', 'feature', 'task', 'epic', 'chore'] as const
export const LABELS = ['ui', 'backend', 'docs', 'perf', 'auth'] as const
export const ASSIGNEES = ['alice', 'bob', 'carol'] as const

/** A list issue as `bd list --json` emits it (priority as 0..4). */
export const issueArb = (index: number): fc.Arbitrary<Issue> =>
  fc
    .record({
      status: fc.constantFrom(...STATUSES),
      priority: fc.integer({ min: 0, max: 4 }),
      issue_type: fc.constantFrom(...TYPES),
      labels: fc.uniqueArray(fc.constantFrom(...LABELS), { maxLength: 3 }),
      assignee: fc.option(fc.constantFrom(...ASSIGNEES), { nil: undefined }),
    })
    .map(
      fields =>
        ({
          id: `c-${index}`,
          title: `Issue ${index}`,
          created_at: '2026-12-01T00:00:00Z',
          ...fields,
          priority: fields.priority as unknown as Issue['priority'],
          labels: fields.labels.map(name => ({ name })),
        }) as Issue
    )

export const issuesArb: fc.Arbitrary<Issue[]> = fc
  .integer({ min: 0, max: 40 })
  .chain(n => fc.tuple(...Array.from({ length: n }, (_, i) => issueArb(i))))

/** Values for one dimension; `max` caps how many may be selected. */
function pick<T>(values: readonly T[], max: number): fc.Arbitrary<T[]> {
  return fc.uniqueArray(fc.constantFrom(...values), { maxLength: max })
}

/**
 * A filter selection over the given value pools. `single` limits
 * priority, type and assignee to one value: the bd CLI keeps only the
 * last of repeated `--priority`/`--type`/`--assignee` flags, so the
 * parity test can only compare those dimensions one value at a time.
 */
export function selectionArb(
  pools: {
    statuses: readonly string[]
    types: readonly string[]
    labels: readonly string[]
    assignees: readonly string[]
  },
  single = false
): fc.Arbitrary<IssueFilterSelection> {
  const many = single ? 1 : 3
  const dim = <T>(values: readonly T[], max: number) =>
    values.length === 0 ? fc.constant([] as T[]) : pick(values, max)
  return fc.record({
    status: dim(pools.statuses, 2),
    priority: dim([0, 1, 2, 3, 4], many),
    type: dim(pools.types, many),
    labels: dim(pools.labels, 2),
    assignees: dim(pools.assignees, many),
  })
}

export const DEFAULT_POOLS = {
  statuses: STATUSES,
  types: TYPES,
  labels: LABELS,
  assignees: ASSIGNEES,
}
