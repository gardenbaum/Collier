/**
 * IssueListView — virtualized, sortable, columnar table of issues
 * backed by `bd list --json`.
 *
 * Data: one unfiltered dataset per workspace (`useBeadList`, the
 * `['beads', 'list', cwd, {}]` cache that the watcher patches in
 * place). The sidebar's filter selection (`useIssueFilterStore`) and
 * the column sort are applied locally (`src/lib/issue-filter.ts`,
 * `src/lib/issue-sort.ts`), so changing a filter never spawns bd.
 * The header row, the rows and the filter chips live in
 * `IssueListHeaders`, `IssueRow` and `IssueFilterChips`.
 *
 * The list is windowed with `@tanstack/react-virtual`: the virtualizer
 * measures the scroll container, tracks the scroll position, and hands
 * us only the `getVirtualItems()` that are in (or near) the viewport.
 * At 1000 issues the DOM only ever mounts ~15 rows (5 visible + 2 *
 * OVERSCAN), regardless of how big `data` gets, and a watcher tick
 * that re-fetches the query only re-renders the windowed slice — never
 * the full list.
 *
 * Spec R1 (M1 issue-core) — the rows are rendered as a CSS-grid table
 * with explicit columns (id, title, status, priority, type, assignee)
 * and the existing badges/icons. Headers for status / priority / type
 * / assignee / id are sortable; clicking a header flips the sort
 * direction; clicking a different header resets to `asc`. Virtualization
 * is preserved because the row layout (CSS grid template) is purely
 * visual — the virtualizer's `translateY` is the only positioning, and
 * it works on a grid row the same way it worked on the old flex row.
 *
 * Hard-edged Bauhaus: mono scale only, hard edges (radius 0), inline
 * `style` with design tokens. No animations, no transitions. The brand
 * colour is reserved for destructive + P0 per AC-14; this component
 * never reaches for it.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useQuery } from '@tanstack/react-query'
import { formatBdError } from '@/lib/error-format'
import { filterIssues } from '@/lib/issue-filter'
import { sortIssues, type SortKey, type SortState } from '@/lib/issue-sort'
import type { Issue } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { useBeadList } from '@/hooks/useBeadList'
import { useIssueFilterStateAndActions } from '@/store/use-issue-filter-state'
import { useScrollPositionStore } from '@/store/scroll-position-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { palette, radius, space, type } from '@/lib/design-tokens'
import { BulkActionBar } from './BulkActionBar'
import { IssueFilterChips } from './IssueFilterChips'
import { ColumnHeaders } from './IssueListHeaders'
import { IssueRow } from './IssueRow'
import { COLUMN_COUNT, OVERSCAN, ROW_HEIGHT } from './issue-list-layout'

export interface IssueListViewProps {
  /** Repository root passed to `bd list`. */
  cwd: string
  /** Called when the user clicks (or Enter/Spaces on) a row. */
  onOpenIssue: (id: string) => void
  /** Optional override for the default windowing container height. */
  containerHeight?: number
}

const EMPTY_SELECTION: ReadonlySet<string> = new Set()
const EMPTY_ISSUES: Issue[] = []

/**
 * `bd list --all` hides gates (they show up only for an explicit
 * `--type gate`), so the shared dataset never holds them. While the
 * Gate type filter is active, fetch them separately; the query is a
 * filtered list variant, so watcher bursts refetch it.
 */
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

