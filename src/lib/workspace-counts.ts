/**
 * Issue counts of one workspace for the workspace rail and the
 * projects overview, derived from its issue dataset.
 */
import type { Issue } from '@/lib/bindings'

export interface WorkspaceCounts {
  open: number
  inProgress: number
  blocked: number
  /** Everything not closed (open + in progress + blocked + custom). */
  active: number
}

export function workspaceCounts(issues: readonly Issue[]): WorkspaceCounts {
  const counts: WorkspaceCounts = {
    open: 0,
    inProgress: 0,
    blocked: 0,
    active: 0,
  }
  for (const issue of issues) {
    if (issue.status === 'closed') continue
    counts.active += 1
    if (issue.status === 'open') counts.open += 1
    else if (issue.status === 'in_progress') counts.inProgress += 1
    else if (issue.status === 'blocked') counts.blocked += 1
  }
  return counts
}
