/**
 * The list row of a detail or write answer.
 *
 * Lists, watcher batches and search results carry `IssueRow`s; only
 * the detail (`bd_show`) and the answers of writes carry an `Issue`.
 * Wherever such an `Issue` goes into a list cache (a mutation's
 * `onSuccess`, the drawer's actions) it passes through here first, so
 * a list never holds the long texts or the dependency arrays.
 */
import type { Issue } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'

/**
 * Copy the row fields of `issue`, one by one (no spread: a detail-only
 * field must not travel along). Fields a row always has are filled
 * the way Rust's `Issue::row` fills them: no labels, zero counts and
 * `null` for a value bd didn't send.
 */
export function toIssueRow(issue: Issue): IssueRow {
  return {
    id: issue.id,
    title: issue.title,
    status: issue.status,
    priority: issue.priority,
    issue_type: issue.issue_type,
    created_at: issue.created_at,
    updated_at: issue.updated_at ?? null,
    closed_at: issue.closed_at ?? null,
    owner: issue.owner ?? null,
    assignee: issue.assignee ?? null,
    labels: issue.labels ?? [],
    dependency_count: issue.dependency_count ?? 0,
    dependent_count: issue.dependent_count ?? 0,
    comment_count: issue.comment_count ?? 0,
    parent: issue.parent ?? null,
    external_ref: issue.external_ref ?? null,
    due_at: issue.due_at ?? null,
    defer_until: issue.defer_until ?? null,
    lease_expires_at: issue.lease_expires_at ?? null,
    heartbeat_at: issue.heartbeat_at ?? null,
  }
}

/** Every field of a row, so a new one can't be left out below. */
const ROW_FIELDS: Record<keyof IssueRow, true> = {
  id: true,
  title: true,
  status: true,
  priority: true,
  issue_type: true,
  created_at: true,
  updated_at: true,
  closed_at: true,
  owner: true,
  assignee: true,
  labels: true,
  dependency_count: true,
  dependent_count: true,
  comment_count: true,
  parent: true,
  external_ref: true,
  due_at: true,
  defer_until: true,
  lease_expires_at: true,
  heartbeat_at: true,
}
const SCALAR_FIELDS = (Object.keys(ROW_FIELDS) as (keyof IssueRow)[]).filter(
  field => field !== 'labels'
)

/**
 * Whether two rows hold the same data, field by field. A row has a
 * fixed set of plain fields and one list (the labels), so nothing is
 * serialised to compare (Native-02 B8): a baseline of 10000 rows is
 * 10000 short loops, not 20000 JSON texts.
 */
export function sameIssueRow(a: IssueRow, b: IssueRow): boolean {
  if (a === b) return true
  for (const field of SCALAR_FIELDS) {
    if (a[field] !== b[field]) return false
  }
  if (a.labels.length !== b.labels.length) return false
  return a.labels.every((label, i) => {
    const other = b.labels[i]
    return (
      other !== undefined &&
      label.name === other.name &&
      (label.color ?? null) === (other.color ?? null)
    )
  })
}
