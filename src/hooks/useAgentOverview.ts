/**
 * useAgentOverview — the Agents view's data: the Rust rules
 * (`useAgentInsights`) over the shared issue dataset, with `bd ready`
 * under the same key as the Ready view (`['beads', 'ready', cwd]`), so
 * both share one cache entry and the watcher refreshes it like any
 * dependent view.
 */
import { useQuery } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'
import {
  EMPTY_OVERVIEW,
  resolveOverview,
  type AgentOverview,
} from '@/lib/agents'
import { useAgentInsights } from './useAgentInsights'
import { useBeadList } from './useBeadList'

export interface AgentOverviewState extends AgentOverview {
  isLoading: boolean
  error: unknown
  now: number
  orphanHours: number | undefined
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
  const insights = useAgentInsights(cwd, list.data, ready.data)
  const overview =
    insights.data === undefined || list.data === undefined
      ? EMPTY_OVERVIEW
      : resolveOverview(insights.data, list.data)
  return {
    ...overview,
    isLoading: list.isLoading || ready.isLoading || insights.isLoading,
    error: list.error ?? ready.error ?? insights.error ?? null,
    now: insights.now,
    orphanHours: insights.orphanHours,
  }
}
