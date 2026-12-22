/**
 * Active filter chips above the issue list: one chip per non-empty
 * filter dimension, each with a remove button, plus "Clear all".
 * Split out of `IssueListView`; behaviour unchanged.
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { palette, radius, space, type } from '@/lib/design-tokens'
import { useIssueFilterStateAndActions } from '@/store/use-issue-filter-state'

export function IssueFilterChips() {
  const { t } = useTranslation()
  const {
    status,
    priority,
    type: storeType,
    labels,
    assignees,
    schedule,
    toggleStatus,
    togglePriority,
    toggleType,
    toggleLabel,
    toggleAssignee,
    toggleSchedule,
    clearAll,
  } = useIssueFilterStateAndActions()

  // Active filter chips — one entry per non-empty dimension. Pure
  // projection over the store arrays; nothing persisted or mutated.
  // Each chip carries a remove button (`×`) that clears that
  // dimension in one click; the trailing "Clear all" chip clears
  // every dimension. The store's per-dimension toggle actions are
  // intentionally NOT used here — a chip × removes the entire
  // dimension, not a single value (toggling N times to remove N
  // values is the wrong affordance).
  const hasAnyFilter =
    status.length > 0 ||
    priority.length > 0 ||
    storeType.length > 0 ||
    labels.length > 0 ||
    assignees.length > 0 ||
    schedule.length > 0

  const removeStatus = () => {
    for (const s of [...status]) toggleStatus(s)
  }
  const removePriority = () => {
    for (const p of [...priority]) togglePriority(p)
  }
  const removeType = () => {
    for (const typ of [...storeType]) toggleType(typ)
  }
  const removeLabels = () => {
    for (const l of [...labels]) toggleLabel(l)
  }
  const removeAssignees = () => {
    for (const a of [...assignees]) toggleAssignee(a)
  }
  const removeSchedule = () => {
    for (const f of [...schedule]) toggleSchedule(f)
  }

  if (!hasAnyFilter) return null

  return (
    <div data-testid="filter-chips" style={chipsRowStyle}>
      {status.length > 0 ? (
        <RemovableChip
          testid="filter-chip-status"
          label={t('beads.filters.status')}
          count={status.length}
          onRemove={removeStatus}
        />
      ) : null}
      {priority.length > 0 ? (
        <RemovableChip
          testid="filter-chip-priority"
          label={t('beads.filters.priority')}
          count={priority.length}
          onRemove={removePriority}
        />
      ) : null}
      {storeType.length > 0 ? (
        <RemovableChip
          testid="filter-chip-type"
          label={t('beads.filters.type')}
          count={storeType.length}
          onRemove={removeType}
        />
      ) : null}
      {labels.length > 0 ? (
        <RemovableChip
          testid="filter-chip-labels"
          label={t('beads.filters.labels')}
          count={labels.length}
          onRemove={removeLabels}
        />
      ) : null}
      {assignees.length > 0 ? (
        <RemovableChip
          testid="filter-chip-assignees"
          label={t('beads.filters.assignees')}
          count={assignees.length}
          onRemove={removeAssignees}
        />
      ) : null}
      {schedule.length > 0 ? (
        <RemovableChip
          testid="filter-chip-schedule"
          label={t('beads.filters.schedule')}
          count={schedule.length}
          onRemove={removeSchedule}
        />
      ) : null}
      <button
        type="button"
        data-testid="filter-clear-all"
        onClick={() => clearAll()}
        style={clearAllButtonStyle}
        aria-label={t('sidebar.clearAllFilters')}
      >
        {t('beads.filters.clearAll')}
      </button>
    </div>
  )
}

interface RemovableChipProps {
  testid: string
  label: string
  count: number
  onRemove: () => void
}

/**
 * Active-filter chip with a remove button. One chip per non-empty
 * dimension; the × button clears the whole dimension in one click.
 *
 * The chip itself is a plain `<span>` (not a button) — the only
 * interactive element is the ×. Clicking the label body does
 * nothing; the affordance is "remove this dimension's filter".
 * That mirrors the LabelFilterChip pattern (T36).
 */
function RemovableChip({ testid, label, count, onRemove }: RemovableChipProps) {
  const { t } = useTranslation()
  return (
    <span data-testid={testid} style={chipStyle}>
      <span style={chipLabelStyle}>
        {label} ({count})
      </span>
      <button
        type="button"
        data-testid={`${testid}-remove`}
        onClick={onRemove}
        aria-label={t('beads.filters.remove', { label })}
        style={chipRemoveButtonStyle}
      >
        <X size={10} aria-hidden="true" />
      </button>
    </span>
  )
}

const chipsRowStyle: CSSProperties = {
  display: 'flex',
  gap: space[1],
  flexWrap: 'wrap',
}

const chipStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[1],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textPrimary,
  backgroundColor: palette.surfaceAlt,
  paddingInline: space[2],
  paddingBlock: space[1],
  borderRadius: radius.sm,
}

const chipLabelStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textPrimary,
}

const chipRemoveButtonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 14,
  height: 14,
  padding: 0,
  margin: 0,
  background: 'transparent',
  border: 0,
  color: palette.textMuted,
  cursor: 'pointer',
}

const clearAllButtonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  height: 22,
  paddingInline: space[2],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  backgroundColor: 'transparent',
  border: `1px solid ${palette.border}`,
  borderRadius: radius.sm,
  cursor: 'pointer',
}
