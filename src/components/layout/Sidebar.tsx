/**
 * Sidebar — workspace views and the assignee / label lists.
 *
 * The status, priority, type and date chips moved to the filter panel
 * above «All issues» (`IssueFilterPanel`, UI package 4): they filter
 * only that view. Toggling an assignee or label writes to
 * `useIssueFilterStore`; the list narrows the cached issues locally,
 * so a click costs no bd call.
 *
 * Agent identities («Grace Hopper/00e8ac1a») are grouped under
 * their person (`groupAssignees`): one row with the total, the
 * identities folded below it.
 *
 * Active state is shown by `data-active="true"` on the button. Test
 * selectors (and E2E) use the data attribute rather than visual class.
 */
import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { groupAssignees, type AssigneeGroup } from '@/lib/assignee-groups'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { SectionLabel } from '@/components/atoms'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useIssueFilterStateAndActions } from '@/store/use-issue-filter-state'
import type { AssigneeWithCount, LabelWithCount } from '@/lib/bindings'
import { useAssigneeFacets, useLabelFacets } from '@/hooks/useIssueFacets'
import { SidebarNavigation } from './SidebarNavigation'
import { useActiveArea } from '@/store/area-store'

export function Sidebar() {
  const { t } = useTranslation()
  const repoPath = useWorkspaceStore(s => s.repoPath)
  const area = useActiveArea()

  // ponytail: collapsed from 11 inline selectors into one hook
  // call — see `src/store/use-issue-filter-state.ts` for the
  // subscription model. The hook keeps per-field selectors
  // internally, so this component still only re-renders when
  // one of the fields it actually reads changes (per AGENTS.md).
  // The variable name `issueType` is preserved for downstream
  // code; the hook returns the field as `type` and we rename on
  // destructure.
  const { labels, assignees, toggleLabel, toggleAssignee } =
    useIssueFilterStateAndActions()

  // Labels and assignees are counted from the workspace's issue
  // dataset (`useBeadList`), so they cost no bd call of their own and
  // update with the same watcher patch as the list.
  const labelsQuery = useLabelFacets(repoPath)

  const assigneesQuery = useAssigneeFacets(repoPath)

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
      data-region="sidebar"
      tabIndex={-1}
      aria-label={t('sidebar.label')}
    >
      <div className="flex-1 overflow-y-auto px-2 py-3">
        <SidebarNavigation />

        {/* Work-01 C: the filter chips belong to the Work area. */}
        {area === 'work' ? (
          <>
            <SectionLabel>{t('sidebar.sections.assignees')}</SectionLabel>
            {assigneesQuery.isLoading ? (
              <div
                className="px-2 py-1 text-2xs italic text-[color:var(--muted-foreground)]"
                data-testid="sidebar-assignees-loading"
              >
                …
              </div>
            ) : null}
            {assigneesQuery.isError ? (
              <div
                className="px-2 py-1 text-2xs italic text-[color:var(--muted-foreground)]"
                data-testid="sidebar-assignees-error"
              >
                —
              </div>
            ) : null}
            {!assigneesQuery.isLoading && !assigneesQuery.isError ? (
              sortedAssignees.length === 0 ? (
                <div
                  className="px-2 py-1 text-2xs italic text-[color:var(--muted-foreground)]"
                  data-testid="sidebar-assignees-empty"
                >
                  —
                </div>
              ) : (
                <ul role="list" className="flex flex-col gap-0.5">
                  {groupAssignees(sortedAssignees).map(group =>
                    group.identities.length === 1 && group.identities[0] ? (
                      <li key={group.person}>
                        <AssigneeButton
                          entry={group.identities[0]}
                          active={assignees}
                          onToggle={toggleAssignee}
                        />
                      </li>
                    ) : (
                      <AssigneeGroupItem
                        key={group.person}
                        group={group}
                        active={assignees}
                        onToggle={toggleAssignee}
                      />
                    )
                  )}
                </ul>
              )
            ) : null}

            <SectionLabel>{t('sidebar.sections.labels')}</SectionLabel>
            {labelsQuery.isLoading ? (
              <div
                className="px-2 py-1 text-2xs italic text-[color:var(--muted-foreground)]"
                data-testid="sidebar-labels-loading"
              >
                …
              </div>
            ) : null}
            {labelsQuery.isError ? (
              <div
                className="px-2 py-1 text-2xs italic text-[color:var(--muted-foreground)]"
                data-testid="sidebar-labels-error"
              >
                —
              </div>
            ) : null}
            {!labelsQuery.isLoading && !labelsQuery.isError ? (
              sortedLabels.length === 0 ? (
                <div
                  className="px-2 py-1 text-2xs italic text-[color:var(--muted-foreground)]"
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
                          onClick={() => toggleLabel(l.label)}
                          className={cn(
                            'flex w-full items-center gap-2 h-7 px-2 rounded-[var(--radius)] text-xs',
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
                          {/* Named by its visible text (WCAG 2.5.3);
                              aria-pressed says whether it filters. */}
                          <span className="sr-only">, </span>
                          <span className="text-3xs text-[color:var(--muted-foreground)] font-mono">
                            {l.count}
                          </span>
                          <span className="sr-only">
                            {' '}
                            {t('sidebar.labelIssues', { count: l.count })}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )
            ) : null}
          </>
        ) : null}
      </div>
    </aside>
  )
}

/** One assignee identity as a filter toggle (the former row). */
function AssigneeButton({
  entry,
  active,
  onToggle,
  label = entry.assignee,
  indent = false,
}: {
  entry: AssigneeWithCount
  active: readonly string[]
  onToggle: (assignee: string) => void
  label?: string
  indent?: boolean
}) {
  const { t } = useTranslation()
  const isActive = active.includes(entry.assignee)
  return (
    <button
      type="button"
      data-testid={`sidebar-filter-assignee-${entry.assignee}`}
      data-active={isActive}
      aria-pressed={isActive}
      aria-label={t(
        isActive
          ? 'sidebar.assigneeFilterAriaActive'
          : 'sidebar.assigneeFilterAria',
        { assignee: entry.assignee, count: entry.count }
      )}
      title={entry.assignee}
      onClick={() => onToggle(entry.assignee)}
      className={cn(
        'flex w-full items-center gap-2 h-7 px-2 rounded-[var(--radius)] text-xs text-start',
        indent && 'ps-6',
        isActive
          ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)] font-medium'
          : 'text-[color:var(--foreground)] hover:bg-[color:var(--sidebar-accent)]'
      )}
    >
      {indent ? null : (
        <span
          aria-hidden="true"
          className="size-2 rounded-[2px] bg-[color:var(--sidebar-accent-foreground)]/30"
        />
      )}
      <span className="flex-1 truncate">{label}</span>
      <span className="text-3xs text-[color:var(--muted-foreground)] font-mono">
        {entry.count}
      </span>
    </button>
  )
}

