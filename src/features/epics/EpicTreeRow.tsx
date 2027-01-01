/** One epic of the epic view with its children and progress bar. */

import { useMemo } from 'react'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Plus } from 'lucide-react'
import type { IssueRow } from '@/lib/tauri-bindings'
import { palette, radius, space, type } from '@/lib/design-tokens'
import { executeCommand, useCommandContext } from '@/lib/commands'
import { StatusPill } from '../issues/badges/StatusPill'
import { PriorityDot } from '../issues/badges/PriorityDot'
import { statusLabel } from '@/lib/issue-labels'

const epicRowStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
  padding: `${space[3]}px ${space[4]}px`,
  borderBottom: `1px solid ${palette.borderStrong}`,
  backgroundColor: palette.surface,
}

const epicHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  width: '100%',
}

const chevronButtonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: 20,
  height: 20,
  padding: 0,
  background: 'transparent',
  border: 'none',
  color: palette.textMuted,
  cursor: 'pointer',
  borderRadius: radius.sm,
  flexShrink: 0,
}

const addChildButtonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[1],
  flexShrink: 0,
  paddingInline: space[2],
  paddingBlock: 2,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  background: 'transparent',
  border: `1px solid ${palette.border}`,
  borderRadius: radius.sm,
  cursor: 'pointer',
}

const epicTitleButtonStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  flex: 1,
  minWidth: 0,
  padding: 0,
  background: 'transparent',
  border: 'none',
  color: palette.textPrimary,
  fontFamily: 'inherit',
  fontSize: type.fontSize.base,
  fontWeight: type.fontWeight.medium,
  cursor: 'pointer',
  textAlign: 'start',
}

const epicTitleStyle: CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  flex: 1,
  minWidth: 0,
}

const epicIdStyle: CSSProperties = {
  fontFamily: type.fontFamily.mono,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  flexShrink: 0,
}

const progressLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[2],
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  fontFamily: type.fontFamily.mono,
  flexShrink: 0,
}

const progressTrackStyle: CSSProperties = {
  position: 'relative',
  height: 6,
  width: 96,
  backgroundColor: palette.surfaceHigh,
  borderRadius: radius.sm,
  overflow: 'hidden',
  flexShrink: 0,
}

const progressFillStyle = (percent: number): CSSProperties => ({
  position: 'absolute',
  insetBlockStart: 0,
  insetInlineStart: 0,
  height: '100%',
  width: `${Math.max(0, Math.min(100, percent))}%`,
  backgroundColor: palette.success,
  transition: 'width 120ms ease-out',
})

const childrenListStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  paddingInlineStart: space[6],
  paddingBlockStart: space[1],
  paddingBlockEnd: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: 2,
}

const childRowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  padding: `${space[2]}px ${space[3]}px`,
  backgroundColor: palette.surfaceAlt,
  borderRadius: radius.sm,
  border: `1px solid ${palette.borderStrong}`,
  width: '100%',
  fontFamily: 'inherit',
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  cursor: 'pointer',
  textAlign: 'start',
}

// ponytail: M5 keyboard cursor indicator. A slightly stronger
// background + a 2px left-edge ring keep the active row visible
// without the brand blue (reserved for destructive + P0 per AC-14).
const childRowSelectedStyle: CSSProperties = {
  backgroundColor: palette.accentMuted,
  borderColor: palette.accent,
  boxShadow: `inset 2px 0 0 0 ${palette.accent}`,
}

const epicRowSelectedStyle: CSSProperties = {
  backgroundColor: palette.accentSubtle,
  boxShadow: `inset 2px 0 0 0 ${palette.accent}`,
}

const childTitleStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const childStatusStyle: CSSProperties = {
  fontSize: type.fontSize.xs,
  color: palette.textSecondary,
  flexShrink: 0,
  whiteSpace: 'nowrap',
}

const childIdStyle: CSSProperties = {
  fontFamily: type.fontFamily.mono,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  flexShrink: 0,
}

const noChildrenStyle: CSSProperties = {
  padding: `${space[2]}px ${space[3]}px`,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  fontStyle: 'italic',
}

