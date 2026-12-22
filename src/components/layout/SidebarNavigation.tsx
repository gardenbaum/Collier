/**
 * SidebarNavigation — the workspace's main areas in the sidebar.
 *
 * A few areas instead of twelve flat views: Overview, «Braucht
 * dich» (with a counter), Issues (its list views and the user's
 * saved views) and Graph. The
 * tool views (sync, worktrees, swarms, raw command) left the
 * sidebar: sync sits in the page header and the workspace menu,
 * worktrees in the workspace menu, swarms and the raw command panel
 * in the command palette. Every view stays routable through
 * `useWorkspaceStore.setActiveView`.
 *
 * Saved views (Collier wave «Ein Datenbestand, ein Blick», package
 * 2) store the issue list's filter + sort under a name per
 * workspace; see `src/store/saved-views-store.ts`.
 */
import { useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Bookmark, Plus, X } from 'lucide-react'
import { SectionLabel } from '@/components/atoms'
import { cn } from '@/lib/utils'
import { useWorkspaceStore, type WorkspaceView } from '@/store/workspace-store'
import { useIssueFilterStore } from '@/store/issue-filter-store'
import { useIssueTableStore } from '@/store/issue-table-store'
import { isDefaultTable } from '@/lib/table-columns'
import { useIssueSortStore } from '@/store/issue-sort-store'
import {
  useSavedViews,
  useSavedViewsStore,
  type SavedView,
} from '@/store/saved-views-store'
import { isEmptySelection } from '@/lib/issue-filter'
import { useAttention } from '@/hooks/useAttention'
import {
  ISSUE_VIEWS,
  NAV_VIEW_LABEL_KEYS,
  PRIMARY_VIEWS_AFTER_ISSUES,
  PRIMARY_VIEWS_BEFORE_ISSUES,
} from '@/lib/navigation'

export function SidebarNavigation() {
  const { t } = useTranslation()
  const activeView = useWorkspaceStore(s => s.activeView)
  const repoPath = useWorkspaceStore(s => s.repoPath)
  const attentionCount = useAttention(repoPath).items.length

  const viewButton = (view: WorkspaceView, nested = false) => (
    <li key={view}>
      <NavButton
        testid={`sidebar-view-${view}`}
        active={view === activeView}
        nested={nested}
        onClick={() => useWorkspaceStore.getState().setActiveView(view)}
      >
        <span className="truncate">{t(NAV_VIEW_LABEL_KEYS[view])}</span>
        {view === 'attention' && attentionCount > 0 ? (
          <span
            data-testid="sidebar-attention-count"
            aria-label={t('beads.views.attention.badge', {
              count: attentionCount,
            })}
            className="ml-auto rounded-full bg-[color:var(--accent)]/25 px-1.5 text-[10px] font-medium tabular-nums"
          >
            {attentionCount}
          </span>
        ) : null}
      </NavButton>
    </li>
  )

  return (
    <nav aria-label={t('sidebar.sections.views')}>
      <SectionLabel>{t('sidebar.sections.views')}</SectionLabel>
      <ul role="list" className="flex flex-col gap-0.5">
        {PRIMARY_VIEWS_BEFORE_ISSUES.map(view => viewButton(view))}
        <li>
          <span
            className="flex h-7 items-center px-2 text-[12px] text-[color:var(--muted-foreground)]"
            data-testid="sidebar-area-issues"
          >
            {t('sidebar.areas.issues')}
          </span>
          <ul role="list" className="flex flex-col gap-0.5">
            {ISSUE_VIEWS.map(view => viewButton(view, true))}
            {repoPath !== null ? <SavedViews repo={repoPath} /> : null}
          </ul>
        </li>
        {PRIMARY_VIEWS_AFTER_ISSUES.map(view => viewButton(view))}
      </ul>
    </nav>
  )
}

interface NavButtonProps {
  testid: string
  active: boolean
  nested?: boolean
  onClick: () => void
  children: ReactNode
}

