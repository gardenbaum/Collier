/**
 * FilterSidebar (was: Sidebar) — workspace views, filter chips,
 * and the labels/assignees filter lists.
 *
 * ponytail: this is the canonical sidebar for the IssueListView
 * per spec R2. It exposes the active filter selection as toggle
 * chips grouped by dimension (Status, Priority, Type, Assignees,
 * Labels). Toggling a chip writes to `useIssueFilterStore`; the
 * IssueListView consumes the same store and re-keys its query, so
 * every chip click is a server-side filter (no client-side list
 * manipulation).
 *
 * Multiple chips combine with AND (per spec R2). "Clear all"
 * empties every dimension in one click; the chip itself only
 * renders when at least one dimension is non-empty.
 *
 * Active state is shown by `data-active="true"` on the chip
 * button. Test selectors (and E2E) use the data attribute
 * rather than visual class so refactors don't break the contract.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { SectionLabel } from '@/components/atoms'
import {
  useWorkspaceStore,
  WORKSPACE_VIEWS,
  type WorkspaceView,
} from '@/store/workspace-store'
import { useIssueFilterStateAndActions } from '@/store/use-issue-filter-state'
import { commands } from '@/lib/tauri-bindings'
import type {
  AssigneeWithCount,
  IssuePriority,
  IssueType,
  LabelWithCount,
} from '@/lib/bindings'
import { useStatusCatalog } from '@/hooks/useStatusCatalog'

/** i18n key per sidebar view tab (`beads.tabs.*`). */
const VIEW_LABEL_KEYS: Record<WorkspaceView, string> = {
  list: 'beads.tabs.list',
  ready: 'beads.tabs.ready',
  blocked: 'beads.tabs.blocked',
  search: 'beads.tabs.search',
  epic: 'beads.tabs.epic',
  graph: 'beads.tabs.graph',
  gates: 'beads.tabs.gates',
  swarm: 'beads.tabs.swarm',
  sync: 'beads.tabs.sync',
  worktree: 'beads.tabs.worktree',
  status: 'beads.tabs.status',
  raw: 'beads.tabs.raw',
}

/**
 * i18n keys for the built-in statuses (`beads.status.*`). Custom
 * statuses fall back to their raw `bd`-emitted name — no translation
 * exists for them. The `useStatusCatalog` hook drives the chip
 * list (built-ins first, customs appended alphabetically) so a
 * workspace with `bd config set status.custom "review:wip"` gets
 * a "review" chip without code changes.
 */
const BUILTIN_STATUS_LABEL_KEYS: Record<string, string> = {
  open: 'beads.status.open',
  in_progress: 'beads.status.inProgress',
  blocked: 'beads.status.blocked',
  deferred: 'beads.status.deferred',
  closed: 'beads.status.closed',
}

/** All priorities P0..P4. Closed enum per the constitution. */
const ALL_PRIORITIES: readonly IssuePriority[] = ['P0', 'P1', 'P2', 'P3', 'P4']

/** All issue types per the Beads schema. */
const ALL_TYPES: readonly IssueType[] = [
  'bug',
  'feature',
  'task',
  'epic',
  'chore',
  'decision',
  'gate',
]

/** i18n key per priority chip (`beads.priority.*`). */
const PRIORITY_LABEL_KEYS: Record<IssuePriority, string> = {
  P0: 'beads.priority.p0',
  P1: 'beads.priority.p1',
  P2: 'beads.priority.p2',
  P3: 'beads.priority.p3',
  P4: 'beads.priority.p4',
}

