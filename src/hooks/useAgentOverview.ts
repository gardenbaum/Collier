/**
 * useAgentOverview — the Agents view's data: the shared issue
 * dataset (`useBeadList`) plus `bd ready` under the same key as the
 * Ready view (`['beads', 'ready', cwd]`), so both share one cache
 * entry and the watcher refreshes it like any dependent view.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'
import { buildAgentOverview, type AgentOverview } from '@/lib/agents'
import { useAgentPrefsStore } from '@/store/agent-prefs-store'
import { useBeadList } from './useBeadList'
import { useNow } from './useAttention'

const TICK_MS = 5 * 60 * 1000

export interface AgentOverviewState extends AgentOverview {
  isLoading: boolean
  error: unknown
  now: number
  orphanHours: number
}

export function useAgentOverview(cwd: string): AgentOverviewState {
  const list = useBeadList(cwd)
  const ready = useQuery({
    queryKey: ['beads', 'ready', cwd],
    queryFn: async () => {
      const result = await commands.bdReady(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
  const orphanHours = useAgentPrefsStore(s => s.orphanHours)
  const now = useNow(TICK_MS)
  const overview = useMemo(
    () =>
      buildAgentOverview({
        issues: list.data ?? [],
        ready: ready.data ?? [],
        now,
        orphanHours,
      }),
    [list.data, ready.data, now, orphanHours]
  )
  return {
    ...overview,
    isLoading: list.isLoading || ready.isLoading,
    error: list.error ?? ready.error ?? null,
    now,
    orphanHours,
  }
}
