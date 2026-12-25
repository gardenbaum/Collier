/**
 * SidebarNavigation — the area switcher and the active area's views.
 *
 * Work-01 C: five areas (Work, Plan, Agents, Repository, Tools, see
 * `src/lib/navigation.ts`) instead of twelve flat entries plus a
 * workspace menu and palette-only views. The switcher is a tablist
 * (arrow keys, Home/End; Ctrl+Shift+1…5 from anywhere); below it the
 * sidebar lists only the active area's views. Work also lists the
 * workspace's saved views. Every view stays routable through
 * `useWorkspaceStore.setActiveView` and the palette.
 *
 * Saved views (Collier wave «Ein Datenbestand, ein Blick», package
 * 2) store the issue list's filter + sort under a name per
 * workspace; see `src/store/saved-views-store.ts`.
 */
import {
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  Bookmark,
  Bot,
  Database,
  ListTodo,
  Map as MapIcon,
  Plus,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react'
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
import { useUIStore } from '@/store/ui-store'
import { goToArea, useActiveArea } from '@/store/area-store'
import {
  AREA_IDS,
  AREA_LABEL_KEYS,
  AREA_VIEWS,
  NAV_VIEW_LABEL_KEYS,
  type AreaId,
} from '@/lib/navigation'

const AREA_ICONS: Record<AreaId, LucideIcon> = {
  work: ListTodo,
  plan: MapIcon,
  agents: Bot,
  repository: Database,
  tools: Wrench,
}

export function SidebarNavigation() {
  const { t } = useTranslation()
  const activeView = useWorkspaceStore(s => s.activeView)
  const repoPath = useWorkspaceStore(s => s.repoPath)
  const area = useActiveArea()
  const attentionCount = useAttention(repoPath).items.length

  const viewButton = (view: WorkspaceView) => (
    <li key={view}>
      <NavButton
        testid={`sidebar-view-${view}`}
        active={view === activeView}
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
      <AreaSwitcher active={area} />
      <SectionLabel>{t(AREA_LABEL_KEYS[area])}</SectionLabel>
      <ul
        role="list"
        id="sidebar-area-panel"
        data-testid={`sidebar-area-panel-${area}`}
        className="flex flex-col gap-0.5"
      >
        {AREA_VIEWS[area].map(view => viewButton(view))}
        {area === 'work' && repoPath !== null ? (
          <SavedViews repo={repoPath} />
        ) : null}
        {area === 'tools' ? (
          <li>
            <NavButton
              testid="sidebar-open-diagnostics"
              active={false}
              onClick={() => useUIStore.getState().setDiagnosticsOpen(true)}
            >
              <Activity className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {t('commands.openDiagnostics.label')}
              </span>
            </NavButton>
          </li>
        ) : null}
      </ul>
    </nav>
  )
}

/**
 * The five areas as a tablist: one tab stop, arrow keys and
 * Home/End move between the areas and open them (automatic
 * activation, like the view tabs).
 */
function AreaSwitcher({ active }: { active: AreaId }) {
  const { t } = useTranslation()
  const refs = useRef<Partial<Record<AreaId, HTMLButtonElement | null>>>({})

  const move = (event: KeyboardEvent<HTMLButtonElement>, from: AreaId) => {
    const index = AREA_IDS.indexOf(from)
    const last = AREA_IDS.length - 1
    const target =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? AREA_IDS[index === last ? 0 : index + 1]
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? AREA_IDS[index === 0 ? last : index - 1]
          : event.key === 'Home'
            ? AREA_IDS[0]
            : event.key === 'End'
              ? AREA_IDS[last]
              : undefined
    if (target === undefined) return
    event.preventDefault()
    goToArea(target)
    refs.current[target]?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label={t('sidebar.areas.label')}
      data-testid="sidebar-areas"
      className="mb-2 grid grid-cols-5 gap-0.5 rounded-[var(--radius)] bg-[color:var(--sidebar-accent)]/50 p-0.5"
    >
      {AREA_IDS.map((area, index) => {
        const Icon = AREA_ICONS[area]
        const selected = area === active
        const label = t(AREA_LABEL_KEYS[area])
        return (
          <button
            key={area}
            ref={el => {
              refs.current[area] = el
            }}
            type="button"
            role="tab"
            id={`sidebar-area-${area}`}
            data-testid={`sidebar-area-${area}`}
            aria-selected={selected}
            aria-controls="sidebar-area-panel"
            aria-label={label}
            aria-keyshortcuts={`Control+Shift+${index + 1}`}
            title={`${label} (Ctrl+Shift+${index + 1})`}
            tabIndex={selected ? 0 : -1}
            onClick={() => goToArea(area)}
            onKeyDown={e => move(e, area)}
            className={cn(
              'flex h-7 items-center justify-center rounded-[calc(var(--radius)-2px)] transition-colors',
              selected
                ? 'bg-[color:var(--card)] text-[color:var(--accent-text)] shadow-sm'
                : 'text-[color:var(--muted-foreground)] hover:text-[color:var(--foreground)]'
            )}
          >
            <Icon className="size-3.5" aria-hidden="true" />
          </button>
        )
      })}
    </div>
  )
}

interface NavButtonProps {
  testid: string
  active: boolean
  onClick: () => void
  children: ReactNode
}

function NavButton({ testid, active, onClick, children }: NavButtonProps) {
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
          <form onSubmit={save} className="pr-1">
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
            className="flex h-7 w-full items-center gap-1.5 rounded-[var(--radius)] px-2 text-[11px] text-[color:var(--muted-foreground)] hover:bg-[color:var(--sidebar-accent)] hover:text-[color:var(--foreground)]"
          >
            <Plus className="size-3 shrink-0" aria-hidden="true" />
            {t('sidebar.savedViews.save')}
          </button>
        </li>
      ) : null}
    </>
  )
}
