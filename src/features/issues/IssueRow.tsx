/**
 * One row of the virtualized issue list. Split out of
 * `IssueListView`; behaviour unchanged.
 */
import { useState, type CSSProperties, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { statusLabel, typeLabel } from '@/lib/issue-labels'
import type { IssueRow as IssueRowData } from '@/lib/tauri-bindings'
import { palette, space, type } from '@/lib/design-tokens'
import { TypeIcon } from './badges/TypeIcon'
import { LabelChip } from './badges/LabelChip'
import { RowDependencyBadge } from './RowDependencyBadge'
import { ScheduleBadge } from './badges/ScheduleBadge'
import {
  InlineAssigneeEdit,
  InlinePriorityEdit,
  InlineStatusEdit,
} from './InlineIssueEdit'
import type { ColumnId } from '@/lib/table-columns'
import { IssueIdText } from './IssueIdText'

export interface IssueRowProps {
  issue: IssueRowData
  onClick: () => void
  /** Bulk selection checkbox state (Collier-qht). */
  isChecked: boolean
  onToggleChecked: () => void
  /** Repository root — passed to the inline-edit selects so
   *  `bd update` resolves against the right cwd. */
  cwd: string
  /**
   * Position+size style injected by the virtualizer (absolute,
   * translateY(start), explicit height). Merged after the row's own
   * styles so the virtualizer's positioning always wins.
   */
  positionStyle: CSSProperties
  /**
   * M5 keyboard navigation: `true` when the row matches the
   * keyboard cursor in `useWorkspaceStore.selectedRowId`. The
   * cursor walks the rendered (windowed) rows in document order
   * via `j` / `k`, so only one row at a time can be the cursor
   * within a single view.
   */
  isKeyboardSelected: boolean
  /**
   * M5 a11y: zero-based index of the row in the sorted/windowed
   * array. Used to set `aria-rowindex` so screen-reader users can
   * tell where they are in the list (the +1 offset for the header
   * row is applied at the call site so this component stays
   * agnostic of the grid layout).
   */
  rowIndex: number
  /** Visible columns in display order. */
  columns: readonly ColumnId[]
  /** Grid template shared with the header row. */
  template: string
  /**
   * Work-01 E: a write to this issue is in flight (the watcher's
   * `pending` ids). The row shows a spinner and is `aria-busy` until
   * the write ends.
   */
  isPending?: boolean
}

export function IssueRow({
  issue,
  onClick,
  cwd,
  positionStyle,
  isKeyboardSelected,
  isChecked,
  onToggleChecked,
  rowIndex,
  columns,
  template,
  isPending = false,
}: IssueRowProps) {
  const { t } = useTranslation()
  const [hovered, setHovered] = useState(false)

  // ponytail: M5 a11y. The row is `role="row"` (structural, per the
  // grid pattern), not `role="button"`. Row activation (Enter / Space
  // to open the detail) lives on the row itself — it stays
  // keyboard-operable — but the row no longer advertises itself as a
  // button to assistive tech. The accessible name is composed from
  // the row's content (`aria-label`) so screen-reader users hear
  // "beads-7, Click me, status open, priority P1, type bug,
  // unassigned" instead of just "button".
  // Roving tabindex: only the cursor row is in the tab order, so
  // Tab lands once into the grid and then j/k (the M5 vim-nav hook)
  // walks within. Clicking a cell's inline-edit still works because
  // the inline-edit `<select>` is its own tab stop and stops
  // propagation (see `hostGuardProps` in InlineIssueEdit.tsx).
  const rowLabelValues = {
    id: issue.id,
    title: issue.title,
    status: statusLabel(t, issue.status),
    priority: issue.priority,
    type: typeLabel(t, issue.issue_type),
    assignee: issue.assignee,
  }
  const baseLabel =
    issue.assignee != null
      ? t('beads.issueList.rowLabel', rowLabelValues)
      : t('beads.issueList.rowLabelUnassigned', rowLabelValues)
  const rowLabel = isPending
    ? `${baseLabel} ${t('beads.issueList.rowSaving')}`
    : baseLabel

  return (
    <div
      role="row"
      aria-rowindex={rowIndex + 2}
      aria-selected={isKeyboardSelected}
      aria-label={rowLabel}
      aria-busy={isPending || undefined}
      id={`${issue.id}-row`}
      tabIndex={isKeyboardSelected ? 0 : -1}
      onClick={onClick}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick()
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      data-testid="issue-row"
      data-index={rowIndex}
      data-kbd-nav="row"
      data-row-id={issue.id}
      data-issue-id={issue.id}
      data-issue-status={issue.status}
      data-issue-priority={issue.priority}
      data-issue-type={issue.issue_type}
      data-issue-assignee={issue.assignee ?? ''}
      data-row-selected={isKeyboardSelected ? 'true' : 'false'}
      data-pending={isPending ? 'true' : undefined}
      style={{
        ...rowStyle,
        gridTemplateColumns: template,
        ...(hovered ? rowHoverStyle : null),
        ...(isKeyboardSelected ? rowSelectedStyle : null),
        ...positionStyle,
      }}
    >
      {columns.map((column, index) => (
        <Cell
          key={column}
          column={column}
          colIndex={index + 1}
          issue={issue}
          cwd={cwd}
          isChecked={isChecked}
          onToggleChecked={onToggleChecked}
          pending={isPending && index === 0}
        />
      ))}
    </div>
  )
}

interface CellProps {
  column: ColumnId
  colIndex: number
  issue: IssueRowData
  cwd: string
  isChecked: boolean
  onToggleChecked: () => void
  /** Show the in-flight marker in this (the first visible) cell. */
  pending: boolean
}

function Cell({
  column,
  colIndex,
  issue,
  cwd,
  isChecked,
  onToggleChecked,
  pending,
}: CellProps) {
  return (
    <CellBody
      column={column}
      colIndex={colIndex}
      issue={issue}
      cwd={cwd}
      isChecked={isChecked}
      onToggleChecked={onToggleChecked}
      marker={pending ? <PendingMarker /> : null}
    />
  )
}

/** Spinner for a row whose write is in flight (Work-01 E). */
function PendingMarker() {
  return (
    <Loader2
      data-testid="issue-row-pending"
      aria-hidden="true"
      size={11}
      // The virtualizer positions the row absolutely, so the marker
      // sits in the row's left padding and moves no cell content.
      className="pointer-events-none absolute top-1/2 left-px -mt-[5.5px] animate-spin text-[color:var(--muted-foreground)]"
    />
  )
}

function CellBody({
  column,
  colIndex,
  issue,
  cwd,
  isChecked,
  onToggleChecked,
  marker,
}: Omit<CellProps, 'pending'> & { marker: ReactNode }) {
  const { t, i18n } = useTranslation()
  const common = {
    role: 'gridcell',
    'aria-colindex': colIndex,
    'data-column': column,
  } as const
  switch (column) {
    case 'id':
      return (
        <div {...common} style={idCellStyle}>
          {marker}
          <input
            type="checkbox"
            data-testid="issue-row-check"
            checked={isChecked}
            onChange={onToggleChecked}
            onClick={e => e.stopPropagation()}
            onKeyDown={e => e.stopPropagation()}
            aria-label={t('beads.bulk.selectIssue', { id: issue.id })}
            style={checkboxStyle}
          />
          <IssueIdText id={issue.id} />
        </div>
      )
    case 'title':
      return (
        // `@container`: in a narrow title cell (detail pane open) the
        // labels hide and the dependency badge shows numbers only, so
        // the title keeps the room (Tailwind container queries).
        <div {...common} style={titleCellStyle} className="@container">
          {marker}
          <span style={titleTextStyle}>{issue.title}</span>
          {issue.labels.length > 0 ? (
            <span style={labelsStyle} className="@max-[22rem]:hidden!">
              {issue.labels.map(l => (
                <LabelChip key={l.name} label={l.name} />
              ))}
            </span>
          ) : null}
          {issue.dependency_count > 0 || issue.dependent_count > 0 ? (
            <span style={depBadgeSlotStyle}>
              <RowDependencyBadge
                cwd={cwd}
                issueId={issue.id}
                blockedBy={issue.dependency_count}
                blocks={issue.dependent_count}
              />
            </span>
          ) : null}
          <ScheduleBadge issue={issue} />
        </div>
      )
    case 'status':
      return (
        <div {...common} style={badgeCellStyle}>
          {marker}
          <InlineStatusEdit
            cwd={cwd}
            issue={issue}
            swallowHostEvents
            withLabel
          />
        </div>
      )
    case 'priority':
      return (
        <div {...common} style={badgeCellStyle}>
          {marker}
          <InlinePriorityEdit cwd={cwd} issue={issue} swallowHostEvents />
        </div>
      )
    case 'type':
      return (
        <div {...common} style={badgeCellStyle}>
          {marker}
          <TypeIcon type={issue.issue_type} withLabel />
        </div>
      )
    case 'assignee':
      return (
        <div {...common} style={assigneeCellStyle}>
          {marker}
          <InlineAssigneeEdit cwd={cwd} issue={issue} swallowHostEvents />
        </div>
      )
    case 'parent':
      return (
        <div {...common} style={{ ...assigneeCellStyle, ...monoStyle }}>
          {marker}
          {issue.parent ?? ''}
        </div>
      )
    case 'updated':
      return (
        <div {...common} style={assigneeCellStyle}>
          {marker}
          {formatDate(issue.updated_at ?? issue.created_at, i18n.language)}
        </div>
      )
  }
}

function formatDate(stamp: string, language: string): string {
  const at = new Date(stamp)
  return Number.isNaN(at.getTime()) ? '' : at.toLocaleDateString(language)
}

const monoStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, monospace',
}

