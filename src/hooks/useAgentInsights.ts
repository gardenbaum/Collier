/**
 * useAgentInsights — the Rust evaluation of agent and attention rules
 * (`bd_agent_insights`, Native-01 D04) for a workspace.
 *
 * Rust evaluates the active watcher's snapshot, so this costs an IPC
 * call but no bd call. It reruns when the issue dataset changes (a
 * new array after every watcher batch), when `bd ready` changes, when
 * the orphan threshold changes and every few minutes, so ages move.
 * `readyIds: null` asks for attention only (the sidebar counter needs
 * no `bd ready`); the attention part is the same either way.
 */
import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { AgentInsights } from '@/lib/bindings'
import { commands, type IssueRow } from '@/lib/tauri-bindings'
import { STALE_BLOCKED_DAYS } from '@/lib/attention'
import { useAgentPrefsStore } from '@/store/agent-prefs-store'

const TICK_MS = 5 * 60 * 1000
const NEXT_LIMIT = 3

/** Current time, refreshed every `intervalMs`. */
export function useNow(intervalMs: number = TICK_MS): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}

/** A small number per array identity, for query keys. */
const stamps = new WeakMap<object, number>()
let nextStamp = 0
function stampOf(value: object | undefined): number {
  if (value === undefined) return -1
  let stamp = stamps.get(value)
  if (stamp === undefined) {
    nextStamp += 1
    stamp = nextStamp
    stamps.set(value, stamp)
  }
  return stamp
}

export interface AgentInsightsState {
  data: AgentInsights | undefined
  isLoading: boolean
  error: unknown
  now: number
  orphanHours: number
}

export function useAgentInsights(
  cwd: string | null,
  issues: readonly IssueRow[] | undefined,
  ready: readonly IssueRow[] | null | undefined
): AgentInsightsState {
  const orphanHours = useAgentPrefsStore(s => s.orphanHours)
  const now = useNow()
  const readyIds = ready === null ? [] : ready?.map(issue => issue.id)
  const query = useQuery({
    queryKey: [
      'beads',
      'insights',
      cwd,
      stampOf(issues),
      ready === null ? 'none' : stampOf(ready),
      orphanHours,
      now,
    ],
    queryFn: async () => {
      if (cwd === null || readyIds === undefined) {
        throw new Error('useAgentInsights: not ready')
      }
      const result = await commands.bdAgentInsights(cwd, {
        readyIds,
        nowMs: now,
        orphanHours,
        staleBlockedDays: STALE_BLOCKED_DAYS,
        nextLimit: NEXT_LIMIT,
      })
      if (result.status === 'ok') return result.data
      throw result.error
    },
    enabled: cwd !== null && issues !== undefined && readyIds !== undefined,
    // Keep the last answer on screen while the next one is computed.
    placeholderData: keepPreviousData,
    // One answer per dataset revision; old ones are of no use.
    gcTime: 30_000,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  })
  return {
    data: query.data,
    isLoading: query.isLoading,
    error: query.error,
    now,
    orphanHours,
  }
}