/** Progress fraction for an epic: closed children / total children. */
function computeProgress(children: IssueRow[]): {
  closed: number
  total: number
  percent: number
} {
  const total = children.length
  const closed = children.filter(c => c.status === 'closed').length
  const percent = total === 0 ? 0 : Math.round((closed / total) * 100)
  return { closed, total, percent }
}

interface EpicTreeRowProps {
  epic: IssueRow
  epicChildren: IssueRow[]
  isExpanded: boolean
  /**
   * M5 keyboard navigation: highlights the active epic so the user
   * can see which row `h`/`l` would collapse/expand. Selected at
   * the outer `<li>` so the children list picks up the indicator
   * for free when an epic is collapsed.
   */
  isKeyboardSelected: boolean
  /**
   * M5 keyboard navigation: forwarded to the children list so an
   * expanded epic's child rows can also show their selection
   * state. Cheap because it's a single string equality check per
   * child — no extra store subscription needed here.
   */
  selectedRowId: string | null
  /** M6 perf: zero-based virtual item index used by measureElement. */
  virtualIndex: number
  /**
   * M5 a11y: 1-based position of this epic within the visible
   * tree, used to set `aria-posinset` on the treeitem. Required
   * by the ARIA tree pattern so screen-reader users know "I am at
   * item 2 of 5 in this level".
   */
  epicIndex: number
  /** M5 a11y: total number of top-level epics, for `aria-setsize`. */
  epicCount: number
  /**
   * M6 perf: absolute-position style injected by the virtualizer
   * (translateY(start) + full width). The row's own padding stays
   * inline so the visual layout is unchanged from the non-
   * virtualised version; only the positioning layer is added.
   */
  positionStyle: CSSProperties
  /**
   * M6 perf: ref callback the parent passes to `rowVirtualizer.
   * measureElement` so the virtualizer learns each row's actual
   * height after first paint (and on toggle when an expanded
   * row grows).
   */
  measureRef: (el: HTMLElement | null) => void
  onToggle: () => void
  onOpenIssue: (id: string) => void
}

