/**
 * useFilteredIssues — the workspace's one issue dataset narrowed by
 * the sidebar filter selection (`useIssueFilterStore`). Shared by
 * the issue list and the board, so both always show the same issues.
 *
 * `bd list --all` hides gates (they show up only for an explicit
 * `--type gate`), so the shared dataset never holds them. While the
 * Gate type filter is active they are fetched separately; that query
 * is a filtered list variant, so watcher bursts refetch it.
 *
 * The gate query keeps its cached data after the Gate filter is
 * switched off (a disabled TanStack query is not cleared), so the
 * gates are only merged while the filter selects them. A late gate
 * answer therefore never reaches a list the user already reset
 * (Collier-5cn). Its loading and error state is reported separately
 * so the list and the board can show it.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { commands, type IssueRow } from '@/lib/tauri-bindings'
import { filterIssues } from '@/lib/issue-filter'
import { useBeadList, type BeadListState } from '@/hooks/useBeadList'
import { useIssueFilterStateAndActions } from '@/store/use-issue-filter-state'
import { useMinuteClock } from '@/hooks/useClock'
import { useRules } from '@/services/preferences'

const EMPTY_ISSUES: IssueRow[] = []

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

/**
 * State-change records (`bd set-state` writes one closed `event`
 * child per change) are history, not work: the list hides them unless
 * the Type filter asks for events. The State tab of an issue shows them.
 */
function withoutEvents(issues: IssueRow[]): IssueRow[] {
  return issues.some(i => i.issue_type === 'event')
    ? issues.filter(i => i.issue_type !== 'event')
    : issues
}

/** Append gates the dataset doesn't already hold. */
function withGates(
  issues: IssueRow[],
  gates: IssueRow[] | undefined
): IssueRow[] {
  if (!gates || gates.length === 0) return issues
  const known = new Set(issues.map(i => i.id))
  const extra = gates.filter(g => !known.has(g.id))
  return extra.length === 0 ? issues : [...issues, ...extra]
}

/** Loading and error state of the extra gate query, when it runs. */
export interface GateQueryState {
  isLoading: boolean
  isError: boolean
  error: unknown
}

export interface FilteredIssues {
  /** The unfiltered dataset query (loading and error state). */
  query: BeadListState
  /** The gate query while the Gate type filter is active, else null. */
  gates: GateQueryState | null
  /** Issues matching the sidebar filters, in bd's order. */
  issues: IssueRow[]
}

export function useFilteredIssues(cwd: string): FilteredIssues {
  const { status, priority, type, labels, assignees, schedule } =
    useIssueFilterStateAndActions()
  // Overdue / due soon / deferred move with the clock; a minute
  // tick is enough, and only matters while the filter is set.
  const now = useMinuteClock()
  const scheduleNow = schedule.length > 0 ? now : 0
  const dueSoonHours = useRules()?.due_soon_hours
  const query = useBeadList(cwd)
  const gatesActive = type.includes('gate')
  const gates = useGateIssues(cwd, gatesActive)
  const gateData = gatesActive ? gates.data : undefined
  const issues = useMemo<IssueRow[]>(
    () =>
      filterIssues(
        withGates(
          type.includes('event')
            ? (query.data ?? EMPTY_ISSUES)
            : withoutEvents(query.data ?? EMPTY_ISSUES),
          gateData
        ),
        {
          status,
          priority,
          type,
          labels,
          assignees,
          schedule,
          now: scheduleNow,
          dueSoonHours,
        }
      ),
    [
      query.data,
      gateData,
      status,
      priority,
      type,
      labels,
      assignees,
      schedule,
      scheduleNow,
      dueSoonHours,
    ]
  )
  const gateState: GateQueryState | null = gatesActive
    ? {
        isLoading: gates.isLoading,
        isError: gates.isError,
        error: gates.error,
      }
    : null
  return { query, gates: gateState, issues }
}
