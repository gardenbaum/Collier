/**
 * useAttention — the «Braucht dich» items of a workspace.
 *
 * Reads the shared issue dataset (`useBeadList`), the open gates
 * (same query key as the Gates view's default, so both share one
 * cache entry) and the last sync run, and derives the items with
 * `collectAttention`. Ages are in whole hours or days, so `now`
 * ticks every few minutes.
 */
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'
import { collectAttention, type AttentionItem } from '@/lib/attention'
import { useSyncStore } from '@/store/sync-store'
import { useAgentPrefsStore } from '@/store/agent-prefs-store'
import { useBeadList } from './useBeadList'

const TICK_MS = 5 * 60 * 1000

/** Current time, refreshed every `intervalMs`. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}

export interface AttentionState {
  items: AttentionItem[]
  isLoading: boolean
  /** First load error of the issue list or the gate list, else null. */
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
  const sync = useSyncStore(s => (cwd === null ? undefined : s.last[cwd]))
  const orphanHours = useAgentPrefsStore(s => s.orphanHours)
  const now = useNow(TICK_MS)
  const items = useMemo(
    () =>
      collectAttention({
        issues: list.data ?? [],
        gates: gates.data ?? [],
        sync,
        now,
        orphanHours,
      }),
    [list.data, gates.data, sync, now, orphanHours]
  )
  return {
    items,
    isLoading: list.isLoading || gates.isLoading,
    error: list.error ?? gates.error ?? null,
  }
}
