/**
 * EpicView — collapsible tree of epics with progress bars.
 *
 * M2 epic tree (R5 in the milestone). Reads the full issue list via
 * `commands.bdList({ cwd, filters: {} })` (the Rust command passes
 * `--all` so closed issues are visible by default — see
 * src-tauri/src/beads/list.rs), groups children by their `parent`
 * field, and renders the epics as a depth-2 tree:
 *
 *   ▸ Epic A             [████░░░] 2/5
 *     • Auth epic child
 *     • Auth epic child
 *   ▾ Epic B             [████████] 3/3
 *     • Perf epic child
 *     …
 *
 * Each epic row has:
 *   - expand/collapse chevron (clickable button)
 *   - StatusPill + PriorityDot + title + id (clickable to open detail)
 *   - progress bar (closed children / total children) + counts
 *
 * Each child row, when expanded, is a clickable button that opens
 * the issue detail via `onOpenIssue`.
 *
 * State onion: the issue rows come from `useBeadList` (the
 * workspace rows store), expand/collapse state is a
 * local `useState<Set<string>>` of expanded epic ids. Default: all
 * epics expanded — the user can collapse the ones they don't care
 * about; collapsing on view change is the follow-up (persisted
 * `useWorkspaceStore` slice is out of scope for R5).
 *
 * Keyboard navigation (arrow/h/l) is deferred to R6 — the data-testid
 * hooks are in place so the follow-up can bind without touching the
 * DOM.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Layers } from 'lucide-react'
import type { IssueRow } from '@/lib/tauri-bindings'
import { palette, radius, space, type } from '@/lib/design-tokens'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useBeadList } from '@/hooks/useBeadList'
import { formatError } from '@/lib/error-format'
import { EmptyState } from '@/components/atoms'
import {
  COLLAPSED_ROW_HEIGHT,
  DEFAULT_CONTAINER_HEIGHT,
  ROW_OVERSCAN,
  estimateRowHeight,
} from './epicViewSizing'
import { EpicTreeRow } from './EpicTreeRow'

export interface EpicViewProps {
  /** Repository root passed to `bd list`. */
  cwd: string
  /** Called when a row is activated — opens the issue detail drawer. */
  onOpenIssue: (id: string) => void
  /**
   * M6 perf: explicit pixel height for the scroll container.
   * The virtualizer reads `offsetHeight` to compute which rows
   * are in view, so without a non-zero container the
   * virtualizer falls back to mounting every row. Defaults
   * to 600px (matches IssueListView's default) so the
   * production layout always virtualises; tests can pass a
   * smaller value for tighter DOM-shape assertions.
   */
  containerHeight?: number
}

const listStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  overflowY: 'auto',
  flex: 1,
  minHeight: 0,
}

const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
  color: palette.textPrimary,
  fontFamily: type.fontFamily.sans,
}

const errorStyle: CSSProperties = {
  fontSize: type.fontSize.sm,
  color: palette.danger,
  padding: space[4],
}

const loadingRowStyle: CSSProperties = {
  padding: space[4],
  display: 'flex',
  flexDirection: 'column',
  gap: space[3],
}

const skeletonBarStyle: CSSProperties = {
  height: 12,
  backgroundColor: palette.surfaceHigh,
  borderRadius: radius.sm,
}

