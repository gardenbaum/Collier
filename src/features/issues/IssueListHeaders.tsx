/**
 * Column header row of the issue list, with the sortable header
 * cells. Split out of `IssueListView` (Collier wave «Ein Datenbestand,
 * ein Blick», package 1); behaviour unchanged.
 */
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { palette, radius, space, type } from '@/lib/design-tokens'
import type { SortDirection, SortKey, SortState } from '@/lib/issue-sort'
import {
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
  type ColumnId,
} from '@/lib/table-columns'
import { HEADER_HEIGHT } from './issue-list-layout'

interface ColumnHeadersProps {
  sort: SortState | null
  onSortClick: (key: SortKey) => void
  /** Visible columns in display order. */
  columns: readonly ColumnId[]
  /** Grid template shared with the rows. */
  template: string
  /** Current width of a column in px (for the resize handles). */
  widthOf: (id: ColumnId) => number
  onResize: (id: ColumnId, px: number) => void
}

/** Columns that sort, mapped to their sort key. */
const SORT_KEYS: Partial<Record<ColumnId, SortKey>> = {
  id: 'id',
  status: 'status',
  priority: 'priority',
  type: 'type',
  assignee: 'assignee',
}

/**
 * Column header row, in the configured column order (Collier wave
 * «Mensch und Agenten im Blick», package 4). Id, status, priority,
 * type and assignee sort; title, parent and last change do not.
 * Every column but the title has a resize handle on its right edge
 * (drag, or focus it and use ←/→).
 *
 * The header row uses the same CSS-grid template as the body rows so
 * columns line up by construction. Each sortable header is a real
 * `<button>` for keyboard activation (Enter/Space), with
 * `aria-sort` reflecting the current sort state for screen readers.
 */
export function ColumnHeaders({
  sort,
  onSortClick,
  columns,
  template,
  widthOf,
  onResize,
}: ColumnHeadersProps) {
  const { t } = useTranslation()
  const cellBase: CSSProperties = {
    fontFamily: type.fontFamily.sans,
    fontSize: type.fontSize.xs,
    color: palette.textMuted,
    fontWeight: type.fontWeight.medium,
    textTransform: 'uppercase',
    letterSpacing: type.letterSpacing.wide,
    paddingInline: space[2],
    display: 'flex',
    alignItems: 'center',
    height: '100%',
    minWidth: 0,
    overflow: 'hidden',
    position: 'relative',
  }

  return (
    <div
      role="rowgroup"
      data-testid="issue-list-headers-group"
      aria-label={t('beads.issueList.columnHeaders')}
    >
      <div
        data-testid="issue-list-headers"
        role="row"
        style={{ ...headerRowStyle, gridTemplateColumns: template }}
      >
        {columns.map(id => {
          const label = t(`beads.issueList.columns.${id}`)
          const sortKey = SORT_KEYS[id]
          const handle =
            id === 'title' ? null : (
              <ResizeHandle
                id={id}
                label={label}
                width={widthOf(id)}
                onResize={onResize}
              />
            )
          if (sortKey !== undefined) {
            return (
              <SortableHeader
                key={id}
                label={label}
                sortKey={sortKey}
                sort={sort}
                onClick={onSortClick}
                style={cellBase}
                align="left"
              >
                {handle}
              </SortableHeader>
            )
          }
          return (
            <div
              key={id}
              role="columnheader"
              aria-sort="none"
              data-testid={`column-header-${id}`}
              style={{ ...cellBase, cursor: 'default' }}
            >
              <span style={headerLabelStyle}>{label}</span>
              {handle}
            </div>
          )
        })}
      </div>
    </div>
  )
}

interface ResizeHandleProps {
  id: ColumnId
  label: string
  width: number
  onResize: (id: ColumnId, px: number) => void
}

/** Step of one arrow key press on a resize handle, in px. */
const RESIZE_STEP = 10

/**
 * Drag handle on a header's right edge. Pointer drags follow the
 * mouse; ←/→ resize in 10 px steps. Widths are clamped by the store.
 */
