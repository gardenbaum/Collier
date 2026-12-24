/**
 * Test factory for list rows (`IssueRow`): what `bd_list`, the watcher
 * and the search send. Every field a row always has is filled, so a
 * test states only what it is about and needs no cast. A detail
 * (`Issue`, what `bd_show` and the writes answer) is built by the
 * test itself.
 */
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
