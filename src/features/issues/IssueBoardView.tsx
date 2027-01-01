/**
 * IssueBoardView — the filtered issues as a board: one column per
 * status (the workspace's catalog, custom statuses included),
 * optionally split into lanes by assignee or parent (Collier wave
 * «Mensch und Agenten im Blick», package 1).
 *
 * Dragging a card to another column, or Alt+←/→ on a focused card,
 * sets its status through the same optimistic update as the inline
 * status cell (per-issue rollback on failure). The sidebar filters
 * apply as in the list (`useFilteredIssues`).
 *
 * Every column is virtualized (Collier-Native-01, E01): all cards stay
 * reachable by scrolling, only the visible ones are mounted, and a
 * card moved by keyboard is scrolled into view before it gets focus.
 */
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { measureOr, observeRectWithFallback } from '@/lib/virtual'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { UpdateInput } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import {
  buildBoard,
  neighbourStatus,
  type BoardColumn,
  type BoardGroup,
  type BoardLane,
} from '@/lib/board'
import { formatBdError } from '@/lib/error-format'
import { statusLabel } from '@/lib/issue-labels'
import { cn } from '@/lib/utils'
import { useFilteredIssues } from '@/hooks/useFilteredIssues'
import { GateQueryNotice } from './GateQueryNotice'
import { useIssueFieldUpdate } from '@/hooks/useIssueFieldUpdate'
import { useStatusCatalog } from '@/hooks/useStatusCatalog'
import { useIssueLayoutStore } from '@/store/issue-layout-store'
import { useInactiveHalf } from '@/lib/split-half'
import { PriorityDot } from './badges/PriorityDot'
import { StatusPill } from './badges/StatusPill'
import { TypeIcon } from './badges/TypeIcon'
import { ScheduleBadge } from './badges/ScheduleBadge'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'

/** Estimated card height in px before a card is measured. */
const CARD_ESTIMATE_PX = 76
/** Gap between cards in px (matches the former `gap-1`). */
const CARD_GAP_PX = 4
/** A column scrolls once its cards are taller than this. */
export const COLUMN_VIEWPORT_PX = 640
/** Smallest column body: an empty column stays a usable drop zone. */
const COLUMN_MIN_PX = 160
const CARD_OVERSCAN = 6
/** Lane header plus column header, in px. */
const LANE_CHROME_PX = 56
function columnBodyPx(count: number): number {
  const natural = count * (CARD_ESTIMATE_PX + CARD_GAP_PX)
  return Math.max(COLUMN_MIN_PX, Math.min(natural, COLUMN_VIEWPORT_PX))
}

function laneEstimate(lane: BoardLane | undefined, group: BoardGroup): number {
  const tallest = Math.max(
    0,
    ...(lane?.columns ?? []).map(c => c.issues.length)
  )
  return (group === 'none' ? 32 : LANE_CHROME_PX) + columnBodyPx(tallest)
}

const DRAG_TYPE = 'application/x-collier-issue'

interface StatusMove {
  id: string
  status: string
}

export interface IssueBoardViewProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

