/**
 * One linked issue in the dependency list: status dot, ID and title
 * in one button that opens the issue, and a quiet remove button. The
 * title and status come from the workspace rows, so the row needs no
 * call of its own; an issue the rows don't know shows its ID alone.
 */
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { StatusDot } from '@/components/atoms/StatusDot'
import { statusLabel } from '@/lib/issue-labels'
import { useWorkspaceRow } from '@/lib/workspace-rows'
import {
  rowStyle,
  rowIdStyle,
  rowTitleStyle,
  targetButtonStyle,
  removeButtonStyle,
} from './dependency-list-styles'

export function DependencyRow({
  cwd,
  id,
  depType,
  direction,
  sectionLabel,
  removing,
  onOpen,
  onRemove,
}: {
  cwd: string
  id: string
  depType: string
  direction: 'out' | 'in'
  sectionLabel: string
  removing: boolean
  onOpen: () => void
  onRemove: () => void
}) {
  const { t } = useTranslation()
  const row = useWorkspaceRow(cwd, id)
  const closed = row?.status === 'closed'
  return (
    <li
      data-testid="dep-row"
      data-dep-type={depType}
      data-direction={direction}
      data-target-id={id}
      style={rowStyle}
    >
      <button
        type="button"
        data-testid="dep-target-id"
        onClick={onOpen}
        style={targetButtonStyle}
        className="hover:bg-[color:var(--sidebar-accent)]"
        title={row ? `${id} · ${row.title}` : id}
        aria-label={
          row
            ? t('beads.deps.openIssueTitled', {
                id,
                title: row.title,
                status: statusLabel(t, row.status),
              })
            : t('beads.deps.openIssue', { id })
        }
      >
        {row ? <StatusDot status={row.status} /> : null}
        <span style={rowIdStyle}>{id}</span>
        {row ? (
          <span
            data-testid="dep-target-title"
            style={{
              ...rowTitleStyle,
              textDecoration: closed ? 'line-through' : undefined,
            }}
          >
            {row.title}
          </span>
        ) : null}
      </button>
      <button
        type="button"
        data-testid="dep-remove"
        onClick={onRemove}
        disabled={removing}
        style={removeButtonStyle}
        className="hover:bg-[color:var(--sidebar-accent)] hover:text-[color:var(--foreground)]"
        title={t('beads.deps.remove', { type: sectionLabel, id })}
        aria-label={t('beads.deps.remove', { type: sectionLabel, id })}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </li>
  )
}