const rowStyle: CSSProperties = {
  display: 'grid',
  alignItems: 'center',
  paddingInline: space[3],
  backgroundColor: 'transparent',
  cursor: 'pointer',
}

const rowHoverStyle: CSSProperties = {
  backgroundColor: palette.accentSubtle,
}

// ponytail: the keyboard cursor's visual is a thin inset ring on the
// left edge plus a subtle background. Avoids fighting the brand
// blue (reserved for destructive + P0 per AC-14) by using the same
// neutral mono palette the rest of the row uses.
const rowSelectedStyle: CSSProperties = {
  backgroundColor: palette.accentMuted,
  boxShadow: `inset 2px 0 0 0 ${palette.accent}`,
}

// ponytail: each cell uses the grid's column alignment but constrains
// its inner content so longer values (titles, ids) clip or ellipsize
// instead of pushing the grid out of shape. Title is the only
// `minmax(0, 1fr)` column so it can absorb any extra horizontal
// space.
const idCellStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  fontFamily: 'ui-monospace, SFMono-Regular, monospace',
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  paddingInline: space[2],
  minWidth: 0,
}

const checkboxStyle: CSSProperties = {
  margin: 0,
  flexShrink: 0,
  cursor: 'pointer',
}

const titleCellStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  paddingInline: space[2],
  minWidth: 0,
  // Labels + dependency badge must never paint into the status
  // column; clip whatever does not fit inside the title track.
  overflow: 'hidden',
}

const titleTextStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  // Content-sized basis. When the track is tight the labels give way
  // first, then title and dependency badge shrink together; the title
  // never drops below a few characters + ellipsis.
  flex: '1 1 auto',
  minInlineSize: '6ch',
}

// Labels clip (never wrap) and shrink well before the title and the
// dependency badge (high flex-shrink).
const labelsStyle: CSSProperties = {
  display: 'flex',
  flexShrink: 100,
  gap: space[1],
  minWidth: 0,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
}

// The dependency badge keeps its width; the title (min 6ch) and the
// labels shrink first. Only when even that does not fit does the title
// cell's overflow clip the badge.
const depBadgeSlotStyle: CSSProperties = {
  display: 'flex',
  flexShrink: 0,
}

const badgeCellStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  paddingInline: space[2],
  minWidth: 0,
  overflow: 'hidden',
  // The status and type names sit at the size of the assignee column.
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
}

const assigneeCellStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  paddingInline: space[2],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}