/**
 * A person with several identities (agents claim as «Name/<id>»): one
 * row with the total that filters by all of them, and a fold button
 * that shows the identities one by one.
 */
function AssigneeGroupItem({
  group,
  active,
  onToggle,
}: {
  group: AssigneeGroup
  active: readonly string[]
  onToggle: (assignee: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const names = group.identities.map(i => i.assignee)
  const allActive = names.every(name => active.includes(name))
  const toggleAll = () => {
    for (const name of names) {
      if (active.includes(name) === allActive) onToggle(name)
    }
  }
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <li data-testid={`sidebar-assignee-group-${group.person}`}>
      <div className="flex items-center">
        <button
          type="button"
          data-testid={`sidebar-assignee-group-toggle-${group.person}`}
          aria-expanded={open}
          aria-label={t('sidebar.assigneeGroupFold', {
            person: group.person,
            count: names.length,
          })}
          onClick={() => setOpen(value => !value)}
          className="flex size-7 shrink-0 items-center justify-center rounded-[var(--radius)] text-[color:var(--muted-foreground)] hover:bg-[color:var(--sidebar-accent)]"
        >
          <Chevron size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid={`sidebar-assignee-group-filter-${group.person}`}
          data-active={allActive}
          aria-pressed={allActive}
          aria-label={t(
            allActive
              ? 'sidebar.assigneeFilterAriaActive'
              : 'sidebar.assigneeFilterAria',
            { assignee: group.person, count: group.total }
          )}
          onClick={toggleAll}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-2 h-7 pe-2 rounded-[var(--radius)] text-xs text-start',
            allActive
              ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)] font-medium'
              : 'text-[color:var(--foreground)] hover:bg-[color:var(--sidebar-accent)]'
          )}
        >
          <span className="flex-1 truncate">{group.person}</span>
          <span className="text-3xs text-[color:var(--muted-foreground)] font-mono">
            {group.total}
          </span>
        </button>
      </div>
      {open ? (
        <ul role="list" className="flex flex-col gap-0.5">
          {group.identities.map(entry => (
            <li key={entry.assignee}>
              <AssigneeButton
                entry={entry}
                active={active}
                onToggle={onToggle}
                indent
                label={
                  entry.assignee === group.person
                    ? t('sidebar.assigneeSelf', { person: group.person })
                    : entry.assignee.slice(group.person.length + 1)
                }
              />
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}
