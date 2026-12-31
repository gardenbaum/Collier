/**
 * The filter chips of «All issues» (status, priority, type, dates),
 * shown in a foldable panel above the list or the board (UI package 4).
 * They used to fill the sidebar in every Work view, also in Ready,
 * Blocked or Search, where they filter nothing. Now they sit where
 * they apply. The panel's fold state is persisted in the layout store.
 *
 * Toggling a chip writes to `useIssueFilterStore`; the list and the
 * board narrow the cached issues locally, so a click costs no bd call.
 * Chips combine with AND. `data-active` / `aria-pressed` mirror the
 * state; the test ids are the ones the sidebar used (`sidebar-filter-*`)
 * so selectors stay stable.
 */
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { statusLabel } from '@/lib/issue-labels'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useIssueFilterStateAndActions } from '@/store/use-issue-filter-state'
import type { IssueType } from '@/lib/bindings'
import type { IssuePriority } from '@/lib/tauri-bindings'
import { useStatusCatalog } from '@/hooks/useStatusCatalog'
import { SCHEDULE_FILTERS } from '@/lib/schedule'

/** All priorities 0..4 (P0..P4). Closed enum per the constitution. */
const ALL_PRIORITIES: readonly IssuePriority[] = [0, 1, 2, 3, 4]

/** All issue types per the Beads schema. */
const ALL_TYPES: readonly IssueType[] = [
  'bug',
  'feature',
  'task',
  'epic',
  'chore',
  'decision',
  'gate',
  // State-change records (bd set-state); the list hides them unless
  // this chip is on.
  'event',
]

/** i18n key per priority chip (`beads.priority.*`). */
const PRIORITY_LABEL_KEYS: Record<IssuePriority, string> = {
  0: 'beads.priority.p0',
  1: 'beads.priority.p1',
  2: 'beads.priority.p2',
  3: 'beads.priority.p3',
  4: 'beads.priority.p4',
}

export interface IssueFilterPanelProps {
  /**
   * The inactive split half: keep the panel's space but show nothing
   * and take no input. Clicking that half activates it on pointer
   * down; a panel appearing then would push the rows away from the
   * pointer before the click lands. Its test ids use `split-filter-*`
   * so the active half's selectors stay unique.
   */
  placeholder?: boolean
  /**
   * Show the bar's own «Clear all». The list has one in its chip row
   * (it also covers labels and assignees), so only the board, which
   * has no chip row, asks for it here: one button, never two.
   */
  showClearAll?: boolean
}

