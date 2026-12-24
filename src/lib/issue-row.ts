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
