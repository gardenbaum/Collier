/**
 * Comparing list rows.
 *
 * Lists, watcher batches and search results carry `IssueRow`s; only
 * the detail (`bd_show`) and the answers of writes carry an `Issue`.
 * Rust turns a write's answer into its row before it sends it as a
 * batch, so the frontend never builds a row from a detail.
 */
import type { IssueRow } from '@/lib/tauri-bindings'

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