export function IssueFilterPanel({
  placeholder = false,
  showClearAll = true,
}: IssueFilterPanelProps) {
  const idp = placeholder ? 'split-filter' : 'sidebar-filter'
  const { t } = useTranslation()
  const repoPath = useWorkspaceStore(s => s.repoPath)
  const {
    status,
    priority,
    type: issueType,
    labels,
    assignees,
    schedule,
    toggleStatus,
    togglePriority,
    toggleType,
    toggleSchedule,
    clearAll,
  } = useIssueFilterStateAndActions()
  const statusCatalog = useStatusCatalog(repoPath)

  const hasAnyFilter =
    status.length > 0 ||
    priority.length > 0 ||
    issueType.length > 0 ||
    labels.length > 0 ||
    assignees.length > 0 ||
    schedule.length > 0

  return (
    <div
      data-testid={
        placeholder ? 'split-filter-placeholder' : 'issue-filter-panel'
      }
      inert={placeholder}
      aria-hidden={placeholder || undefined}
      style={placeholder ? { visibility: 'hidden' } : undefined}
      className="flex items-start gap-4 border-b border-[color:var(--border)] px-3 py-2"
    >
      <div className="flex flex-1 flex-wrap gap-x-6 gap-y-2">
        <FilterGroup
          testidPrefix={`${idp}-status`}
          label={t('beads.filters.status')}
          count={status.length}
        >
          <ChipRow testidPrefix={`${idp}-status`} active={status}>
            {statusCatalog.statusNames.map(s => (
              <ToggleChip
                key={s}
                value={s}
                label={statusLabel(t, s)}
                isActive={status.includes(s)}
                onToggle={() => toggleStatus(s)}
                testidPrefix={`${idp}-status`}
              />
            ))}
          </ChipRow>
        </FilterGroup>

        <FilterGroup
          testidPrefix={`${idp}-priority`}
          label={t('beads.filters.priority')}
          count={priority.length}
        >
          <ChipRow testidPrefix={`${idp}-priority`} active={priority}>
            {ALL_PRIORITIES.map(p => (
              <ToggleChip
                key={p}
                value={`P${p}`}
                label={t(PRIORITY_LABEL_KEYS[p])}
                isActive={priority.includes(p)}
                onToggle={() => togglePriority(p)}
                testidPrefix={`${idp}-priority`}
              />
            ))}
          </ChipRow>
        </FilterGroup>

        <FilterGroup
          testidPrefix={`${idp}-type`}
          label={t('beads.filters.type')}
          count={issueType.length}
        >
          <ChipRow testidPrefix={`${idp}-type`} active={issueType}>
            {ALL_TYPES.map(typ => (
              <ToggleChip
                key={typ}
                value={typ}
                label={t(`beads.type.${typ}`)}
                isActive={issueType.includes(typ)}
                onToggle={() => toggleType(typ)}
                testidPrefix={`${idp}-type`}
              />
            ))}
          </ChipRow>
        </FilterGroup>

        <FilterGroup
          testidPrefix={`${idp}-schedule`}
          label={t('beads.filters.schedule')}
          count={schedule.length}
        >
          <ChipRow testidPrefix={`${idp}-schedule`} active={schedule}>
            {SCHEDULE_FILTERS.map(f => (
              <ToggleChip
                key={f}
                value={f}
                label={t(`beads.schedule.filter.${f}`)}
                isActive={schedule.includes(f)}
                onToggle={() => toggleSchedule(f)}
                testidPrefix={`${idp}-schedule`}
              />
            ))}
          </ChipRow>
        </FilterGroup>
      </div>
      {/* Reserve the slot even without filters: the chips must not
          shift when the first filter turns this button on, or a second
          click lands on another chip (Collier-gvs). */}
      {showClearAll ? (
        <div className="h-6 w-28 shrink-0 text-end">
          {hasAnyFilter ? (
            <button
              type="button"
              data-testid={`${idp}-clear-all`}
              onClick={() => clearAll()}
              aria-label={t('sidebar.clearAllFilters')}
              className="inline-flex h-6 items-center gap-1 rounded-[var(--radius)] px-2 text-[11px] text-[color:var(--muted-foreground)] hover:bg-[color:var(--accent)]/10 hover:text-[color:var(--foreground)]"
            >
              <X size={10} aria-hidden="true" />
              <span>{t('beads.filters.clearAll')}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

interface FilterGroupProps {
  /** Data-testid prefix used on the section header. */
  testidPrefix: string
  /** Section label text. */
  label: string
  /** Active count badge shown after the label. */
  count: number
  /** Per-value chip row. */
  children: React.ReactNode
}

/** Label + chips for a single filter dimension. The label is plain
 * text: the per-value chips are the affordance; the IssueListView
 * chip × clears a whole dimension. */
function FilterGroup({
  testidPrefix,
  label,
  count,
  children,
}: FilterGroupProps) {
  return (
    <div className="flex flex-col gap-1" data-testid={testidPrefix}>
      <div className="flex items-center gap-1">
        <span className="text-[10px] font-medium uppercase tracking-wider text-[color:var(--muted-foreground)]">
          {label}
        </span>
        {count > 0 ? (
          <span className="text-[10px] text-[color:var(--muted-foreground)] font-mono">
            ({count})
          </span>
        ) : null}
      </div>
      {children}
    </div>
  )
}

interface ChipRowProps {
  testidPrefix: string
  /** Active values; passed-through to preserve referential stability
   * for the parent's memoization (the row's children re-render only
   * when this array reference changes). */
  active: readonly unknown[]
  children: React.ReactNode
}

/** Flex-wrap row of toggle chips. The wrapper carries a
 * data-testid so tests can scope queries to a single dimension
 * without colliding with sibling sections. */
function ChipRow({ testidPrefix, active, children }: ChipRowProps) {
  return (
    <div
      data-testid={`${testidPrefix}-chips`}
      data-active-count={active.length}
      className="flex flex-wrap gap-1"
    >
      {children}
    </div>
  )
}

interface ToggleChipProps {
  value: string
  label: string
  isActive: boolean
  onToggle: () => void
  testidPrefix: string
}

/** Single toggle chip. `data-active` mirrors the visual active
 * state; tests assert on the attribute rather than the class. */
function ToggleChip({
  value,
  label,
  isActive,
  onToggle,
  testidPrefix,
}: ToggleChipProps) {
  // ponytail: ToggleChip is its own component (separate from
  // Sidebar) so it needs its own useTranslation hook for the
  // aria-label. i18next's `t` is referentially stable across
  // renders (the hook returns the same function instance unless the
  // active language changes), so no `useCallback` wrapper is needed
  // around the aria-label computation.
  const { t } = useTranslation()
  return (
    <button
      type="button"
      data-testid={`${testidPrefix}-chip-${value}`}
      data-active={isActive}
      aria-pressed={isActive}
      aria-label={t(
        isActive ? 'sidebar.filterAriaActive' : 'sidebar.filterAria',
        { label }
      )}
      onClick={onToggle}
      className={cn(
        'inline-flex items-center h-6 px-2 rounded-[var(--radius)] text-[11px] border',
        isActive
          ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)] border-[color:var(--accent)]/40 font-medium'
          : 'bg-transparent text-[color:var(--foreground)] border-[color:var(--border)] hover:bg-[color:var(--accent)]/10'
      )}
    >
      {label}
    </button>
  )
}
