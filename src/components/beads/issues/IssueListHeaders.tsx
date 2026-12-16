/**
 * Column header row of the issue list, with the sortable header
 * cells. Split out of `IssueListView` (Collier wave «Ein Datenbestand,
 * ein Blick», package 1); behaviour unchanged.
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { palette, radius, space, type } from '@/lib/design-tokens'
import type { SortDirection, SortKey, SortState } from '@/lib/issue-sort'
import { GRID_TEMPLATE, HEADER_HEIGHT } from './issue-list-layout'

interface ColumnHeadersProps {
  sort: SortState | null
  onSortClick: (key: SortKey) => void
}

/**
 * Column header row. Six columns in spec R1 order: id, title, status,
 * priority, type, assignee. Five are sortable (id, status, priority,
 * type, assignee); the title column has no header affordance because
 * it's intentionally not sortable.
 *
 * The header row uses the same CSS-grid template as the body rows so
 * columns line up by construction. Each sortable header is a real
 * `<button>` for keyboard activation (Enter/Space), with
 * `aria-sort` reflecting the current sort state for screen readers.
 */
export function ColumnHeaders({ sort, onSortClick }: ColumnHeadersProps) {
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
  }

  return (
    <div
      role="rowgroup"
      data-testid="issue-list-headers-group"
      aria-label={t('beads.issueList.columnHeaders')}
    >
      <div data-testid="issue-list-headers" role="row" style={headerRowStyle}>
        <SortableHeader
          label={t('beads.issueList.columns.id')}
          sortKey="id"
          sort={sort}
          onClick={onSortClick}
          style={cellBase}
          align="left"
        />
        <div
          role="columnheader"
          aria-sort="none"
          style={{ ...cellBase, cursor: 'default' }}
        >
          <span style={headerLabelStyle}>
            {t('beads.issueList.columns.title')}
          </span>
        </div>
        <SortableHeader
          label={t('beads.issueList.columns.status')}
          sortKey="status"
          sort={sort}
          onClick={onSortClick}
          style={cellBase}
          align="left"
        />
        <SortableHeader
          label={t('beads.issueList.columns.priority')}
          sortKey="priority"
          sort={sort}
          onClick={onSortClick}
          style={cellBase}
          align="left"
        />
        <SortableHeader
          label={t('beads.issueList.columns.type')}
          sortKey="type"
          sort={sort}
          onClick={onSortClick}
          style={cellBase}
          align="left"
        />
        <SortableHeader
          label={t('beads.issueList.columns.assignee')}
          sortKey="assignee"
          sort={sort}
          onClick={onSortClick}
          style={cellBase}
          align="left"
        />
      </div>
    </div>
  )
}

interface SortableHeaderProps {
  label: string
  sortKey: SortKey
  sort: SortState | null
  onClick: (key: SortKey) => void
  style: CSSProperties
  align: 'left' | 'right'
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
  gridTemplateColumns: GRID_TEMPLATE,
  height: HEADER_HEIGHT,
  borderTop: `1px solid ${palette.border}`,
  borderBottom: `1px solid ${palette.border}`,
  backgroundColor: palette.surface,
  borderRadius: radius.sm,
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
