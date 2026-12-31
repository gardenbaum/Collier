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
 *   - schedule:  OR over overdue / due soon / deferred, evaluated at
 *                `now` (`lib/schedule.ts`); bd has `--overdue` and
 *                `--deferred` for the first and last
 *
 * An empty dimension does not filter. Dimensions combine with AND.
 */
import type { IssuePriority, IssueRow } from '@/lib/tauri-bindings'
import { matchesSchedule, type ScheduleFilter } from '@/lib/schedule'

export interface IssueFilterSelection {
  status: readonly string[]
  priority: readonly IssuePriority[]
  type: readonly string[]
  labels: readonly string[]
  assignees: readonly string[]
  /** Due-date and deferral states; absent = no schedule filter. */
  schedule?: readonly ScheduleFilter[]
  /** «Due soon» threshold in hours for `schedule` (`useRules`). */
  dueSoonHours?: number
  /** Evaluation time for `schedule`, ms since epoch (default: now). */
  now?: number
}

/** True when no dimension of `sel` is set. */
export function isEmptySelection(sel: IssueFilterSelection): boolean {
  return (
    sel.status.length === 0 &&
    sel.priority.length === 0 &&
    sel.type.length === 0 &&
    sel.labels.length === 0 &&
    sel.assignees.length === 0 &&
    (sel.schedule?.length ?? 0) === 0
  )
}

/** Does `issue` pass every set dimension of `sel`? */
export function matchesFilters(
  issue: IssueRow,
  sel: IssueFilterSelection
): boolean {
  if (sel.status.length > 0 && !sel.status.includes(issue.status)) {
    return false
  }
  if (sel.priority.length > 0 && !sel.priority.includes(issue.priority)) {
    return false
  }
  if (sel.type.length > 0 && !sel.type.includes(issue.issue_type)) {
    return false
  }
  if (sel.labels.length > 0) {
    const names = new Set(issue.labels.map(l => l.name))
    if (!sel.labels.every(l => names.has(l))) return false
  }
  if (sel.assignees.length > 0) {
    const owner = issue.assignee ?? null
    if (owner === null || !sel.assignees.includes(owner)) return false
  }
  if (sel.schedule !== undefined && sel.schedule.length > 0) {
    if (
      !matchesSchedule(
        issue,
        sel.schedule,
        sel.now ?? Date.now(),
        sel.dueSoonHours
      )
    ) {
      return false
    }
  }
  return true
}

/**
 * Narrow `issues` to the ones matching `sel`. Returns the input
 * array itself when nothing is selected, so an unfiltered list keeps
 * its reference (and memoized consumers don't recompute).
 */
export function filterIssues(
  issues: IssueRow[],
  sel: IssueFilterSelection
): IssueRow[] {
  if (isEmptySelection(sel)) return issues
  return issues.filter(issue => matchesFilters(issue, sel))
}