function NavButton({
  testid,
  active,
  nested = false,
  onClick,
  children,
}: NavButtonProps) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-active={active}
      data-testid={testid}
      onClick={onClick}
      className={cn(
        'flex w-full min-w-0 items-center gap-1.5 h-7 px-2 rounded-[var(--radius)] text-[12px] transition-colors',
        nested && 'pl-5',
        active
          ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)] font-medium'
          : 'text-[color:var(--foreground)] hover:bg-[color:var(--sidebar-accent)]'
      )}
    >
      {children}
    </button>
  )
}

/** The workspace's saved views plus the "save current view" form. */
function SavedViews({ repo }: { repo: string }) {
  const { t } = useTranslation()
  const views = useSavedViews(repo)
  const activeView = useWorkspaceStore(s => s.activeView)
  const hasFilter = useIssueFilterStore(s => !isEmptySelection(s))
  const sort = useIssueSortStore(s => s.sort)
  const tableChanged = useIssueTableStore(s => !isDefaultTable(s.table))
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')

  const canSave =
    activeView === 'list' && (hasFilter || sort !== null || tableChanged)

  const apply = (view: SavedView) => {
    useIssueFilterStore.getState().setFilter(view.filter)
    useIssueSortStore.getState().setSort(view.sort)
    if (view.table) useIssueTableStore.getState().setTable(view.table)
    useWorkspaceStore.getState().setActiveView('list')
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    if (trimmed === '') return
    const { status, priority, type, labels, assignees, schedule } =
      useIssueFilterStore.getState()
    useSavedViewsStore
      .getState()
      .saveView(
        repo,
        trimmed,
        { status, priority, type, labels, assignees, schedule },
        useIssueSortStore.getState().sort,
        useIssueTableStore.getState().table
      )
    setName('')
    setNaming(false)
  }

  return (
    <>
      {views.map(view => (
        <li key={view.id} className="group flex items-center">
          <NavButton
            testid={`sidebar-saved-view-${view.name}`}
            active={false}
            nested
            onClick={() => apply(view)}
          >
            <Bookmark className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{view.name}</span>
          </NavButton>
          <button
            type="button"
            data-testid={`sidebar-saved-view-${view.name}-delete`}
            aria-label={t('sidebar.savedViews.delete', { name: view.name })}
            onClick={() =>
              useSavedViewsStore.getState().deleteView(repo, view.id)
            }
            className="ml-0.5 flex size-6 shrink-0 items-center justify-center rounded-[var(--radius)] text-[color:var(--muted-foreground)] opacity-0 hover:text-[color:var(--foreground)] group-hover:opacity-100 focus-visible:opacity-100"
          >
            <X size={10} aria-hidden="true" />
          </button>
        </li>
      ))}
      {naming ? (
        <li>
          <form onSubmit={save} className="pl-5 pr-1">
            <input
              // The form only opens on an explicit click, so moving
              // focus into it is the expected next step.
              autoFocus
              data-testid="sidebar-saved-view-name"
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape') {
                  setNaming(false)
                  setName('')
                }
              }}
              onBlur={() => {
                if (name.trim() === '') setNaming(false)
              }}
              placeholder={t('sidebar.savedViews.namePlaceholder')}
              aria-label={t('sidebar.savedViews.namePlaceholder')}
              className="h-7 w-full rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-2 text-[12px]"
            />
          </form>
        </li>
      ) : canSave ? (
        <li>
          <button
            type="button"
            data-testid="sidebar-saved-view-save"
            onClick={() => setNaming(true)}
            className="flex h-7 w-full items-center gap-1.5 rounded-[var(--radius)] pl-5 pr-2 text-[11px] text-[color:var(--muted-foreground)] hover:bg-[color:var(--sidebar-accent)] hover:text-[color:var(--foreground)]"
          >
            <Plus className="size-3 shrink-0" aria-hidden="true" />
            {t('sidebar.savedViews.save')}
          </button>
        </li>
      ) : null}
    </>
  )
}
