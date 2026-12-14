/**
 * BlockedView — lists issues that have at least one open dependency
 * (`bd blocked --json`).
 *
 * This file is now a thin wrapper around `StatusListView` that supplies
 * the per-status props for the blocked IPC. The shared skeleton /
 * error / empty / row layout lives in `StatusListView` so the
 * BlockedView and ReadyView surfaces stay in lockstep.
 *
 * State onion (per AGENTS.md): server state lives in TanStack Query
 * (`['beads', 'blocked']` keyspace), no local component state beyond
 * the loading / error / empty / populated branch.
 */
import { Ban } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { commands } from '@/lib/tauri-bindings'
import { StatusListView } from './StatusListView'

export interface BlockedViewProps {
  /** Repository root. */
  cwd: string
}

/**
 * List view for `bd blocked`. Skeleton → error → empty → populated.
 */
export function BlockedView({ cwd }: BlockedViewProps) {
  const { t } = useTranslation()
  return (
    <StatusListView
      cwd={cwd}
      queryKey={['beads', 'blocked']}
      queryFn={commands.bdBlocked}
      heading={t('beads.views.blocked.title')}
      testidPrefix="blocked"
      emptyIcon={Ban}
      emptyTitle={t('beads.views.blocked.empty.title')}
      emptyBody={t('beads.views.blocked.empty.body')}
      errorFallback={t('beads.views.blocked.loadFailed')}
    />
  )
}
