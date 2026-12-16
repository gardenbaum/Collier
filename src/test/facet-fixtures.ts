/**
 * Test helpers for the label/assignee facets, which are counted from
 * the issue dataset (`src/lib/issue-facets.ts`). Tests describe the
 * facet rows they want; these helpers build issues that produce
 * exactly those rows.
 */
import type {
  AssigneeWithCount,
  BdError,
  Issue,
  LabelWithCount,
} from '@/lib/bindings'

type Result<T> = { status: 'ok'; data: T } | { status: 'error'; error: BdError }

/** Issues whose label and assignee counts equal the given rows. */
export function issuesWithFacets(
  labels: readonly LabelWithCount[],
  assignees: readonly AssigneeWithCount[]
): Issue[] {
  const issues: Issue[] = []
  const base = (id: string): Issue =>
    ({
      id,
      title: id,
      status: 'open',
      priority: 2,
      issue_type: 'task',
    }) as unknown as Issue
  for (const { label, count } of labels) {
    for (let i = 0; i < count; i++) {
      issues.push({
        ...base(`facet-l-${label}-${i}`),
        labels: [{ name: label, color: null }],
      })
    }
  }
  for (const { assignee, count } of assignees) {
    for (let i = 0; i < count; i++) {
      issues.push({ ...base(`facet-a-${assignee}-${i}`), assignee })
    }
  }
  return issues
}

type FacetMock = () => unknown

/**
 * `bdList` stand-in for tests that state their fixture as facet
 * mocks (`mockResolvedValue({ status, data })` on a label and an
 * assignee mock). An unset mock counts as no rows; an error result
 * from either one becomes the list's error.
 */
export async function issuesFromFacetMocks(
  labelsMock: FacetMock,
  assigneesMock: FacetMock
): Promise<Result<Issue[]>> {
  const [labels, assignees] = (await Promise.all([
    labelsMock(),
    assigneesMock(),
  ])) as (Result<unknown[]> | undefined)[]
  for (const r of [labels, assignees]) {
    if (r?.status === 'error') return r
  }
  return {
    status: 'ok',
    data: issuesWithFacets(
      (labels?.status === 'ok' ? labels.data : []) as LabelWithCount[],
      (assignees?.status === 'ok' ? assignees.data : []) as AssigneeWithCount[]
    ),
  }
}
