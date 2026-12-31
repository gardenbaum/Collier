import { useIssueFilterStateAndActions } from '@/store/use-issue-filter-state'

/**
 * How many values the filter panel above «All issues» holds (status,
 * priority, type, dates). The toolbar's Filters button shows it, also
 * while the panel is folded.
 */
export function usePanelFilterCount(): number {
  const { status, priority, type, schedule } = useIssueFilterStateAndActions()
  return status.length + priority.length + type.length + schedule.length
}
