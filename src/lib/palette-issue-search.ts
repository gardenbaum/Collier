/**
 * Issue search for the command palette (Work-01 C, Collier-mro.3.1).
 *
 * Matches the workspace's rows (the rows store, no bd call) by id
 * and title, case-insensitively. Ranking: exact id, id prefix, id
 * contains, title prefix, title contains; open work before closed
 * within a rank; then the rows store order. At 10,000 rows one pass
 * takes about a millisecond, so it runs on every keystroke.
 */
import type { IssueRow } from '@/lib/tauri-bindings'

/** Shortest query that searches issues (one letter matches everything). */
export const MIN_ISSUE_QUERY = 2
export const MAX_ISSUE_RESULTS = 8

function rank(row: IssueRow, q: string): number {
  const id = row.id.toLowerCase()
  if (id === q) return 0
  if (id.startsWith(q)) return 1
  if (id.includes(q)) return 2
  const title = row.title.toLowerCase()
  if (title.startsWith(q)) return 3
  if (title.includes(q)) return 4
  return -1
}

export function searchIssues(
  rows: readonly IssueRow[],
  query: string,
  limit = MAX_ISSUE_RESULTS
): IssueRow[] {
  const q = query.trim().toLowerCase()
  if (q.length < MIN_ISSUE_QUERY) return []
  const hits: { row: IssueRow; score: number; index: number }[] = []
  rows.forEach((row, index) => {
    const r = rank(row, q)
    if (r === -1) return
    hits.push({ row, score: r * 2 + (row.status === 'closed' ? 1 : 0), index })
  })
  hits.sort((a, b) => a.score - b.score || a.index - b.index)
  return hits.slice(0, limit).map(h => h.row)
}
