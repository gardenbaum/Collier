/**
 * Group header row of the issue list when the table is grouped by
 * status, assignee, epic or label. A click (or Enter/Space) folds
 * the group in or out.
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { palette, space, type } from '@/lib/design-tokens'
import { statusLabel } from '@/lib/issue-labels'
import type { TableGroup } from '@/lib/table-columns'

export interface IssueGroupRowProps {
  groupBy: TableGroup
  groupKey: string
  count: number
  collapsed: boolean
  /** Title of the epic when grouping by epic. */
  epicTitle: string | undefined
  colCount: number
  rowIndex: number
  onToggle: () => void
  positionStyle: CSSProperties
}

export function IssueGroupRow({
  groupBy,
  groupKey,
  count,
  collapsed,
  epicTitle,
  colCount,
  rowIndex,
  onToggle,
  positionStyle,
}: IssueGroupRowProps) {
  const { t } = useTranslation()
  const label = groupLabel()
  const Icon = collapsed ? ChevronRight : ChevronDown

  function groupLabel(): string {
    if (groupKey === '') return t(`beads.table.groupNone.${groupBy}`)
    if (groupBy === 'status') return statusLabel(t, groupKey)
    if (groupBy === 'epic' && epicTitle) return `${groupKey} · ${epicTitle}`
    return groupKey
  }

  return (
    <div
      role="row"
      aria-rowindex={rowIndex + 2}
      data-testid="issue-group-row"
      data-group={groupKey}
      style={{ ...rowStyle, ...positionStyle }}
    >
      <div role="gridcell" aria-colspan={colCount} style={cellStyle}>
        <button
          type="button"
          aria-expanded={!collapsed}
          data-testid={`issue-group-toggle-${groupKey || 'none'}`}
          onClick={onToggle}
          // Keep Enter/Space on the button: the global list navigation
          // listens on document and would open the selected issue instead.
          onKeyDown={event => event.stopPropagation()}
          style={buttonStyle}
        >
          <Icon size={12} aria-hidden="true" />
          <span style={labelStyle}>{label}</span>
          <span style={countStyle}>{count}</span>
        </button>
      </div>
    </div>
  )
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  paddingInline: space[3],
  borderBottom: `1px solid ${palette.border}`,
  backgroundColor: palette.surface,
}

const cellStyle: CSSProperties = { minWidth: 0, flex: 1 }

const buttonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[2],
  maxWidth: '100%',
  background: 'transparent',
  border: 0,
  padding: 0,
  cursor: 'pointer',
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.medium,
  color: palette.textPrimary,
}

const labelStyle: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const countStyle: CSSProperties = { color: palette.textMuted }
