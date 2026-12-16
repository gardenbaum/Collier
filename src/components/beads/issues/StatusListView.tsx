/**
 * StatusListView — shared skeleton/error/empty/rows layout for the
 * per-status issue lists (`BlockedView`, `ReadyView`).
 *
 * Why this exists
 * ---------------
 * `BlockedView` and `ReadyView` were byte-identical apart from the
 * `bd blocked` / `bd ready` IPC call, the heading copy, the empty-state
 * copy, the empty-state icon, the `errorFallback` for `formatError`,
 * and the `blocked-*` / `ready-*` testid prefix. The visual chrome
 * (container, heading, skeleton wrapper, error box, empty-state,
 * row list) was 100% identical and got flagged by `bun run jscpd`
 * as a 14L/52T import-block clone pair plus a 14L/53T useQuery clone
 * pair. The shared style constants already live in
 * `./issue-summary-styles.ts` (extracted earlier) — this component
 * hoists the JSX structure itself.
 *
 * `BlockedView` and `ReadyView` are now thin wrappers that supply
 * the per-status props and render `<StatusListView />`. The two
 * wrappers exist to (a) keep the per-status command keypath
 * (`commands.bdBlocked` vs `commands.bdReady`) discoverable from
 * grep and (b) preserve the two separate React component identities
 * that downstream code may key against.
 *
 * Rows are virtualized (Collier-Native-01, E02): only the visible
 * window plus overscan is mounted, every row carries its position
 * (`aria-posinset`/`aria-setsize`) in the whole result, the keyboard
 * cursor is scrolled into view, and when the selected issue leaves
 * the result the cursor moves to the row that took its place.
 *
 * See also
 *   - `./BlockedView` — wrapper for `commands.bdBlocked`.
 *   - `./ReadyView` — wrapper for `commands.bdReady`.
 *   - `./IssueSummaryRow` — the row markup, keyed on `testidPrefix`.
 *   - `./IssueSummarySkeleton` — the 3-row loading skeleton.
 *   - `./issue-summary-styles` — shared CSSProperties for these views.
 */
import { useEffect, useRef, type ComponentType, type SVGProps } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import { measureOr, observeRectWithFallback } from '@/lib/virtual'
import { useWorkspaceStore } from '@/store/workspace-store'
import { formatError } from '@/lib/error-format'
import { EmptyState } from '@/components/atoms'
import type { Issue } from '@/lib/bindings'
import type { Result } from '@/lib/tauri-bindings'
import { IssueSummaryRow } from './IssueSummaryRow'
import { IssueSummarySkeleton } from './IssueSummarySkeleton'
import {
  containerStyle,
  headingStyle,
  errorStyle,
} from './issue-summary-styles'

const NO_ISSUES: readonly Issue[] = []

/** Estimated row height in px before a row is measured. */
const ROW_ESTIMATE_PX = 44
const ROW_OVERSCAN = 8

/** Icon shape accepted by `lucide-react` (and any compatible set). */
type IconComponent = ComponentType<SVGProps<SVGSVGElement>>

export interface StatusListViewProps {
  /** Repository root. The view fetches `queryFn(cwd)` for this path. */
  cwd: string
  /**
   * TanStack Query key prefix. The view appends `cwd` to this prefix,
   * so callers pass the bare IPC name (`['beads', 'blocked']` or
   * `['beads', 'ready']`) and the realtime sync + invalidation hooks
   * continue to target the prefix without coupling to this component.
   */
  queryKey: readonly unknown[]
  /**
   * Async IPC fetch returning a Result-shaped promise. The view
   * throws on `result.status === 'error'` so the error surfaces
   * through TanStack Query's `error` channel.
   */
  queryFn: (cwd: string) => Promise<Result<Issue[], unknown>>
  /** Heading copy (e.g. `"Blocked"`, `"Ready"`). */
  heading: string
  /**
   * Testid prefix; the view emits
   * `${testidPrefix}-view` / `-loading` / `-error` / `-empty` / `-list` / `-row`.
   * Existing callers pass `"blocked"` or `"ready"`.
   */
  testidPrefix: string
  /** Icon for the empty-state surface (e.g. `Ban`, `Inbox`). */
  emptyIcon: IconComponent
  /** Title for the empty-state surface. */
  emptyTitle: string
  /** Body copy for the empty-state surface. */
  emptyBody: string
  /** Fallback copy passed to `formatError(error, fallback)` on the error branch. */
  errorFallback: string
}

