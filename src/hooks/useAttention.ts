/**
 * useAttention — the «Braucht dich» items of a workspace.
 *
 * Long-blocked issues and orphaned claims come from the Rust rules
 * (`useAgentInsights`, the same evaluation the Agents view uses); open
 * gates (same query key as the Gates view's default, so both share
 * one cache entry) and the last sync run are added here.
 */
import { useQuery } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'
import { collectAttention, type AttentionItem } from '@/lib/attention'
import { useSyncStore } from '@/store/sync-store'
import { useAgentInsights } from './useAgentInsights'
import { useBeadList } from './useBeadList'

export interface AttentionState {
  items: AttentionItem[]
  isLoading: boolean
  /** First load error of the issue list, the rules or the gates. */
  error: unknown
}

export function useOpenGates(cwd: string | null) {
  return useQuery({
    queryKey: ['beads', 'gates', cwd, false],
    queryFn: async () => {
      if (cwd === null) return []
      const result = await commands.bdGateList(cwd, false)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    enabled: cwd !== null,
  })
}

export function useAttention(cwd: string | null): AttentionState {
  const list = useBeadList(cwd)
  const gates = useOpenGates(cwd)
  const insights = useAgentInsights(cwd, list.data, null)
  const sync = useSyncStore(s => (cwd === null ? undefined : s.last[cwd]))
  const items = collectAttention({
    stale: insights.data?.attention ?? [],
    issues: list.data ?? [],
    gates: gates.data ?? [],
    sync,
  })
  return {
    items,
    isLoading: list.isLoading || gates.isLoading || insights.isLoading,
    error: list.error ?? insights.error ?? gates.error ?? null,
  }
}
