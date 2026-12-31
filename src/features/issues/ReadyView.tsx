/**
 * ReadyView — lists issues that have no open dependencies
 * (`bd ready --json`).
 *
 * This file is now a thin wrapper around `StatusListView` that supplies
 * the per-status props for the ready IPC. The shared skeleton /
 * error / empty / row layout lives in `StatusListView` so the
 * BlockedView and ReadyView surfaces stay in lockstep.
 *
 * State onion (per AGENTS.md): server state lives in TanStack Query
 * (`['beads', 'ready']` keyspace), no local component state beyond
 * the loading / error / empty / populated branch.
 */
import { Inbox } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { commands } from '@/lib/tauri-bindings'
import { StatusListView } from './StatusListView'

export interface ReadyViewProps {
  /** Repository root. */
  cwd: string
}

/**
 * List view for `bd ready`. Skeleton → error → empty → populated.
 */
export function ReadyView({ cwd }: ReadyViewProps) {
  const { t } = useTranslation()
  return (
    <StatusListView
      cwd={cwd}
      queryKey={['beads', 'ready']}
      queryFn={commands.bdReady}
      heading={t('beads.views.ready.title')}
      testidPrefix="ready"
      emptyIcon={Inbox}
      emptyTitle={t('beads.views.ready.empty.title')}
      emptyBody={t('beads.views.ready.empty.body')}
      errorFallback={t('beads.views.ready.loadFailed')}
    />
  )
}
