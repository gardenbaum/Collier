/**
 * Board layout (Collier wave «Mensch und Agenten im Blick», package
 * 1): the filtered issues as columns per status, optionally split
 * into lanes by assignee or parent (epic). Pure, so the board view
 * only renders what this returns.
 */
import type { Issue } from '@/lib/bindings'
import { priorityNumber } from '@/lib/issue-filter'

export type BoardGroup = 'none' | 'assignee' | 'parent'

export interface BoardColumn {
  status: string
  issues: Issue[]
}

export interface BoardLane {
  /** Assignee, parent id, or '' for "none". */
  key: string
  columns: BoardColumn[]
  count: number
}

/** Highest priority first, then by id, so the order is stable. */
function compareCards(a: Issue, b: Issue): number {
  const byPriority = priorityNumber(a.priority) - priorityNumber(b.priority)
  return byPriority !== 0 ? byPriority : a.id.localeCompare(b.id)
}

function laneKey(issue: Issue, group: BoardGroup): string {
  if (group === 'assignee') return issue.assignee ?? ''
  if (group === 'parent') return issue.parent ?? ''
  return ''
}

/**
 * Columns follow `statusNames` (the workspace's status catalog);
 * a status an issue carries that the catalog lacks gets a column at
 * the end. Lanes are sorted by name with the "none" lane last.
 */
export function buildBoard(
  issues: readonly Issue[],
  statusNames: readonly string[],
  group: BoardGroup
): BoardLane[] {
  const statuses = [...statusNames]
  for (const issue of issues) {
    if (!statuses.includes(issue.status)) statuses.push(issue.status)
  }
  const lanes = new Map<string, Issue[]>()
  for (const issue of issues) {
    const key = laneKey(issue, group)
    const lane = lanes.get(key)
    if (lane) lane.push(issue)
    else lanes.set(key, [issue])
  }
  if (lanes.size === 0) lanes.set('', [])
  const keys = [...lanes.keys()].sort((a, b) => {
    if (a === '') return 1
    if (b === '') return -1
    return a.localeCompare(b)
  })
  return keys.map(key => {
    const laneIssues = lanes.get(key) ?? []
    return {
      key,
      count: laneIssues.length,
      columns: statuses.map(status => ({
        status,
        issues: laneIssues
          .filter(issue => issue.status === status)
          .sort(compareCards),
      })),
    }
  })
}

/** The status next to `status` in `columns`, or null at the edge. */
export function neighbourStatus(
  columns: readonly BoardColumn[],
  status: string,
  step: -1 | 1
): string | null {
  const index = columns.findIndex(column => column.status === status)
  return columns[index + step]?.status ?? null
}
