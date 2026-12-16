/**
 * useFilteredIssues — the workspace's one issue dataset narrowed by
 * the sidebar filter selection (`useIssueFilterStore`). Shared by
 * the issue list and the board, so both always show the same issues.
 *
 * `bd list --all` hides gates (they show up only for an explicit
 * `--type gate`), so the shared dataset never holds them. While the
 * Gate type filter is active they are fetched separately; that query
 * is a filtered list variant, so watcher bursts refetch it.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Issue } from '@/lib/bindings'
import { filterIssues } from '@/lib/issue-filter'
import { commands } from '@/lib/tauri-bindings'
import { useBeadList, type BeadListState } from '@/hooks/useBeadList'
import { useIssueFilterStateAndActions } from '@/store/use-issue-filter-state'

const EMPTY_ISSUES: Issue[] = []

function useGateIssues(cwd: string, enabled: boolean) {
  return useQuery({
    queryKey: ['beads', 'list', cwd, { issueType: ['gate'] }],
    queryFn: async () => {
      const result = await commands.bdList(cwd, { issueType: ['gate'] })
      if (result.status === 'ok') return result.data
      throw result.error
    },
    enabled,
  })
}

/** Append gates the dataset doesn't already hold. */
function withGates(issues: Issue[], gates: Issue[] | undefined): Issue[] {
  if (!gates || gates.length === 0) return issues
  const known = new Set(issues.map(i => i.id))
  const extra = gates.filter(g => !known.has(g.id))
  return extra.length === 0 ? issues : [...issues, ...extra]
}

export interface FilteredIssues {
  /** The unfiltered dataset query (loading and error state). */
  query: BeadListState
  /** Issues matching the sidebar filters, in bd's order. */
  issues: Issue[]
}

export function useFilteredIssues(cwd: string): FilteredIssues {
  const { status, priority, type, labels, assignees } =
    useIssueFilterStateAndActions()
  const query = useBeadList(cwd)
  const gates = useGateIssues(cwd, type.includes('gate'))
  const issues = useMemo<Issue[]>(
    () =>
      filterIssues(withGates(query.data ?? EMPTY_ISSUES, gates.data), {
        status,
        priority,
        type,
        labels,
        assignees,
      }),
    [query.data, gates.data, status, priority, type, labels, assignees]
  )
  return { query, issues }
}
