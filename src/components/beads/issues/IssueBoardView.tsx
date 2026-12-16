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
 */
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { Issue, UpdateInput } from '@/lib/bindings'
import {
  buildBoard,
  neighbourStatus,
  type BoardColumn,
  type BoardGroup,
} from '@/lib/board'
import { formatBdError } from '@/lib/error-format'
import { statusLabel } from '@/lib/issue-labels'
import { cn } from '@/lib/utils'
import { useFilteredIssues } from '@/hooks/useFilteredIssues'
import { GateQueryNotice } from './GateQueryNotice'
import { useIssueFieldUpdate } from '@/hooks/useIssueFieldUpdate'
import { useStatusCatalog } from '@/hooks/useStatusCatalog'
import { useIssueLayoutStore } from '@/store/issue-layout-store'
import { PriorityDot } from './badges/PriorityDot'
import { StatusPill } from './badges/StatusPill'
import { TypeIcon } from './badges/TypeIcon'

/** Cards rendered per column; the rest are counted. */
export const BOARD_COLUMN_LIMIT = 100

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
  const group = useIssueLayoutStore(s => s.boardGroup)
  const lanes = buildBoard(issues, statusNames, group)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const sectionRef = useRef<HTMLElement>(null)
  // A card moved with Alt+←/→ re-mounts in its new column (or back in
  // the old one after a rollback); keep the keyboard focus on it.
  const focusAfterMove = useRef<StatusMove | null>(null)
  useEffect(() => {
    const pending = focusAfterMove.current
    if (pending === null) return
    const current = issues.find(issue => issue.id === pending.id)
    if (current?.status !== pending.status) return
    const card = sectionRef.current?.querySelector<HTMLElement>(
      `[data-testid="board-card-${CSS.escape(pending.id)}"]`
    )
    card?.focus()
    focusAfterMove.current = null
  })

  const move = useIssueFieldUpdate<StatusMove>({
    cwd,
    issueId: value => value.id,
    buildInput: (value): UpdateInput => ({ status: value.status }),
    applyToIssue: (issue, value) => ({ ...issue, status: value.status }),
    errorLogMessage: 'board status move failed',
    errorFallback: t('beads.common.updateFailed'),
  })

  const moveTo = (issue: Issue, status: string, keepFocus = false) => {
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
      ref={sectionRef}
      data-testid="issue-board-view"
      aria-label={t('beads.board.label')}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3"
    >
      <div className="flex items-center gap-2 text-[12px]">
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
        <p role="alert" data-testid="board-error" className="text-[12px]">
          {t('beads.issueList.loadFailed', {
            error: formatBdError(query.error),
          })}
        </p>
      ) : null}

      {lanes.map(lane => (
        <div
          key={lane.key}
          data-testid="board-lane"
          data-lane={lane.key}
          className="flex flex-col gap-1"
        >
          {group !== 'none' ? (
            <h3 className="text-[12px] font-semibold">
              {lane.key === '' ? t(`beads.board.lane.none.${group}`) : lane.key}{' '}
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
                  dropping={dropTarget === targetKey}
                  onDragOver={event => {
                    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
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
      ))}
    </section>
  )
}

interface ColumnProps {
  column: BoardColumn
  dropping: boolean
  onDragOver: (event: DragEvent) => void
  onDragLeave: () => void
  onDrop: (event: DragEvent) => void
  onOpenIssue: (id: string) => void
  onStep: (issue: Issue, step: -1 | 1) => void
}

function Column({
  column,
  dropping,
  onDragOver,
  onDragLeave,
  onDrop,
  onOpenIssue,
  onStep,
}: ColumnProps) {
  const { t } = useTranslation()
  const shown = column.issues.slice(0, BOARD_COLUMN_LIMIT)
  const hidden = column.issues.length - shown.length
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
      <div className="flex items-center gap-1.5 px-1 text-[12px] font-medium">
        <StatusPill status={column.status} />
        <span>{statusLabel(t, column.status)}</span>
        <span className="ml-auto tabular-nums text-[color:var(--muted-foreground)]">
          {column.issues.length}
        </span>
      </div>
      <ul role="list" className="flex flex-col gap-1">
        {shown.map(issue => (
          <li key={issue.id}>
            <Card issue={issue} onOpenIssue={onOpenIssue} onStep={onStep} />
          </li>
        ))}
      </ul>
      {hidden > 0 ? (
        <p className="px-1 text-[11px] text-[color:var(--muted-foreground)]">
          {t('beads.board.more', { count: hidden })}
        </p>
      ) : null}
    </div>
  )
}

interface CardProps {
  issue: Issue
  onOpenIssue: (id: string) => void
  onStep: (issue: Issue, step: -1 | 1) => void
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
    <button
      type="button"
      draggable
      data-testid={`board-card-${issue.id}`}
      aria-description={t('beads.board.cardHint')}
      onDragStart={event => {
        event.dataTransfer.setData(DRAG_TYPE, issue.id)
        event.dataTransfer.effectAllowed = 'move'
      }}
      onClick={() => onOpenIssue(issue.id)}
      onKeyDown={onKeyDown}
      className="flex w-full flex-col gap-1 rounded-[var(--radius)] border border-[color:var(--border)] bg-[color:var(--background)] px-2 py-1.5 text-left hover:bg-[color:var(--sidebar-accent)]"
    >
      <span className="flex items-center gap-1.5 text-[11px] text-[color:var(--muted-foreground)]">
        <TypeIcon type={issue.issue_type} />
        <span className="font-mono">{issue.id}</span>
        <span className="ml-auto">
          <PriorityDot priority={issue.priority} />
        </span>
      </span>
      <span className="line-clamp-2 text-[13px]">{issue.title}</span>
      {issue.assignee ? (
        <span className="truncate text-[11px] text-[color:var(--muted-foreground)]">
          {issue.assignee}
        </span>
      ) : null}
    </button>
  )
}