export function IssueListView({
  cwd,
  onOpenIssue,
  containerHeight = 600,
}: IssueListViewProps) {
  const { t } = useTranslation()
  // The filter selection lives in `useIssueFilterStore` (sidebar
  // chips). The hook keeps per-field selectors internally, so this
  // component only re-renders when a field it reads changes.
  const {
    status,
    priority,
    type: storeType,
    labels,
    assignees,
  } = useIssueFilterStateAndActions()

  // One dataset per workspace: the unfiltered `bd list --all` cache
  // shared with the overview views, the sidebar facets and the
  // watcher patches. Filters narrow it locally (`issue-filter.ts`,
  // same semantics as bd), so a chip click costs no bd call.
  const query = useBeadList(cwd)
  const gates = useGateIssues(cwd, storeType.includes('gate'))

  // ponytail: react-virtual — the scrollable container is the only
  // source of truth for scroll position. The virtualizer measures it,
  // subscribes to scroll/resize, and computes which indices are in
  // (or just outside) the viewport. We render only those.
  const scrollRef = useRef<HTMLDivElement>(null)
  const filteredIssues = useMemo<Issue[]>(
    () =>
      filterIssues(withGates(query.data ?? EMPTY_ISSUES, gates.data), {
        status,
        priority,
        type: storeType,
        labels,
        assignees,
      }),
    [query.data, gates.data, status, priority, storeType, labels, assignees]
  )
  const total = filteredIssues.length

  // M5 keyboard navigation: subscribe to the cursor and pass it to
  // every row so the right one gets the selected visual. Reading
  // via a single selector keeps the re-render surface minimal —
  // only the rows that match the cursor change.
  const selectedRowId = useWorkspaceStore(s => s.selectedRowId)

  // ponytail: sort state lives in component state (not Zustand) because
  // it's pure view state — nothing else in the app needs to react to
  // it, and the active sort shouldn't survive a reload. Clicking the
  // active header toggles asc/desc; clicking a different header
  // resets to `asc` so the user gets a predictable first read.
  const [sort, setSort] = useState<SortState | null>(null)
  const onSortClick = (key: SortKey) => {
    setSort(prev =>
      prev && prev.key === key
        ? { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' }
        : { key, direction: 'asc' }
    )
  }

  // `sortIssues` copies before sorting: the input may be the query
  // cache value itself, which must never be mutated. `null` keeps
  // bd's native order.
  const issues = useMemo(
    () => sortIssues(filteredIssues, sort),
    [filteredIssues, sort]
  )

  // Bulk selection (Collier-qht). Ids stay in the set when a filter
  // hides them, but only the ticked issues still in the list count,
  // so a bulk action never touches an issue the user can't see.
  // The selection is tied to the workspace it was made in: after a
  // workspace switch it reads as empty, so a bulk action can't hit
  // issues with the same ids in another clone (Collier-1b4).
  const [selection, setSelection] = useState<{
    cwd: string
    ids: ReadonlySet<string>
  }>(() => ({ cwd, ids: new Set() }))
  const checked: ReadonlySet<string> =
    selection.cwd === cwd ? selection.ids : EMPTY_SELECTION
  const setChecked = (ids: ReadonlySet<string>) => setSelection({ cwd, ids })
  const checkedIds = issues.filter(i => checked.has(i.id)).map(i => i.id)
  const toggleChecked = (id: string) => {
    const next = new Set(checked)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setChecked(next)
  }

  // ponytail: `useVirtualizer` returns a non-memoizable object (it
  // re-creates internal callbacks on every render). React Compiler
  // can't safely memoize through it, hence the
  // `incompatible-library` warning. The virtualizer is the
  // authoritative source of truth for `getVirtualItems()` / scroll
  // metrics, so we accept the warning at this single call site.
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: total,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: OVERSCAN,
  })

  // M4: per-workspace scroll position. Two effects:
  //   1. restore — once the list has data and the virtualizer has
  //      measured rows, jump to the saved offset (if any). Triggered
  //      on `cwd` change so a workspace switch lands the user where
  //      they left off in that workspace's list. The `rowVirtualizer`
  //      ref pattern lets us avoid putting the virtualizer in the
  //      dependency array (it's recreated on every render).
  //   2. save — a passive scroll listener writes the current
  //      scrollTop to the per-(repo, view) map. Listens on the
  //      scroll element; cleaned up on cwd change.
  const virtualizerRef = useRef(rowVirtualizer)
  virtualizerRef.current = rowVirtualizer

  useEffect(() => {
    if (query.isLoading) return
    if (total === 0) return
    const saved = useScrollPositionStore.getState().getForView(cwd, 'list')
    if (saved > 0) {
      // scrollToOffset is idempotent and safe to call repeatedly
      // — the virtualizer no-ops if the requested offset is out
      // of range for the current item count.
      virtualizerRef.current.scrollToOffset(saved)
    }
    // We intentionally only run this when the data settles for a
    // new (repo, filter) combination, NOT on every scroll — the
    // dependency list is `cwd` so a workspace switch re-runs the
    // restore; a fresh query on the same repo (e.g. a watcher
    // event) doesn't clobber the user's current scroll.
  }, [cwd, query.isLoading, total])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return () => undefined
    const onScroll = () => {
      useScrollPositionStore.getState().setForView('list', el.scrollTop)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
    }
  }, [cwd])

  return (
    <section
      data-testid="issue-list-view"
      aria-label={t('beads.issueList.label')}
      style={containerStyle}
    >
      <IssueFilterChips />

      {checkedIds.length > 0 ? (
        <BulkActionBar
          cwd={cwd}
          selectedIds={checkedIds}
          visibleCount={issues.length}
          onSelectAll={() => setChecked(new Set(issues.map(i => i.id)))}
          onClear={() => setChecked(new Set())}
        />
      ) : null}

      {/* M5 a11y: the table is a real ARIA grid. Two rowgroups
          inside — one for the column headers, one for the virtualized
          body. The body rowgroup is the scroll container (rows beyond
          the viewport are unmounted by `@tanstack/react-virtual`); the
          header rowgroup sits above it as a sibling so it never
          scrolls with the body. The grid's aria-activedescendant
          mirrors the keyboard cursor from `useWorkspaceStore` so
          screen-reader users hear the selected row's content as the
          user walks with j/k. The roving `tabindex` (set on each
          `IssueRow`) gives a single tab stop into the grid — Tab
          lands on the cursor row, j/k walks within. */}
      <div
        role="grid"
        aria-label={t('beads.issueList.label')}
        aria-rowcount={total + 1}
        aria-colcount={COLUMN_COUNT}
        aria-activedescendant={
          selectedRowId !== null ? `${selectedRowId}-row` : undefined
        }
        style={gridWrapperStyle}
      >
        <ColumnHeaders sort={sort} onSortClick={onSortClick} />
        <div
          ref={scrollRef}
          style={{ ...scrollContainerStyle, height: containerHeight }}
          data-testid="issue-list-scroll"
          role="rowgroup"
          aria-label={t('beads.issueList.rows')}
        >
          {query.isLoading ? (
            <div data-testid="list-loading" style={statusStyle}>
              {t('beads.issueList.loading')}
            </div>
          ) : null}
          {query.isError ? (
            <div data-testid="list-error" style={statusStyle}>
              {t('beads.issueList.loadFailed', {
                error: formatBdError(query.error),
              })}
            </div>
          ) : null}
          {!query.isLoading && !query.isError && total === 0 ? (
            <div data-testid="list-empty" style={statusStyle}>
              {t('beads.issueList.empty')}
            </div>
          ) : null}
          {total > 0 ? (
            <div
              data-testid="issue-list-inner"
              style={{
                height: rowVirtualizer.getTotalSize(),
                position: 'relative',
                width: '100%',
              }}
            >
              {/* ponytail: the inner div's height is the *total* list
                height, so the scrollbar reflects the full list. Each
                virtual row is absolutely positioned at
                translateY(start) and only the visible ones (plus
                OVERSCAN) are mounted. */}
              {rowVirtualizer.getVirtualItems().map(virtualItem => {
                const issue = issues[virtualItem.index]
                if (!issue) return null
                return (
                  <IssueRow
                    key={issue.id}
                    issue={issue}
                    onClick={() => onOpenIssue(issue.id)}
                    cwd={cwd}
                    isKeyboardSelected={issue.id === selectedRowId}
                    isChecked={checked.has(issue.id)}
                    onToggleChecked={() => toggleChecked(issue.id)}
                    rowIndex={virtualItem.index}
                    positionStyle={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      height: virtualItem.size,
                      transform: `translateY(${virtualItem.start}px)`,
                    }}
                  />
                )
              })}
            </div>
          ) : null}
        </div>
      </div>

      <footer data-testid="list-footer" style={footerStyle}>
        {t('beads.issueList.footer', { count: total })}
      </footer>
    </section>
  )
}

// ponytail: hard-coded inline styles, mono only, no brand colour.
// radius is always 0 — the design-token `radius.sm` is already 0,
// but the explicit `0` here makes the intent obvious to the next
// maintainer who reaches for the inspector.
const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
  padding: space[3],
}

// ponytail: M5 a11y. The ARIA grid wrapper is a column flex box that
// holds the header rowgroup and the body rowgroup. We deliberately
// give it no border / no padding so it stays visually transparent —
// the rowgroups inside carry the visual chrome (header background,
// scroll border). The wrapper exists purely so screen readers see a
// single `role="grid"` ancestor and so the parent <section>'s
// aria-label is inherited by the column headers / column cells.
const gridWrapperStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
}

const scrollContainerStyle: CSSProperties = {
  overflowY: 'auto',
  border: `1px solid ${palette.border}`,
  borderRadius: radius.sm,
}

const statusStyle: CSSProperties = {
  padding: space[4],
  color: palette.textMuted,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
}

const footerStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
}