export function IssueBoardView({ cwd, onOpenIssue }: IssueBoardViewProps) {
  const { t } = useTranslation()
  const { query, gates, issues } = useFilteredIssues(cwd)
  const { statusNames } = useStatusCatalog(cwd)
  const liveGroup = useIssueLayoutStore(s => s.boardGroup)
  const group = useInactiveHalf()?.boardGroup ?? liveGroup
  const lanes = buildBoard(issues, statusNames, group)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  // A card moved with Alt+←/→ re-mounts in its new column (or back in
  // the old one after a rollback); the column holding it scrolls it
  // into view and gives it the keyboard focus.
  const focusAfterMove = useRef<StatusMove | null>(null)

  // Lanes (assignee/parent groups) are virtualized too: a workspace
  // with hundreds of assignees or parents mounts only the visible ones.
  const lanesRef = useRef<HTMLDivElement>(null)
  // eslint-disable-next-line react-hooks/incompatible-library
  const laneVirtualizer = useVirtualizer({
    count: lanes.length,
    getScrollElement: () => lanesRef.current,
    estimateSize: index => laneEstimate(lanes[index], group),
    getItemKey: index => lanes[index]?.key ?? index,
    overscan: 2,
    observeElementRect: observeRectWithFallback,
    measureElement: measureOr(index => laneEstimate(lanes[index], group)),
  })

  const move = useIssueFieldUpdate<StatusMove>({
    cwd,
    issueId: value => value.id,
    buildInput: (value): UpdateInput => ({ status: value.status }),
    applyToRow: (row, value) => ({ ...row, status: value.status }),
    applyToIssue: (issue, value) => ({ ...issue, status: value.status }),
    errorLogMessage: 'board status move failed',
    errorFallback: t('beads.common.updateFailed'),
  })

  const moveTo = (issue: IssueRow, status: string, keepFocus = false) => {
    if (issue.status === status) return
    if (keepFocus) focusAfterMove.current = { id: issue.id, status }
    move.mutate(
      { id: issue.id, status },
      {
        onError: () => {
          if (keepFocus) {
            focusAfterMove.current = { id: issue.id, status: issue.status }
          }
        },
        onSuccess: () =>
          toast.success(
            t('beads.inlineEdit.statusChanged', {
              id: issue.id,
              status: statusLabel(t, status),
            })
          ),
      }
    )
  }

  const byId = new Map(issues.map(issue => [issue.id, issue]))
  const onDrop = (event: DragEvent, status: string) => {
    event.preventDefault()
    setDropTarget(null)
    const issue = byId.get(event.dataTransfer.getData(DRAG_TYPE))
    if (issue) moveTo(issue, status)
  }

  return (
    <section
      data-testid="issue-board-view"
      aria-label={t('beads.board.label')}
      className="flex min-h-0 flex-1 flex-col gap-3 p-3"
    >
      <div className="flex items-center gap-2 text-xs">
        <label htmlFor="board-group">{t('beads.board.groupBy')}</label>
        <select
          id="board-group"
          data-testid="board-group"
          value={group}
          onChange={e =>
            useIssueLayoutStore
              .getState()
              .setBoardGroup(e.target.value as BoardGroup)
          }
          className="rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-1 py-0.5"
        >
          <option value="none">{t('beads.board.group.none')}</option>
          <option value="assignee">{t('beads.board.group.assignee')}</option>
          <option value="parent">{t('beads.board.group.parent')}</option>
        </select>
        <span className="text-[color:var(--muted-foreground)]">
          {t('beads.board.hint')}
        </span>
      </div>

      <GateQueryNotice gates={gates} />
      {query.isError ? (
        <ErrorNotice
          data-testid="board-error"
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        >
          {t('beads.issueList.loadFailed', {
            error: formatBdError(query.error),
          })}
        </ErrorNotice>
      ) : null}

      <div
        ref={lanesRef}
        data-testid="board-lanes-scroll"
        className="min-h-0 flex-1 overflow-auto"
      >
        <div
          className="relative min-w-max"
          style={{ height: `${laneVirtualizer.getTotalSize()}px` }}
        >
          {laneVirtualizer.getVirtualItems().map(item => {
            const lane = lanes[item.index]
            if (lane === undefined) return null
            return (
              <div
                key={lane.key}
                ref={laneVirtualizer.measureElement}
                data-index={item.index}
                data-testid="board-lane"
                data-lane={lane.key}
                className="absolute top-0 left-0 flex flex-col gap-1 pb-3"
                style={{ transform: `translateY(${item.start}px)` }}
              >
                {group !== 'none' ? (
                  <h3 className="text-xs font-semibold">
                    {lane.key === ''
                      ? t(`beads.board.lane.none.${group}`)
                      : lane.key}{' '}
                    <span className="font-normal text-[color:var(--muted-foreground)]">
                      {lane.count}
                    </span>
                  </h3>
                ) : null}
                <div className="flex gap-2">
                  {lane.columns.map(column => {
                    const targetKey = `${lane.key}\u0000${column.status}`
                    return (
                      <Column
                        key={column.status}
                        column={column}
                        focusRequest={() => focusAfterMove.current}
                        onFocused={() => {
                          focusAfterMove.current = null
                        }}
                        dropping={dropTarget === targetKey}
                        onDragOver={event => {
                          if (!event.dataTransfer.types.includes(DRAG_TYPE))
                            return
                          event.preventDefault()
                          setDropTarget(targetKey)
                        }}
                        onDragLeave={() => setDropTarget(null)}
                        onDrop={event => onDrop(event, column.status)}
                        onOpenIssue={onOpenIssue}
                        onStep={(issue, step) => {
                          const next = neighbourStatus(
                            lane.columns,
                            issue.status,
                            step
                          )
                          if (next !== null) moveTo(issue, next, true)
                        }}
                      />
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </section>
  )
}

interface ColumnProps {
  column: BoardColumn
  /** The pending keyboard move whose card wants the focus. */
  focusRequest: () => StatusMove | null
  onFocused: () => void
  dropping: boolean
  onDragOver: (event: DragEvent) => void
  onDragLeave: () => void
  onDrop: (event: DragEvent) => void
  onOpenIssue: (id: string) => void
  onStep: (issue: IssueRow, step: -1 | 1) => void
}

function Column({
  column,
  focusRequest,
  onFocused,
  dropping,
  onDragOver,
  onDragLeave,
  onDrop,
  onOpenIssue,
  onStep,
}: ColumnProps) {
  const { t } = useTranslation()
  const scrollRef = useRef<HTMLDivElement>(null)
  const issues = column.issues
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: issues.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CARD_ESTIMATE_PX,
    getItemKey: index => issues[index]?.id ?? index,
    gap: CARD_GAP_PX,
    overscan: CARD_OVERSCAN,
    // Unmeasurable cards (no layout, e.g. hidden) keep the estimate
    // instead of collapsing to 0 and mounting the whole column.
    measureElement: measureOr(() => CARD_ESTIMATE_PX),
  })
  const virtualizerRef = useRef(virtualizer)
  virtualizerRef.current = virtualizer

  // Keyboard move: once the moved card sits in this column, scroll
  // it into view and focus it (the scroll re-renders, this runs again).
  useEffect(() => {
    const pending = focusRequest()
    if (pending?.status !== column.status) return
    const index = issues.findIndex(issue => issue.id === pending.id)
    if (index < 0) return
    const card = scrollRef.current?.querySelector<HTMLElement>(
      `[data-testid="board-card-${CSS.escape(pending.id)}"]`
    )
    if (card) {
      card.focus()
      onFocused()
    } else {
      virtualizerRef.current.scrollToIndex(index, { align: 'auto' })
    }
  })

  const totalSize = virtualizer.getTotalSize()
  return (
    <div
      data-testid={`board-column-${column.status}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        'flex w-60 shrink-0 flex-col gap-1 rounded-[var(--radius)] border border-[color:var(--border)] p-1.5',
        dropping && 'border-[color:var(--accent)] bg-[color:var(--accent)]/10'
      )}
    >
      <div className="flex items-center gap-1.5 px-1 text-xs font-medium">
        <StatusPill status={column.status} />
        <span>{statusLabel(t, column.status)}</span>
        <span className="ml-auto tabular-nums text-[color:var(--muted-foreground)]">
          {issues.length}
        </span>
      </div>
      <div
        ref={scrollRef}
        data-testid={`board-column-scroll-${column.status}`}
        className="overflow-y-auto"
        style={{
          height: `${Math.max(COLUMN_MIN_PX, Math.min(totalSize, COLUMN_VIEWPORT_PX))}px`,
        }}
      >
        <ul
          role="list"
          className="relative w-full"
          style={{ height: `${totalSize}px` }}
        >
          {virtualizer.getVirtualItems().map(item => {
            const issue = issues[item.index]
            if (issue === undefined) return null
            return (
              <li
                key={issue.id}
                ref={virtualizer.measureElement}
                data-index={item.index}
                aria-posinset={item.index + 1}
                aria-setsize={issues.length}
                className="absolute top-0 left-0 w-full"
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <Card issue={issue} onOpenIssue={onOpenIssue} onStep={onStep} />
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

interface CardProps {
  issue: IssueRow
  onOpenIssue: (id: string) => void
  onStep: (issue: IssueRow, step: -1 | 1) => void
}

function Card({ issue, onOpenIssue, onStep }: CardProps) {
  const { t } = useTranslation()
  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.altKey) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      onStep(issue, event.key === 'ArrowLeft' ? -1 : 1)
    }
  }
  return (
    // aria-description (ARIA 1.3) is read by WebKit and Chromium; the
    // rule's ARIA data predates it.
    // eslint-disable-next-line jsx-a11y-x/role-supports-aria-props
    <button
      type="button"
      draggable
      data-testid={`board-card-${issue.id}`}
      // Cmd/Ctrl+click and a middle click open a tab (Tempo-01 7a).
      data-issue-id={issue.id}
      // Alt+←/→ move the card; the history leaves them alone.
      data-owns-alt-arrows=""
      aria-description={t('beads.board.cardHint')}
      onDragStart={event => {
        event.dataTransfer.setData(DRAG_TYPE, issue.id)
        event.dataTransfer.effectAllowed = 'move'
      }}
      onClick={() => onOpenIssue(issue.id)}
      onKeyDown={onKeyDown}
      className="flex w-full flex-col gap-1 rounded-[var(--radius)] border border-[color:var(--border)] bg-[color:var(--background)] px-2 py-1.5 text-left hover:bg-[color:var(--sidebar-accent)]"
    >
      <span className="flex items-center gap-1.5 text-2xs text-[color:var(--muted-foreground)]">
        <TypeIcon type={issue.issue_type} />
        <span className="font-mono">{issue.id}</span>
        <span className="ml-auto">
          <PriorityDot priority={issue.priority} />
        </span>
      </span>
      <span className="line-clamp-2 text-ui">{issue.title}</span>
      <ScheduleBadge issue={issue} />
      {issue.assignee ? (
        <span className="truncate text-2xs text-[color:var(--muted-foreground)]">
          {issue.assignee}
        </span>
      ) : null}
    </button>
  )
}
