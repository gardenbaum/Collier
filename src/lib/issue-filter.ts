/**
 * Local issue filtering for the issue list.
 *
 * The list view reads one unfiltered dataset per workspace
 * (`useBeadList`, `bd list --all`) and narrows it here instead of
 * asking bd for every filter combination. The semantics mirror what
 * `bd list` (plus the Rust post-filter in `ListFilters::matches`)
 * did before, so switching filters changes nothing but the speed:
 *
 *   - status:    OR over the stored status (`--status` repeated)
 *   - priority:  OR (several `--priority` were post-filtered)
 *   - type:      OR (same)
 *   - labels:    AND, the issue must carry every selected label
 *                (`--label` repeated)
 *   - assignees: OR over `issue.assignee`; unassigned issues never
 *                match a non-empty assignee filter
 *
 * An empty dimension does not filter. Dimensions combine with AND.
 */
import type { Issue } from '@/lib/bindings'

export interface IssueFilterSelection {
  status: readonly string[]
  /** "P0".."P4" (store shape) or 0..4 (wire shape); both accepted. */
  priority: readonly (string | number)[]
  type: readonly string[]
  labels: readonly string[]
  assignees: readonly string[]
}

/**
 * Normalise a priority to its integer form. `bd list --json` emits
 * the bare integer 0..4 at runtime even though the generated TS type
 * advertises "P0".."P4", and the filter store holds the string form.
 */
export function priorityNumber(p: string | number): number {
  if (typeof p === 'number') return p
  if (p.startsWith('P')) return Number.parseInt(p.slice(1), 10)
  return Number(p)
}

/** True when no dimension of `sel` is set. */
export function isEmptySelection(sel: IssueFilterSelection): boolean {
  return (
    sel.status.length === 0 &&
    sel.priority.length === 0 &&
    sel.type.length === 0 &&
    sel.labels.length === 0 &&
    sel.assignees.length === 0
  )
}

/** Does `issue` pass every set dimension of `sel`? */
export function matchesFilters(
  issue: Issue,
  sel: IssueFilterSelection
): boolean {
  if (sel.status.length > 0 && !sel.status.includes(issue.status)) {
    return false
  }
  if (sel.priority.length > 0) {
    const p = priorityNumber(issue.priority)
    if (!sel.priority.some(want => priorityNumber(want) === p)) return false
  }
  if (sel.type.length > 0 && !sel.type.includes(issue.issue_type)) {
    return false
  }
  if (sel.labels.length > 0) {
    const names = new Set((issue.labels ?? []).map(l => l.name))
    if (!sel.labels.every(l => names.has(l))) return false
  }
  if (sel.assignees.length > 0) {
    const owner = issue.assignee ?? null
    if (owner === null || !sel.assignees.includes(owner)) return false
  }
  return true
}

/**
 * Narrow `issues` to the ones matching `sel`. Returns the input
 * array itself when nothing is selected, so an unfiltered list keeps
 * its reference (and memoized consumers don't recompute).
 */
export function filterIssues(
  issues: Issue[],
  sel: IssueFilterSelection
): Issue[] {
  if (isEmptySelection(sel)) return issues
  return issues.filter(issue => matchesFilters(issue, sel))
}
