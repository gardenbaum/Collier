/**
 * Test factory for list rows (`IssueRow`): what `bd_list`, the watcher
 * and the search send. Every field a row always has is filled, so a
 * test states only what it is about and needs no cast. A detail
 * (`Issue`, what `bd_show` and the writes answer) is built by the
 * test itself.
 */
import type { Issue } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'

export function issueRow(fields: Partial<IssueRow> = {}): IssueRow {
  return {
    id: 'c-1',
    title: 'Issue c-1',
    status: 'open',
    priority: 2,
    issue_type: 'task',
    created_at: '2026-12-01T00:00:00Z',
    labels: [],
    dependency_count: 0,
    dependent_count: 0,
    comment_count: 0,
    ...fields,
  }
}

/**
 * The list row of a detail fixture: the row fields of `issue`, one by
 * one (no spread: a detail-only field must not travel along). Fields
 * a row always has are filled the way Rust's `Issue::row` fills
 * them: no labels, zero counts and `null` for a value bd didn't send.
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