export function EpicTreeRow({
  epic,
  epicChildren,
  isExpanded,
  isKeyboardSelected,
  selectedRowId,
  virtualIndex,
  epicIndex,
  epicCount,
  positionStyle,
  measureRef,
  onToggle,
  onOpenIssue,
}: EpicTreeRowProps) {
  const { t } = useTranslation()
  const commandContext = useCommandContext()
  const { closed, total, percent } = useMemo(
    () => computeProgress(epicChildren),
    [epicChildren]
  )

  return (
    <li
      role="treeitem"
      aria-level={1}
      aria-expanded={isExpanded}
      aria-posinset={epicIndex}
      aria-setsize={epicCount}
      aria-selected={isKeyboardSelected}
      aria-labelledby={`${epic.id}-title`}
      data-testid="epic-row"
      data-kbd-nav="row"
      data-row-id={epic.id}
      data-epic-id={epic.id}
      data-index={virtualIndex}
      data-expanded={isExpanded}
      data-row-selected={isKeyboardSelected ? 'true' : 'false'}
      tabIndex={isKeyboardSelected ? 0 : -1}
      id={`${epic.id}-treeitem`}
      ref={measureRef}
      onKeyDown={e => {
        // The global keyboard hook already routes Enter on the
        // selected row to `openIssue`, but if the user explicitly
        // Tabs onto the treeitem and presses Enter, the row's own
        // keydown handler is what fires first. Keep it in sync
        // so the treeitem is self-contained when focused via the
        // roving tabindex path.
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpenIssue(epic.id)
        }
      }}
      style={{
        ...epicRowStyle,
        ...positionStyle,
        ...(isKeyboardSelected ? epicRowSelectedStyle : null),
      }}
    >
      <div style={epicHeaderStyle}>
        <button
          type="button"
          data-testid="epic-chevron"
          data-expanded={isExpanded}
          aria-label={
            isExpanded
              ? t('beads.views.epic.collapse')
              : t('beads.views.epic.expand')
          }
          aria-expanded={isExpanded}
          onClick={onToggle}
          style={chevronButtonStyle}
        >
          {isExpanded ? (
            <ChevronDown size={14} aria-hidden="true" />
          ) : (
            <ChevronRight size={14} aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          data-testid="epic-open"
          data-issue-id={epic.id}
          onClick={() => onOpenIssue(epic.id)}
          style={epicTitleButtonStyle}
        >
          <PriorityDot priority={epic.priority} />
          <StatusPill status={epic.status} />
          <span id={`${epic.id}-title`} style={epicTitleStyle}>
            {epic.title}
          </span>
          <span style={epicIdStyle}>{epic.id}</span>
        </button>

        <span
          data-testid="epic-progress"
          data-closed={closed}
          data-total={total}
          style={progressLabelStyle}
          aria-label={t('beads.views.epic.progress', { closed, total } as {
            closed: number
            total: number
          })}
        >
          <span aria-hidden="true">
            {t('beads.views.epic.progress', { closed, total })}
          </span>
          <span
            data-testid="epic-progress-bar"
            role="progressbar"
            aria-label={t('beads.views.epic.progressAria', {
              title: epic.title,
            })}
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            style={progressTrackStyle}
          >
            <span style={progressFillStyle(percent)} />
          </span>
          <span data-testid="epic-children-count" aria-hidden="true">
            {t('beads.views.epic.childrenCount', { count: total })}
          </span>
        </span>

        <button
          type="button"
          data-testid="epic-add-child"
          data-issue-id={epic.id}
          onClick={() =>
            void executeCommand('create-child-issue', commandContext, {
              parentId: epic.id,
            })
          }
          style={addChildButtonStyle}
        >
          <Plus size={12} aria-hidden="true" />
          {t('beads.views.epic.addChild')}
          <span className="sr-only">: {epic.title}</span>
        </button>
      </div>

      {isExpanded ? (
        <ChildrenList
          epicChildren={epicChildren}
          selectedRowId={selectedRowId}
          onOpenIssue={onOpenIssue}
          emptyLabel={t('beads.views.epic.noChildren')}
        />
      ) : null}
    </li>
  )
}

interface ChildrenListProps {
  epicChildren: IssueRow[]
  /** M5 keyboard navigation: highlight the row matching this id. */
  selectedRowId: string | null
  onOpenIssue: (id: string) => void
  emptyLabel: string
}

function ChildrenList({
  epicChildren,
  selectedRowId,
  onOpenIssue,
  emptyLabel,
}: ChildrenListProps) {
  // ponytail: ChildrenList is rendered inside EpicTreeRow, which
  // also reads `t`, but we re-call the hook here so the
  // childrenGroupLabel translation is owned by the component that
  // actually renders it. Each useTranslation instance is cheap
  // (i18next memoises), so the duplication is fine.
  const { t } = useTranslation()
  if (epicChildren.length === 0) {
    return (
      <div data-testid="epic-children-empty" style={noChildrenStyle}>
        {emptyLabel}
      </div>
    )
  }
  return (
    <ul
      data-testid="epic-children"
      role="group"
      aria-label={t('beads.views.epic.childrenGroupLabel')}
      style={childrenListStyle}
    >
      {epicChildren.map((child, idx) => {
        const isSelected = child.id === selectedRowId
        return (
          <li
            key={child.id}
            role="treeitem"
            aria-level={2}
            aria-posinset={idx + 1}
            aria-setsize={epicChildren.length}
            aria-selected={isSelected}
            aria-labelledby={`${child.id}-title`}
            data-testid="epic-child-row"
            data-kbd-nav="row"
            data-row-id={child.id}
            data-issue-id={child.id}
            data-issue-status={child.status}
            data-row-selected={isSelected ? 'true' : 'false'}
            tabIndex={isSelected ? 0 : -1}
            id={`${child.id}-treeitem`}
            onClick={() => onOpenIssue(child.id)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onOpenIssue(child.id)
              }
            }}
            style={{
              ...childRowStyle,
              ...(isSelected ? childRowSelectedStyle : null),
            }}
          >
            <StatusPill status={child.status} />
            <PriorityDot priority={child.priority} />
            <span id={`${child.id}-title`} style={childTitleStyle}>
              {child.title}
            </span>
            {/* Status in words too, not only as the dot's colour. */}
            <span data-testid="epic-child-status" style={childStatusStyle}>
              {statusLabel(t, child.status)}
            </span>
            <span style={childIdStyle}>{child.id}</span>
          </li>
        )
      })}
    </ul>
  )
}
