/**
 * Sorting for the issue list: the sortable columns, their rank
 * functions and the comparator. Pure functions over `Issue`, so the
 * list view and the tests share one implementation.
 */
import type { Issue } from '@/lib/bindings'

// ponytail: SortKey is the closed set of sortable columns. Title is
// intentionally absent — the spec only requires sort for the 5
// categorical / identifier columns. `SortDirection` is `asc | desc`
// and is toggled by clicking the active header or flipped on a fresh
// header click.
export type SortKey = 'id' | 'status' | 'priority' | 'type' | 'assignee'
export type SortDirection = 'asc' | 'desc'

export interface SortState {
  key: SortKey
  direction: SortDirection
}

// ponytail: each SortKey has a stable rank function so ascending
// sorts put the most natural value first. Status uses the lifecycle
// order (open → in_progress → blocked → deferred → closed) rather
// than alphabetical; priority puts P0 (highest urgency) first. Null
// assignees sink to the bottom of `asc` so unassigned issues never
// crowd out assigned ones when the user is looking for "what's
// mine".
/**
 * Rank the canonical v1 statuses in lifecycle order so the list
 * sorts the way the user thinks about progress
 * (`open` → `in_progress` → `blocked` → `deferred` → `closed`).
 *
 * Custom statuses (anything bd surfaces that's not in this list —
 * see `docs/CONSTITUTION.md §3`) sink to the bottom of `asc` with
 * a stable +Infinity rank; the alphabetical tiebreaker on `id` then
 * groups them deterministically. We deliberately do not invent a
 * rank per custom status — a workspace that re-orders its custom
 * statuses via `bd config set` would otherwise see different list
 * orders in different sessions, which is exactly the drift the M6
 * contract was written to prevent.
 */
function statusRank(status: string): number {
  switch (status) {
    case 'open':
      return 0
    case 'in_progress':
      return 1
    case 'blocked':
      return 2
    case 'deferred':
      return 3
    case 'closed':
      return 4
    default:
      return Number.POSITIVE_INFINITY
  }
}

// ponytail: `IssuePriority` is `#[repr(u8)] Serialize_repr` on the Rust
// side, so `bd list --json` emits priority as the bare integer 0..4
// at runtime even though the generated TS type advertises the
// "P0"|"P1"|...|"P4" string union. The sort runs in the browser over
// the live data, so the lookup keys MUST be numbers — string keys
// resolve to `undefined`, `undefined - undefined === NaN`, and the
// sort treats every pair as equal, silently leaving the list in bd's
// native order. Mirrors the EpicView priorityRank.
const priorityRank: Record<number, number> = {
  0: 0, // P0
  1: 1, // P1
  2: 2, // P2
  3: 3, // P3
  4: 4, // P4,
}

export function compareIssues(a: Issue, b: Issue, sort: SortState): number {
  const sign = sort.direction === 'asc' ? 1 : -1
  const primary = comparePrimary(a, b, sort.key, sign)
  // Ties fall back to the id, so the order never depends on the
  // order the issues arrived in (a watcher patch appends, a fresh
  // `bd list` does not): the same data always sorts the same way.
  return primary !== 0 ? primary : a.id.localeCompare(b.id) * sign
}

function comparePrimary(
  a: Issue,
  b: Issue,
  key: SortKey,
  sign: number
): number {
  switch (key) {
    case 'id':
      return a.id.localeCompare(b.id) * sign
    case 'status':
      return (statusRank(a.status) - statusRank(b.status)) * sign
    case 'priority': {
      const pa = priorityRank[Number(a.priority)] ?? Number.MAX_SAFE_INTEGER
      const pb = priorityRank[Number(b.priority)] ?? Number.MAX_SAFE_INTEGER
      return (pa - pb) * sign
    }
    case 'type':
      return a.issue_type.localeCompare(b.issue_type) * sign
    case 'assignee': {
      // ponytail: unassigned issues sort consistently — sink to the
      // bottom of `asc`, top of `desc`. Achieved by giving `null`
      // a rank of `+Infinity` and inverting the comparison for the
      // null-on-both-sides case.
      const aOwner = a.assignee ?? null
      const bOwner = b.assignee ?? null
      if (aOwner === null && bOwner === null) return 0
      if (aOwner === null) return sign
      if (bOwner === null) return -sign
      return aOwner.localeCompare(bOwner) * sign
    }
  }
}

/** Sort a copy of `issues`; `null` keeps bd's native order. */
export function sortIssues(issues: Issue[], sort: SortState | null): Issue[] {
  if (sort === null) return issues
  return [...issues].sort((a, b) => compareIssues(a, b, sort))
}
