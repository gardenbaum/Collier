/**
 * SyncHeaderButton — "Sync" in the page header, shown only when the
 * workspace has a Dolt remote. One click runs `bd sync` (pull,
 * conflict check, push) against the default remote; the icon spins
 * while any run for this repository is in flight and turns into a
 * warning after a conflict or failure, which opens the sync view.
 */
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useSyncRemotes } from '@/hooks/use-remote-sync'
import { pickDefaultRemote, runSyncAction } from '@/lib/remote-sync'
import { cn } from '@/lib/utils'
import { useSyncStore } from '@/store/sync-store'
import { useWorkspaceStore } from '@/store/workspace-store'

export function SyncHeaderButton({ cwd }: { cwd: string }) {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const { data: remotes } = useSyncRemotes(cwd)
  const running = useSyncStore(s => s.running[cwd])
  const last = useSyncStore(s => s.last[cwd])
  const remote = pickDefaultRemote(remotes)
  if (remote === undefined) return null

  const failed =
    last !== undefined && last.outcome !== 'ok' && last.outcome !== 'busy'
  const title = running
    ? t('beads.sync.running')
    : last
      ? t(`beads.sync.lastRun.${last.outcome}`, {
          time: new Date(last.at).toLocaleTimeString(i18n.language),
        })
      : t('beads.sync.headerHint', { remote: remote.name })

  const handleClick = () => {
    if (failed) {
      useWorkspaceStore.getState().setActiveView('sync')
      return
    }
    void runSyncAction(cwd, 'sync', remote.name, queryClient)
  }

  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      data-testid="header-sync"
      data-state={running ? 'running' : failed ? last.outcome : 'idle'}
      title={title}
      disabled={running !== undefined}
      onClick={handleClick}
    >
      {failed && !running ? (
        <AlertTriangle
          aria-hidden="true"
          className="size-3.5 text-[color:var(--danger)]"
        />
      ) : (
        <RefreshCw
          aria-hidden="true"
          className={cn('size-3.5', running && 'animate-spin')}
        />
      )}
      {running ? t('beads.sync.running') : t('beads.sync.action.sync')}
    </Button>
  )
}
