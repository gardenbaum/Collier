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
import { useQuery } from '@tanstack/react-query'
import type { AgentInsights } from '@/lib/bindings'
import { commands, type IssueRow } from '@/lib/tauri-bindings'
import { useRules } from '@/services/preferences'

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
  /** The orphan threshold in force (for the hint); undefined while
   *  the preferences load. */
  orphanHours: number | undefined
}

export function useAgentInsights(
  cwd: string | null,
  issues: readonly IssueRow[] | undefined,
  ready: readonly IssueRow[] | null | undefined
): AgentInsightsState {
  // The thresholds apply in Rust; they are in the key so a changed
  // setting asks again.
  const rules = useRules()
  const orphanHours = rules?.orphan_hours
  const now = useNow()
  const readyIds = ready === null ? [] : ready?.map(issue => issue.id)
  const query = useQuery({
    queryKey: [
      'beads',
      'insights',
      cwd,
      stampOf(issues),
      ready === null ? 'none' : stampOf(ready),
      rules,
      now,
    ],
    queryFn: async () => {
      if (cwd === null || readyIds === undefined) {
        throw new Error('useAgentInsights: not ready')
      }
      const result = await commands.bdAgentInsights(cwd, {
        readyIds,
        nowMs: now,
        nextLimit: NEXT_LIMIT,
      })
      if (result.status === 'ok') return result.data
      throw result.error
    },
    enabled: cwd !== null && issues !== undefined && readyIds !== undefined,
    // Keep the last answer on screen while the next one is computed,
    // but never another workspace's answer: the notifier would take it
    // for this workspace's first state.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === cwd ? previous : undefined,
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
