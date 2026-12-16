/**
 * Facets (labels, assignees) derived from the workspace's issue
 * dataset. The sidebar filters, the label editor and the assignee
 * pickers used to run their own `bd` subprocess each (`bd label
 * list-all`, a second full `bd list`); they now count what the one
 * cached `bd list --all` already holds, so every facet updates with
 * the same watcher patch as the list itself.
 *
 * Counts include closed issues, because the list shows them too and
 * a filter value must stay selectable while matching issues exist.
 */
import type { AssigneeWithCount, Issue, LabelWithCount } from '@/lib/bindings'

/** Distinct labels with the number of issues carrying each, by name. */
export function labelFacets(issues: readonly Issue[]): LabelWithCount[] {
  const counts = new Map<string, number>()
  for (const issue of issues) {
    for (const label of issue.labels ?? []) {
      counts.set(label.name, (counts.get(label.name) ?? 0) + 1)
    }
  }
  return [...counts]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

/**
 * Distinct assignees with their issue count, by name. Unassigned
 * issues are skipped: bd treats an empty assignee as "not set", so
 * it can't be filtered on (Collier-385 counts `assignee`, not the
 * creator in `owner`).
 */
export function assigneeFacets(issues: readonly Issue[]): AssigneeWithCount[] {
  const counts = new Map<string, number>()
  for (const issue of issues) {
    const assignee = issue.assignee
    if (assignee == null || assignee === '') continue
    counts.set(assignee, (counts.get(assignee) ?? 0) + 1)
  }
  return [...counts]
    .map(([assignee, count]) => ({ assignee, count }))
    .sort((a, b) => a.assignee.localeCompare(b.assignee))
}