export function Sidebar() {
  const { t } = useTranslation()
  const activeView = useWorkspaceStore(s => s.activeView)
  const setActiveView = useWorkspaceStore(s => s.setActiveView)
  const repoPath = useWorkspaceStore(s => s.repoPath)

  // ponytail: collapsed from 11 inline selectors into one hook
  // call — see `src/store/use-issue-filter-state.ts` for the
  // subscription model. The hook keeps per-field selectors
  // internally, so this component still only re-renders when
  // one of the fields it actually reads changes (per AGENTS.md).
  // The variable name `issueType` is preserved for downstream
  // code; the hook returns the field as `type` and we rename on
  // destructure.
  const {
    status,
    priority,
    type: issueType,
    labels,
    assignees,
    toggleStatus,
    togglePriority,
    toggleType,
    toggleLabel,
    toggleAssignee,
    clearAll,
  } = useIssueFilterStateAndActions()

  const hasAnyFilter =
    status.length > 0 ||
    priority.length > 0 ||
    issueType.length > 0 ||
    labels.length > 0 ||
    assignees.length > 0

  const labelsQuery = useQuery({
    queryKey: ['beads', 'labels', repoPath],
    queryFn: async () => {
      if (repoPath === null) return []
      const r = await commands.bdLabelListAll(repoPath)
      if (r.status === 'ok') return r.data
      throw r.error
    },
    enabled: repoPath !== null,
  })

  // ponytail: same parallel query for status catalog — `bd`
  // exposes built-in + custom statuses via `bd statuses --json`
  // (the StatusCatalog Rust command). The catalog is the
  // authoritative source for the sidebar's status chip list,
  // driven by the constitution's "no hardcoded 5-status arrays"
  // rule. The hook falls back to the v1 built-ins while the
  // query is pending so the UI is never blank.
  const statusCatalog = useStatusCatalog(repoPath)

  // ponytail: same parallel query for assignees — `bd` has no
  // dedicated "assignee list-all" subcommand, so the Rust side
  // derives the rows from a full `bd list --json` pass
  // (bd_assignee_list_all). Unassigned issues are excluded.
  const assigneesQuery = useQuery({
    queryKey: ['beads', 'assignees', repoPath],
    queryFn: async () => {
      if (repoPath === null) return []
      const r = await commands.bdAssigneeListAll(repoPath)
      if (r.status === 'ok') return r.data
      throw r.error
    },
    enabled: repoPath !== null,
  })

  const sortedLabels = useMemo<LabelWithCount[]>(
    () =>
      (labelsQuery.data ?? [])
        .slice()
        .sort((a, b) => a.label.localeCompare(b.label)),
    [labelsQuery.data]
  )

  // ponytail: backend already returns assignees sorted by name
  // (Rust BTreeMap sort). We still pass through a defensive
  // copy here so a future backend reorder doesn't silently
  // reshuffle the sidebar — the cost is one n log n pass on
  // a list that's normally <50 entries.
  const sortedAssignees = useMemo<AssigneeWithCount[]>(
    () =>
      (assigneesQuery.data ?? [])
        .slice()
        .sort((a, b) => a.assignee.localeCompare(b.assignee)),
    [assigneesQuery.data]
  )

  return (
    <aside
      className="flex h-full w-full flex-col border-r border-[color:var(--border)] bg-[color:var(--sidebar)] backdrop-blur-xl"
      data-testid="sidebar"
    >
      <div className="flex-1 overflow-y-auto px-2 py-3">
        <SectionLabel>{t('sidebar.sections.views')}</SectionLabel>
        <ul role="list" className="flex flex-col gap-0.5">
          {WORKSPACE_VIEWS.map(view => {
            const isActive = view === activeView
            return (
              <li key={view}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  data-active={isActive}
                  data-testid={`sidebar-view-${view}`}
                  onClick={() => setActiveView(view)}
                  className={cn(
                    'flex w-full items-center justify-between h-7 px-2 rounded-[var(--radius)] text-[12px] transition-colors',
                    isActive
                      ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)] font-medium'
                      : 'text-[color:var(--foreground)] hover:bg-[color:var(--sidebar-accent)]'
                  )}
                >
                  <span>{t(VIEW_LABEL_KEYS[view])}</span>
                </button>
              </li>
            )
          })}
        </ul>

        <SectionLabel>{t('sidebar.sections.filters')}</SectionLabel>
        {hasAnyFilter ? (
          <button
            type="button"
            data-testid="sidebar-filter-clear-all"
            onClick={() => clearAll()}
            aria-label={t('sidebar.clearAllFilters')}
            className="mb-1 inline-flex items-center gap-1 h-6 px-2 text-[11px] text-[color:var(--muted-foreground)] hover:text-[color:var(--foreground)] hover:bg-[color:var(--sidebar-accent)] rounded-[var(--radius)]"
          >
            <X size={10} aria-hidden="true" />
            <span>{t('beads.filters.clearAll')}</span>
          </button>
        ) : null}

        <FilterGroup
          testidPrefix="sidebar-filter-status"
          label={t('beads.filters.status')}
          count={status.length}
        >
          <ChipRow testidPrefix="sidebar-filter-status" active={status}>
            {statusCatalog.statusNames.map(s => (
              <ToggleChip
                key={s}
                value={s}
                label={
                  BUILTIN_STATUS_LABEL_KEYS[s]
                    ? t(BUILTIN_STATUS_LABEL_KEYS[s])
                    : s
                }
                isActive={status.includes(s)}
                onToggle={() => toggleStatus(s)}
                testidPrefix="sidebar-filter-status"
              />
            ))}
          </ChipRow>
        </FilterGroup>

        <FilterGroup
          testidPrefix="sidebar-filter-priority"
          label={t('beads.filters.priority')}
          count={priority.length}
        >
          <ChipRow testidPrefix="sidebar-filter-priority" active={priority}>
            {ALL_PRIORITIES.map(p => (
              <ToggleChip
                key={p}
                value={p}
                label={t(PRIORITY_LABEL_KEYS[p])}
                isActive={priority.includes(p)}
                onToggle={() => togglePriority(p)}
                testidPrefix="sidebar-filter-priority"
              />
            ))}
          </ChipRow>
        </FilterGroup>

        <FilterGroup
          testidPrefix="sidebar-filter-type"
          label={t('beads.filters.type')}
          count={issueType.length}
        >
          <ChipRow testidPrefix="sidebar-filter-type" active={issueType}>
            {ALL_TYPES.map(typ => (
              <ToggleChip
                key={typ}
                value={typ}
                label={t(`beads.type.${typ}`)}
                isActive={issueType.includes(typ)}
                onToggle={() => toggleType(typ)}
                testidPrefix="sidebar-filter-type"
              />
            ))}
          </ChipRow>
        </FilterGroup>

        <SectionLabel>{t('sidebar.sections.assignees')}</SectionLabel>
        {assigneesQuery.isLoading ? (
          <div
            className="px-2 py-1 text-[11px] italic text-[color:var(--muted-foreground)]"
            data-testid="sidebar-assignees-loading"
          >
            …
          </div>
        ) : null}
        {assigneesQuery.isError ? (
          <div
            className="px-2 py-1 text-[11px] italic text-[color:var(--muted-foreground)]"
            data-testid="sidebar-assignees-error"
          >
            —
          </div>
        ) : null}
        {!assigneesQuery.isLoading && !assigneesQuery.isError ? (
          sortedAssignees.length === 0 ? (
            <div
              className="px-2 py-1 text-[11px] italic text-[color:var(--muted-foreground)]"
              data-testid="sidebar-assignees-empty"
            >
              —
            </div>
          ) : (
            <ul role="list" className="flex flex-col gap-0.5">
              {sortedAssignees.map(a => {
                const isActive = assignees.includes(a.assignee)
                return (
                  <li key={a.assignee}>
                    <button
                      type="button"
                      data-testid={`sidebar-filter-assignee-${a.assignee}`}
                      data-active={isActive}
                      aria-pressed={isActive}
                      aria-label={t(
                        isActive
                          ? 'sidebar.assigneeFilterAriaActive'
                          : 'sidebar.assigneeFilterAria',
                        { assignee: a.assignee, count: a.count }
                      )}
                      onClick={() => toggleAssignee(a.assignee)}
                      className={cn(
                        'flex w-full items-center gap-2 h-7 px-2 rounded-[var(--radius)] text-[12px] text-start',
                        isActive
                          ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)] font-medium'
                          : 'text-[color:var(--foreground)] hover:bg-[color:var(--sidebar-accent)]'
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="size-2 rounded-[2px] bg-[color:var(--sidebar-accent-foreground)]/30"
                      />
                      <span
                        dir="auto"
                        className="flex-1 [text-align:match-parent] truncate"
                      >
                        {a.assignee}
                      </span>
                      <span className="text-[10px] text-[color:var(--muted-foreground)] font-mono">
                        {a.count}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )
        ) : null}

        <SectionLabel>{t('sidebar.sections.labels')}</SectionLabel>
        {labelsQuery.isLoading ? (
          <div
            className="px-2 py-1 text-[11px] italic text-[color:var(--muted-foreground)]"
            data-testid="sidebar-labels-loading"
          >
            …
          </div>
        ) : null}
        {labelsQuery.isError ? (
          <div
            className="px-2 py-1 text-[11px] italic text-[color:var(--muted-foreground)]"
            data-testid="sidebar-labels-error"
          >
            —
          </div>
        ) : null}
        {!labelsQuery.isLoading && !labelsQuery.isError ? (
          sortedLabels.length === 0 ? (
            <div
              className="px-2 py-1 text-[11px] italic text-[color:var(--muted-foreground)]"
              data-testid="sidebar-labels-empty"
            >
              —
            </div>
          ) : (
            <ul role="list" className="flex flex-col gap-0.5">
              {sortedLabels.map(l => {
                const isActive = labels.includes(l.label)
                return (
                  <li key={l.label}>
                    <button
                      type="button"
                      data-testid={`sidebar-label-${l.label}`}
                      data-active={isActive}
                      data-count={l.count}
                      aria-pressed={isActive}
                      aria-label={t(
                        isActive
                          ? 'sidebar.labelFilterAriaActive'
                          : 'sidebar.labelFilterAria',
                        { label: l.label, count: l.count }
                      )}
                      onClick={() => toggleLabel(l.label)}
                      className={cn(
                        'flex w-full items-center gap-2 h-7 px-2 rounded-[var(--radius)] text-[12px]',
                        isActive
                          ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)] font-medium'
                          : 'text-[color:var(--foreground)] hover:bg-[color:var(--sidebar-accent)]'
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="size-2 rounded-[2px] bg-[color:var(--sidebar-accent-foreground)]/30"
                      />
                      <span className="flex-1 text-start truncate">
                        {l.label}
                      </span>
                      <span className="text-[10px] text-[color:var(--muted-foreground)] font-mono">
                        {l.count}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )
        ) : null}
      </div>
    </aside>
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

/** Section header + body for a single filter dimension.
 *
 * ponytail: the header is a `<div>` (not a `<button>`) so it
 * can't be clicked — the dimension's filter affordance is the
 * per-value chips inside it. Toggling is per-value; "clear this
 * dimension" is left to the IssueListView chip × button (a
 * future "remove dimension" affordance). */
function FilterGroup({
  testidPrefix,
  label,
  count,
  children,
}: FilterGroupProps) {
  return (
    <div className="mt-2" data-testid={testidPrefix}>
      <div className="flex items-center justify-between px-2 pb-1">
        <span className="text-[10px] font-medium uppercase tracking-wider text-[color:var(--muted-foreground)]">
          {label}
        </span>
        <span className="text-[10px] text-[color:var(--muted-foreground)] font-mono">
          ({count})
        </span>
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
  active: readonly string[]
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
      className="flex flex-wrap gap-1 px-2 pb-1"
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
          : 'bg-transparent text-[color:var(--foreground)] border-[color:var(--border)] hover:bg-[color:var(--sidebar-accent)]'
      )}
    >
      {label}
    </button>
  )
}
