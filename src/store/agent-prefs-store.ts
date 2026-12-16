/**
 * Agent preferences — when an in-progress claim counts as orphaned
 * (Agents view and «Braucht dich»). Local to this machine
 * (localStorage `collier-agent-prefs`).
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

export const DEFAULT_ORPHAN_HOURS = 24

/** Thresholds offered in the settings, in hours. */
export const ORPHAN_HOUR_CHOICES = [4, 8, 12, 24, 48, 72, 168] as const

interface AgentPrefsState {
  orphanHours: number
  setOrphanHours: (hours: number) => void
}

export const useAgentPrefsStore = create<AgentPrefsState>()(
  devtools(
    persist(
      set => ({
        orphanHours: DEFAULT_ORPHAN_HOURS,
        setOrphanHours: hours =>
          set(
            {
              orphanHours:
                Number.isFinite(hours) && hours > 0
                  ? Math.round(hours)
                  : DEFAULT_ORPHAN_HOURS,
            },
            false,
            'setOrphanHours'
          ),
      }),
      { name: 'collier-agent-prefs', version: 1 }
    ),
    { name: 'agent-prefs-store' }
  )
)