function ResizeHandle({ id, label, width, onResize }: ResizeHandleProps) {
  const { t } = useTranslation()
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startWidth = width
    const onMove = (move: PointerEvent) =>
      onResize(id, startWidth + move.clientX - startX)
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }
  // A focusable separator is a splitter widget in ARIA (arrow keys resize),
  // which the rule's role data does not know.
  return (
    // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('beads.table.resize', { column: label })}
      aria-valuenow={width}
      aria-valuemin={MIN_COLUMN_WIDTH}
      aria-valuemax={MAX_COLUMN_WIDTH}
      // eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex
      tabIndex={0}
      data-testid={`column-resize-${id}`}
      onPointerDown={onPointerDown}
      onClick={event => event.stopPropagation()}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        onResize(
          id,
          width + (event.key === 'ArrowLeft' ? -RESIZE_STEP : RESIZE_STEP)
        )
      }}
      style={resizeHandleStyle}
    />
  )
}

interface SortableHeaderProps {
  label: string
  sortKey: SortKey
  sort: SortState | null
  onClick: (key: SortKey) => void
  style: CSSProperties
  align: 'left' | 'right'
  /** Extra content after the button (the resize handle). */
  children?: ReactNode
}

/**
 * Single sortable header cell. Renders a real `<button>` for keyboard
 * activation, with the current sort state encoded as `aria-sort` and
 * a small arrow icon next to the label. Inactive headers show a
 * neutral up/down indicator so the column advertises its sortability
 * without visual noise.
 *
 * Exported for unit testing — the `align="right"` branch is reserved
 * for future right-aligned columns (no production caller uses it
 * today; see IssueListView.test.tsx for the direct test).
 */
export function SortableHeader({
  label,
  sortKey,
  sort,
  onClick,
  style,
  align,
  children,
}: SortableHeaderProps) {
  const isActive = sort?.key === sortKey
  const direction: SortDirection | null = isActive ? sort.direction : null
  const ariaSort: 'ascending' | 'descending' | 'none' = direction
    ? direction === 'asc'
      ? 'ascending'
      : 'descending'
    : 'none'

  const Icon =
    direction === 'asc'
      ? ArrowUp
      : direction === 'desc'
        ? ArrowDown
        : ArrowUpDown

  return (
    <div
      role="columnheader"
      data-testid={`sort-header-${sortKey}-column`}
      aria-sort={ariaSort}
      style={{
        ...style,
        justifyContent: align === 'right' ? 'flex-end' : 'flex-start',
      }}
    >
      <button
        type="button"
        data-testid={`sort-header-${sortKey}`}
        data-sort-key={sortKey}
        data-sort-direction={direction ?? 'none'}
        onClick={() => onClick(sortKey)}
        style={headerButtonStyle}
      >
        <span style={headerLabelStyle}>{label}</span>
        <Icon
          size={11}
          aria-hidden="true"
          style={{
            flexShrink: 0,
            color: isActive ? palette.textPrimary : palette.textMuted,
          }}
        />
      </button>
      {children}
    </div>
  )
}

// ponytail: the header row is a separate flex child, NOT a sticky
// overlay over the scroll container. The body uses a translateY-
// positioned absolute child for virtualization, and a sticky
// inside-the-scroll-container header would fight react-virtual's
// measurement. Putting the header above the scroll container (a
// sibling, not a child) keeps both simple — the cost is that the
// header scrolls out of view with the body, which matches every
// other data-table convention the user has ever seen.
const headerRowStyle: CSSProperties = {
  display: 'grid',
  height: HEADER_HEIGHT,
  borderTop: `1px solid ${palette.border}`,
  borderBottom: `1px solid ${palette.border}`,
  backgroundColor: palette.surface,
  borderRadius: radius.sm,
}

const resizeHandleStyle: CSSProperties = {
  position: 'absolute',
  top: 0,
  right: 0,
  width: 6,
  height: '100%',
  cursor: 'col-resize',
  touchAction: 'none',
}

const headerButtonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[1],
  background: 'transparent',
  border: 0,
  padding: 0,
  margin: 0,
  font: 'inherit',
  color: 'inherit',
  textTransform: 'inherit',
  letterSpacing: 'inherit',
  cursor: 'pointer',
  minWidth: 0,
  maxWidth: '100%',
}

const headerLabelStyle: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}
