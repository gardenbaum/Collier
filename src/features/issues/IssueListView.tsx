/**
 * IssueListView — virtualized, sortable, columnar table of issues
 * backed by `bd list --json`.
 *
 * Data: one unfiltered dataset per workspace (`useFilteredIssues` over
 * `useBeadList`, the workspace rows store that the watcher sync
 * writes). The sidebar's filter selection (`useIssueFilterStore`) and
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
import { useElementWidth } from '@/hooks/use-element-width'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useQueryClient } from '@tanstack/react-query'
import { prefetchRowUnderPointer } from '@/lib/issue-show-query'
import { formatBdError } from '@/lib/error-format'
import { sortIssues, type SortKey } from '@/lib/issue-sort'
import { useIssueSortStore } from '@/store/issue-sort-store'
import { useFilteredIssues } from '@/hooks/useFilteredIssues'
import { GateQueryNotice } from './GateQueryNotice'
import { useScrollPositionStore } from '@/store/scroll-position-store'
import { registerRowNavigator } from '@/lib/row-navigator'
import { useInactiveHalf } from '@/lib/split-half'
import { useWorkspacePending } from '@/lib/workspace-rows'
import { useWorkspaceStore } from '@/store/workspace-store'
import { palette, radius, space, type } from '@/lib/design-tokens'
import { BulkActionBar } from './BulkActionBar'
import { IssueFilterChips } from './IssueFilterChips'
import { ColumnHeaders } from './IssueListHeaders'
import { IssueRow } from './IssueRow'
import { IssueGroupRow } from './IssueGroupRow'
import { OVERSCAN } from './issue-list-layout'
import {
  columnWidth,
  fitColumns,
  groupRows,
  ROW_HEIGHTS,
} from '@/lib/table-columns'
import { useIssueTableStore } from '@/store/issue-table-store'
import { useStatusCatalog } from '@/hooks/useStatusCatalog'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'

export interface IssueListViewProps {
  /** Repository root passed to `bd list`. */
  cwd: string
  /** Called when the user clicks (or Enter/Spaces on) a row. */
  onOpenIssue: (id: string) => void
  /**
   * Fixed height of the scrolling rows, for tests. Left out, the rows
   * take the space the view has left, so the footer stays inside the
   * window at any window height.
   */
  containerHeight?: number
}

const EMPTY_SELECTION: ReadonlySet<string> = new Set()

