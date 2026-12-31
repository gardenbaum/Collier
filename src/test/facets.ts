/**
 * Test helper: answer `bdFacets` from a test's `bdList` mock, the way
 * Rust counts them (Native-01 E05), so component tests can keep
 * describing a workspace by its issues.
 */
import type { Facets } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'

export function facetsOf(issues: readonly IssueRow[]): Facets {
  const labels = new Map<string, number>()
  const assignees = new Map<string, number>()
  const statuses = new Map<string, number>()
  const bump = (map: Map<string, number>, key: string) =>
    map.set(key, (map.get(key) ?? 0) + 1)
  for (const issue of issues) {
    for (const name of new Set(issue.labels.map(l => l.name))) {
      bump(labels, name)
    }
    if (issue.assignee) bump(assignees, issue.assignee)
    bump(statuses, issue.status)
  }
  const get = (status: string) => statuses.get(status) ?? 0
  const total = [...statuses.values()].reduce((a, b) => a + b, 0)
  const byKey = <T>(
    map: Map<string, number>,
    row: (k: string, n: number) => T
  ) => [...map].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, n]) => row(k, n))
  return {
    revision: null,
    labels: byKey(labels, (label, count) => ({ label, count })),
    assignees: byKey(assignees, (assignee, count) => ({ assignee, count })),
    summary: {
      open: get('open'),
      inProgress: get('in_progress'),
      blocked: get('blocked'),
      closed: get('closed'),
      active: total - get('closed'),
      total,
      byStatus: byKey(statuses, (status, count) => ({ status, count })),
      source: 'watcher',
      takenAtMs: 0,
    },
  }
}

type ListMock = (
  cwd: string,
  filters: object
) => Promise<{ status: string; data?: unknown; error?: unknown }>

/** `bdFacets` derived from a `bdList` mock's answer. */
export async function facetsVia(list: ListMock, cwd: string) {
  const result = await list(cwd, {})
  if (result.status !== 'ok') return result
  return { status: 'ok' as const, data: facetsOf(result.data as IssueRow[]) }
}
