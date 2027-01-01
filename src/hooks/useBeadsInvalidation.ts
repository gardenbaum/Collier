import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { useWorkspaceStore } from '@/store/workspace-store'
import { isGateList } from '@/lib/watcher-batch'
import { reconcilePosition } from '@/lib/watcher-sync'
import { resyncWatcher } from '@/hooks/useBeadsRealtimeSync'

/**
 * How long a difference between the watcher's position and the last
 * applied batch may be a batch still on its way.
 */
export const POSITION_SETTLE_MS = 300

const sleep = (ms: number) =>
  new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * Views that change outside what the watcher reads: remotes and sync
 * state, worktrees, gates (`bd list --all` hides them), swarm status
 * and provenance links (their own table, which neither the watcher nor
 * the server poll reads), and the other repositories (`repos.additional`
 * in config.yaml, which the watcher ignores). Window focus rereads them
 * for the active workspace.
 */
const OUTSIDE_WATCHER = new Set([
  'sync-status',
  'repos',
  'worktrees',
  'gates',
  'swarms',
  'provenance',
])

/**
 * Window-focus safety net (Collier-Native-01 B06).
 *
 * External editors, sibling shells and sync hooks can change the
 * `.beads/` database while Collier is in the background. On focus the
 * active workspace's watcher reads once more (`watcherRefresh`; it
 * coalesces with a read already queued, so a focus during a watcher
 * read costs no second read) and any change arrives as a batch. Only
 * the views the watcher can't see refetch directly. Without a
 * watcher, the workspace's beads queries refetch as before. Other
 * workspaces are only marked stale: they refetch when shown.
 *
 * The refetch is silent. Background refreshes are not user actions,
 * so they must not raise a toast; the refreshed rows are the feedback.
 */
export function useBeadsInvalidation(): void {
  // queryClient is the singleton provided by QueryClientProvider; it is
  // stable for the provider's lifetime, so capturing it in the effect
  // closure is safe.
  const queryClient = useQueryClient()

  useEffect(() => {
    const handleFocus = async () => {
      const cwd = useWorkspaceStore.getState().repoPath
      logger.debug('window focus — refreshing beads data', { cwd })
      void queryClient.invalidateQueries({
        queryKey: ['beads'],
        predicate: ({ queryKey }) => queryKey[2] !== cwd,
        refetchType: 'none',
      })
      if (cwd === null) return
      const watched = await commands.watcherRefresh(cwd).catch(() => false)
      if (watched) {
        // A lost last batch has no successor to reveal the gap:
        // compare with where the watcher stands (no bd call).
        void commands
          .watcherPosition(cwd)
          .then(position =>
            reconcilePosition(cwd, position, { resync: resyncWatcher }, () =>
              sleep(POSITION_SETTLE_MS)
            )
          )
          .catch((error: unknown) =>
            logger.debug('watcher position unavailable', { error })
          )
      }
      void queryClient.invalidateQueries({
        queryKey: ['beads'],
        predicate: ({ queryKey }) =>
          queryKey[2] === cwd &&
          (!watched ||
            OUTSIDE_WATCHER.has(queryKey[1] as string) ||
            (queryKey[1] === 'list' && isGateList(queryKey))),
      })
    }
    const onFocus = () => void handleFocus()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [queryClient])
}