/**
 * Skeleton → error → empty → populated list for a per-status IPC.
 * Renders the same outer `<section>` chrome as the previous inline
 * versions of `BlockedView` and `ReadyView`, with the per-status
 * variation driven by props rather than copy-paste.
 */
export function StatusListView({
  cwd,
  queryKey,
  queryFn,
  heading,
  testidPrefix,
  emptyIcon: EmptyIcon,
  emptyTitle,
  emptyBody,
  errorFallback,
}: StatusListViewProps) {
  const { data, isLoading, error } = useQuery({
    queryKey: [...queryKey, cwd],
    queryFn: async () => {
      const result = await queryFn(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  const issues = data ?? NO_ISSUES
  const count = issues.length
  // M5 keyboard navigation: the cursor highlights the active row
  // so j/k + Enter are visual as well as functional.
  const selectedRowId = useWorkspaceStore(s => s.selectedRowId)

  const scrollRef = useRef<HTMLDivElement>(null)
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_ESTIMATE_PX,
    getItemKey: index => issues[index]?.id ?? index,
    overscan: ROW_OVERSCAN,
    observeElementRect: observeRectWithFallback,
    measureElement: measureOr(() => ROW_ESTIMATE_PX),
  })
  const virtualizerRef = useRef(virtualizer)
  virtualizerRef.current = virtualizer

  // Keep the cursor visible (j/k walk the mounted rows, so the rows
  // around the cursor must stay mounted), and when the selected issue
  // drops out of the result, select the row that took its place.
  // A data refresh alone never scrolls: the reading position stays.
  const lastCursor = useRef<{ id: string; index: number } | null>(null)
  useEffect(() => {
    if (selectedRowId === null) {
      lastCursor.current = null
      return
    }
    const index = issues.findIndex(issue => issue.id === selectedRowId)
    if (index >= 0) {
      const moved = lastCursor.current?.id !== selectedRowId
      lastCursor.current = { id: selectedRowId, index }
      if (moved) virtualizerRef.current.scrollToIndex(index, { align: 'auto' })
      return
    }
    const last = lastCursor.current
    if (last?.id !== selectedRowId || isLoading || error) return
    const replacement = issues[Math.min(last.index, issues.length - 1)]
    lastCursor.current = null
    useWorkspaceStore.getState().setSelectedRowId(replacement?.id ?? null)
  }, [selectedRowId, issues, isLoading, error])

  return (
    <section
      data-testid={`${testidPrefix}-view`}
      style={{ ...containerStyle, flex: 1, minHeight: 0 }}
    >
      <h2 style={headingStyle}>
        {heading} ({count})
      </h2>

      {isLoading ? <IssueSummarySkeleton testidPrefix={testidPrefix} /> : null}

      {error ? (
        <div
          data-testid={`${testidPrefix}-error`}
          style={errorStyle}
          role="alert"
        >
          {formatError(error, errorFallback)}
        </div>
      ) : null}

      {!isLoading && !error && count === 0 ? (
        <div data-testid={`${testidPrefix}-empty`}>
          <EmptyState icon={EmptyIcon} title={emptyTitle} body={emptyBody} />
        </div>
      ) : null}

      {!isLoading && !error && count > 0 ? (
        <div
          ref={scrollRef}
          data-testid={`${testidPrefix}-scroll`}
          style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
        >
          <ul
            data-testid={`${testidPrefix}-list`}
            aria-label={heading}
            style={{
              listStyle: 'none',
              margin: 0,
              padding: 0,
              position: 'relative',
              height: virtualizer.getTotalSize(),
            }}
          >
            {virtualizer.getVirtualItems().map(item => {
              const issue = issues[item.index]
              if (issue === undefined) return null
              return (
                <IssueSummaryRow
                  key={issue.id}
                  ref={virtualizer.measureElement}
                  index={item.index}
                  setSize={count}
                  issue={issue}
                  isKeyboardSelected={issue.id === selectedRowId}
                  testidPrefix={testidPrefix}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${item.start}px)`,
                  }}
                />
              )
            })}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
