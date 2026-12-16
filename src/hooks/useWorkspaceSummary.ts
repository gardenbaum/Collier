/**
 * Compact counts of a workspace that is not open (Native-01 D02).
 *
 * «All projects» used to load every workspace's full issue list.
 * Inactive workspaces now ask Rust for a `WorkspaceSummary` (status
 * counts only, see `beads/summary.rs`); only the active workspace
 * uses its issue dataset, so its counts follow every watcher batch.
 */
import { useQuery } from '@tanstack/react-query'
import type { WorkspaceSummary } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'

export const SUMMARY_STALE_MS = 30_000

export function summaryKey(cwd: string) {
  return ['beads', 'summary', cwd] as const
}

export function useWorkspaceSummary(cwd: string) {
  return useQuery<WorkspaceSummary>({
    queryKey: summaryKey(cwd),
    queryFn: async () => {
      const result = await commands.bdWorkspaceSummary(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    staleTime: SUMMARY_STALE_MS,
    // An offline workspace answers with an error; once is enough, and
    // it must not hold a cold slot twice.
    retry: false,
  })
}