export function EpicView({
  cwd,
  onOpenIssue,
  containerHeight = DEFAULT_CONTAINER_HEIGHT,
}: EpicViewProps) {
  const { t } = useTranslation()
  const { data, isLoading, error } = useBeadList(cwd)
  // M5 keyboard navigation: the cursor highlights the active epic
  // (or epic child) so `j`/`k` give visible feedback and `h`/`l`
  // can collapse/expand the selected epic.
  const selectedRowId = useWorkspaceStore(s => s.selectedRowId)

  // Build the tree client-side. Epics are top-level (no parent, type=epic).
  // Children are grouped by `parent` so each epic can render its subtree.
  const tree = useMemo(() => {
    const issues = data ?? []
    const epics = issues
      .filter(i => i.issue_type === 'epic' && i.parent == null)
      // Stable order: highest priority first, then by id for determinism.
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
    const childrenByParent = new Map<string, IssueRow[]>()
    for (const issue of issues) {
      const parentId: string | null = issue.parent ?? null
      if (parentId === null) continue
      const list = childrenByParent.get(parentId) ?? []
      list.push(issue)
      childrenByParent.set(parentId, list)
    }
    // Sort each child's children list by id so the render is deterministic
    // and the E2E spec can assert on the first child id.
    for (const list of childrenByParent.values()) {
      list.sort((a, b) => a.id.localeCompare(b.id))
    }
    return { epics, childrenByParent }
  }, [data])

  // Default state: every epic expanded. The user can collapse individual
  // epics; the choice lives only for the lifetime of this view.
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  // Keep `expanded` in sync when the query first resolves — the
  // `useState` initializer above ran before `data` arrived, so it
  // initialised with the empty `tree.epics` list. As soon as we
  // have the real list and the user has expressed no preference
  // (no manual toggle yet), open all epics. Subsequent re-renders
  // (e.g. when the file-watcher pushes a fresh list) leave the
  // user's collapse choices alone.
  const [initialized, setInitialized] = useState(false)
  if (!initialized && tree.epics.length > 0 && expanded.size === 0) {
    setExpanded(new Set(tree.epics.map(e => e.id)))
    setInitialized(true)
  } else if (!initialized && tree.epics.length === 0 && data !== undefined) {
    setInitialized(true)
  }

  const toggle = (id: string): void => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }

  // M6 perf: virtualiser ref + state. The scroll container is
  // the `<div data-testid="epic-tree-scroll">`; the virtualizer
  // reads its scrollTop + offsetHeight to compute which rows are
  // visible. We re-measure after every expand/collapse so a row
  // whose height changed (collapsed -> expanded) doesn't leave
  // a stale gap in the scrollbar.
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const epics = tree.epics
  const expandedKey = useMemo(() => {
    // Cheap serialisation so the effect re-runs only when the
    // EXPANSION SET changes (not on every render). Keeps the
    // virtualizer measure cache hot for unchanged layouts.
    const ids = [...expanded].sort()
    return ids.join(',')
  }, [expanded])

  // ponytail: `useVirtualizer` returns a non-memoizable object
  // (it re-creates internal callbacks on every render). React
  // Compiler can't safely memoize through it, hence the
  // `incompatible-library` warning. The virtualizer is the
  // authoritative source of truth for `getVirtualItems()` /
  // scroll metrics, so we accept the warning at this single
  // call site (same pattern as IssueListView).
  // eslint-disable-next-line react-hooks/incompatible-library
  const rowVirtualizer = useVirtualizer({
    count: epics.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: index => {
      const epic = epics[index]
      if (!epic) return COLLAPSED_ROW_HEIGHT
      const children = tree.childrenByParent.get(epic.id) ?? []
      return estimateRowHeight(expanded.has(epic.id), children.length)
    },
    overscan: ROW_OVERSCAN,
  })

  useEffect(() => {
    // Re-measure after every expansion change. The virtualizer
    // recomputes total size on the next layout, which scrolls
    // the user to the right place if the previously-selected
    // row moved. Cheap (one cache invalidation); runs only when
    // the expansion set changes, not on every render.
    rowVirtualizer.measure()
  }, [expandedKey, epics, rowVirtualizer])

  if (isLoading) {
    return (
      <section
        data-testid="epic-view"
        style={containerStyle}
        aria-busy="true"
        aria-label={t('beads.views.epic.loading')}
      >
        <div data-testid="epic-loading" style={loadingRowStyle}>
          {[0, 1, 2].map(i => (
            <div key={i} style={{ ...skeletonBarStyle, width: '100%' }} />
          ))}
        </div>
      </section>
    )
  }

  if (error) {
    return (
      <section data-testid="epic-view" style={containerStyle}>
        <div data-testid="epic-error" style={errorStyle} role="alert">
          {formatError(error, t('beads.views.epic.loadFailed'))}
        </div>
      </section>
    )
  }

  if (epics.length === 0) {
    return (
      <section
        data-testid="epic-view"
        style={containerStyle}
        aria-label={t('beads.views.epic.title')}
      >
        <div
          data-testid="epic-empty"
          className="flex flex-1 items-center justify-center"
        >
          <EmptyState
            icon={Layers}
            title={t('beads.views.epic.empty.title')}
            body={t('beads.views.epic.empty.body')}
          />
        </div>
      </section>
    )
  }

  return (
    <section
      data-testid="epic-view"
      style={containerStyle}
      aria-label={t('beads.views.epic.title')}
    >
      <div
        ref={scrollRef}
        data-testid="epic-tree-scroll"
        style={{ ...listStyle, height: containerHeight }}
      >
        <ul
          data-testid="epic-tree"
          role="tree"
          aria-label={t('beads.views.epic.title')}
          style={{
            height: rowVirtualizer.getTotalSize(),
            position: 'relative',
            width: '100%',
            listStyle: 'none',
            margin: 0,
            padding: 0,
          }}
        >
          {rowVirtualizer.getVirtualItems().map(virtualItem => {
            const epic = epics[virtualItem.index]
            if (!epic) return null
            const epicChildren = tree.childrenByParent.get(epic.id) ?? []
            return (
              <EpicTreeRow
                key={epic.id}
                epic={epic}
                epicChildren={epicChildren}
                isExpanded={expanded.has(epic.id)}
                isKeyboardSelected={selectedRowId === epic.id}
                selectedRowId={selectedRowId}
                virtualIndex={virtualItem.index}
                epicIndex={virtualItem.index + 1}
                epicCount={epics.length}
                positionStyle={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${virtualItem.start}px)`,
                }}
                measureRef={(el: HTMLElement | null) => {
                  // M6 perf: register the row element with the
                  // virtualizer so it can measure the actual height
                  // after first paint. Without this the
                  // estimateSize guess is the only thing the
                  // scrollbar knows, and rows that contain many
                  // children would clip until the user toggles
                  // them. The virtualizer no-ops on `null` and
                  // deduplicates repeat refs to the same element.
                  if (el) {
                    rowVirtualizer.measureElement(el)
                  }
                }}
                onToggle={() => toggle(epic.id)}
                onOpenIssue={onOpenIssue}
              />
            )
          })}
        </ul>
      </div>
    </section>
  )
}
