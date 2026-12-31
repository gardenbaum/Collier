import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'
import {
  SYNC_REMOTES_STALE_MS,
  pickDefaultRemote,
  runSyncAction,
  syncRemotesQueryKey,
} from '@/lib/remote-sync'
import { usePreferences } from '@/services/preferences'

/** Configured Dolt remotes of `cwd` (`bd --readonly dolt remote list`).
 *  Cheap and local; kept for a minute because remotes rarely change. */
export function useSyncRemotes(cwd: string | null) {
  return useQuery({
    queryKey: syncRemotesQueryKey(cwd ?? ''),
    queryFn: async () => {
      if (cwd === null) return []
      const result = await commands.bdSyncRemotes(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    enabled: cwd !== null,
    staleTime: SYNC_REMOTES_STALE_MS,
    retry: false,
  })
}

/** Interval in ms for an auto-sync preference value; `null` = off. */
export function autoSyncIntervalMs(
  minutes: number | null | undefined
): number | null {
  return minutes != null && minutes > 0 ? minutes * 60_000 : null
}

/**
 * Run `bd sync` against the default remote every
 * `preferences.auto_sync_minutes` while a workspace with a Dolt remote
 * is open. Off by default; a tick is skipped while another run is in
 * flight (see `runSyncAction`).
 */
export function useAutoSync(cwd: string | null) {
  const queryClient = useQueryClient()
  const { data: preferences } = usePreferences()
  const { data: remotes } = useSyncRemotes(cwd)
  const intervalMs = autoSyncIntervalMs(preferences?.auto_sync_minutes)
  const remote = pickDefaultRemote(remotes)?.name

  useEffect(() => {
    if (cwd === null || intervalMs === null || remote === undefined) return
    const timer = setInterval(() => {
      void runSyncAction(cwd, 'sync', remote, queryClient, { auto: true })
    }, intervalMs)
    return () => clearInterval(timer)
  }, [cwd, intervalMs, remote, queryClient])
}
