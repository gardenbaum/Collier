/**
 * The dependency badge of a list row with a tooltip that names the
 * linked issues («Blocked by: …», «Parent: …», «Blocks: …», and every
 * other link bd counts, with its type). The
 * list rows carry only counts, so the edges load on the first
 * hover (the same cached queries as the detail's dependency list),
 * never for every row.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import type { Dependency } from '@/lib/bindings'
import { getWorkspaceRow } from '@/lib/workspace-rows'
import {
  depListQuery,
  dependentsQuery,
} from '../dependencies/dependency-queries'
import { DependencyBadge } from './badges/DependencyBadge'

const BLOCKING = new Set(['blocks', 'conditional_blocks', 'waits_for'])

export function RowDependencyBadge({
  cwd,
  issueId,
  blockedBy,
  blocks,
}: {
  cwd: string
  issueId: string
  blockedBy: number
  blocks: number
}) {
  const { t } = useTranslation()
  const [hovered, setHovered] = useState(false)
  const out = useQuery({ ...depListQuery(cwd, issueId), enabled: hovered })
  const inc = useQuery({
    ...dependentsQuery(cwd, issueId),
    enabled: hovered && blocks > 0,
  })

  const name = (d: Dependency) => {
    const row = getWorkspaceRow(cwd, d.dependency_id)
    return row ? `${d.dependency_id} · ${row.title}` : d.dependency_id
  }
  const block = (label: string, deps: Dependency[]) =>
    deps.length > 0 ? [label, ...deps.map(d => `  ${name(d)}`)] : []
  const outgoing = out.data ?? []
  const incomingAll = inc.data ?? []
  const incoming = incomingAll.filter(d => BLOCKING.has(d.dependency_type))
  // Every other link bd counts (related, tracks, …), with its type.
  const other = [
    ...outgoing.filter(
      d =>
        !BLOCKING.has(d.dependency_type) && d.dependency_type !== 'parent_child'
    ),
    ...incomingAll.filter(
      d =>
        !BLOCKING.has(d.dependency_type) && d.dependency_type !== 'parent_child'
    ),
  ]
  const lines = [
    ...block(
      t('beads.depBadge.tipBlockedBy'),
      outgoing.filter(d => BLOCKING.has(d.dependency_type))
    ),
    ...block(
      t('beads.depBadge.tipParent'),
      outgoing.filter(d => d.dependency_type === 'parent_child')
    ),
    ...block(t('beads.depBadge.tipBlocks'), incoming),
    ...(other.length > 0
      ? [
          t('beads.depBadge.tipOther'),
          ...other.map(
            d => `  ${name(d)} (${d.dependency_type.replace('_', '-')})`
          ),
        ]
      : []),
  ]
  const loading = out.isPending || (blocks > 0 && inc.isPending)
  const title = !hovered
    ? undefined
    : lines.length > 0
      ? lines.join('\n')
      : loading
        ? t('beads.deps.loading')
        : t('beads.deps.empty')

  return (
    <span
      data-testid="row-dep-badge"
      title={title}
      onPointerEnter={() => setHovered(true)}
      style={{ display: 'flex' }}
    >
      <DependencyBadge blockedBy={blockedBy} blocks={blocks} />
    </span>
  )
}