export function IssueListView({
  cwd,
  onOpenIssue,
  containerHeight,
}: IssueListViewProps) {
  const { t } = useTranslation()
  // One dataset per workspace, narrowed locally by the sidebar
  // filters (`useFilteredIssues`, shared with the board).
  const { query, gates, issues: filteredIssues } = useFilteredIssues(cwd)
  const scrollRef = useRef<HTMLDivElement>(null)
  const total = filteredIssues.length
  const table = useIssueTableStore(s => s.table)
  // Columns give way when the list is narrow (detail pane open), so
  // the title stays readable.
  const [measureRef, listWidth] = useElementWidth<HTMLDivElement>()
  const { columns, template } = fitColumns(table, listWidth)
  const rowHeight = ROW_HEIGHTS[table.density]
  const { statusNames } = useStatusCatalog(cwd)
  const pending = useWorkspacePending(cwd)
  // Collapsed groups belong to one grouping; switching the grouping
  // starts with every group open.
  const [collapsed, setCollapsed] = useState<{
    groupBy: string
    keys: ReadonlySet<string>
  }>(() => ({ groupBy: table.groupBy, keys: new Set() }))
  const collapsedKeys: ReadonlySet<string> =
    collapsed.groupBy === table.groupBy ? collapsed.keys : EMPTY_SELECTION
  const toggleGroup = (key: string) => {
    const next = new Set(collapsedKeys)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setCollapsed({ groupBy: table.groupBy, keys: next })
  }

  // M5 keyboard navigation: subscribe to the cursor and pass it to
  // every row so the right one gets the selected visual. Reading
  // via a single selector keeps the re-render surface minimal —
  // only the rows that match the cursor change.
  const selectedRowId = useWorkspaceStore(s => s.selectedRowId)
  const queryClient = useQueryClient()

  // The sort lives in `useIssueSortStore` so a saved view can carry
  // it. Clicking the active header toggles asc/desc; another header
  // starts at `asc`.
  const sort = useIssueSortStore(s => s.sort)
  const onSortClick = (key: SortKey) => {
    useIssueSortStore.getState().toggleSort(key)
  }

  // `sortIssues` copies before sorting: the input may be the query
  // cache value itself, which must never be mutated. `null` keeps
  // bd's native order.
  const issues = useMemo(
    () => sortIssues(filteredIssues, sort),
    [filteredIssues, sort]
  )
  const rows = groupRows(issues, table.groupBy, collapsedKeys, statusNames)
  const titles = new Map(filteredIssues.map(i => [i.id, i.title]))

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
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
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
  const rowsRef = useRef(rows)
  rowsRef.current = rows

  // Work-01 B: j/k walk the whole list, not only the mounted window.
  // Only the active half of a split takes the keys (Tempo-01 7b).
  const inactiveHalf = useInactiveHalf() !== null
  useEffect(
    () =>
      inactiveHalf
        ? undefined
        : registerRowNavigator({
            ids: () =>
              rowsRef.current.flatMap(r =>
                r.kind === 'issue' ? [r.issue.id] : []
              ),
            reveal: id => {
              const index = rowsRef.current.findIndex(
                r => r.kind === 'issue' && r.issue.id === id
              )
              if (index === -1) return
              virtualizerRef.current.scrollToIndex(index, { align: 'auto' })
              focusRowSoon(id)
            },
          }),
    [inactiveHalf]
  )

  // A density change resizes every row: drop the cached sizes.
  useEffect(() => {
    virtualizerRef.current.measure()
  }, [rowHeight])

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
        tabIndex={-1}
        aria-label={t('beads.issueList.label')}
        aria-rowcount={rows.length + 1}
        aria-colcount={columns.length}
        aria-activedescendant={
          selectedRowId !== null ? `${selectedRowId}-row` : undefined
        }
        style={gridWrapperStyle}
      >
        <ColumnHeaders
          sort={sort}
          onSortClick={onSortClick}
          columns={columns}
          template={template}
          widthOf={id => columnWidth(table, id)}
          onResize={(id, px) => useIssueTableStore.getState().setWidth(id, px)}
        />
        <GateQueryNotice gates={gates} />
        <div
          ref={el => {
            scrollRef.current = el
            measureRef(el)
          }}
          style={
            containerHeight === undefined
              ? { ...scrollContainerStyle, ...fillStyle }
              : { ...scrollContainerStyle, height: containerHeight }
          }
          data-testid="issue-list-scroll"
          role="rowgroup"
          onPointerOver={e =>
            prefetchRowUnderPointer(
              queryClient,
              cwd,
              useWorkspaceStore.getState().selectedIssueId !== null,
              e.target
            )
          }
          aria-label={t('beads.issueList.rows')}
        >
          {query.isLoading ? (
            <div data-testid="list-loading" style={statusStyle}>
              {t('beads.issueList.loading')}
            </div>
          ) : null}
          {query.isError ? (
            <ErrorNotice
              data-testid="list-error"
              className="m-3"
              onRetry={() => void query.refetch()}
              retrying={query.isFetching}
            >
              {t('beads.issueList.loadFailed', {
                error: formatBdError(query.error),
              })}
            </ErrorNotice>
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
                const row = rows[virtualItem.index]
                if (!row) return null
                const positionStyle: CSSProperties = {
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: virtualItem.size,
                  transform: `translateY(${virtualItem.start}px)`,
                }
                if (row.kind === 'group') {
                  return (
                    <IssueGroupRow
                      key={`group:${row.key}`}
                      groupBy={table.groupBy}
                      groupKey={row.key}
                      count={row.count}
                      collapsed={row.collapsed}
                      epicTitle={titles.get(row.key)}
                      colCount={columns.length}
                      rowIndex={virtualItem.index}
                      onToggle={() => toggleGroup(row.key)}
                      positionStyle={positionStyle}
                    />
                  )
                }
                const issue = row.issue
                return (
                  <IssueRow
                    key={issue.id}
                    issue={issue}
                    onClick={() => onOpenIssue(issue.id)}
                    cwd={cwd}
                    isKeyboardSelected={issue.id === selectedRowId}
                    isPending={pending.has(issue.id)}
                    isChecked={checked.has(issue.id)}
                    onToggleChecked={() => toggleChecked(issue.id)}
                    rowIndex={virtualItem.index}
                    columns={columns}
                    template={template}
                    positionStyle={positionStyle}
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
// The view fills the height its parent leaves (flex: 1, minHeight: 0)
// and the rows scroll inside it. A fixed 600 px row area pushed the
// footer below the window whenever the window was shorter than the
// chrome plus 600 px (lj0.11, seen first on Windows at 700 px).
const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
  padding: space[3],
  flex: 1,
  minHeight: 0,
}

const fillStyle: CSSProperties = {
  flex: 1,
  minHeight: 0,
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
  flex: 1,
  minHeight: 0,
}

/**
 * Focus the row of `id` once it is mounted: right away when it is,
 * else after the virtualizer rendered the scrolled window.
 */
function focusRowSoon(id: string, attempts = 3): void {
  // Both halves of a split can show the row: take the active half's.
  const scope = document.querySelector('[data-half-active="true"]') ?? document
  const row = scope.querySelector<HTMLElement>(
    `[id="${id.replace(/["\\]/g, '\\$&')}-row"]`
  )
  if (row !== null) {
    if (document.activeElement !== row) row.focus({ preventScroll: true })
    return
  }
  if (attempts > 0) {
    requestAnimationFrame(() => focusRowSoon(id, attempts - 1))
  }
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
  flexShrink: 0,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
}
