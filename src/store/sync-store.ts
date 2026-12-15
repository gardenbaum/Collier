import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { SyncAction, SyncOutcome } from '@/lib/bindings'

/** How the last exchange with a Dolt remote ended. `error` = bd failed
 *  outright (network, auth, empty remote, …). */
export type SyncRunOutcome = SyncOutcome | 'error'

export interface SyncRunRecord {
  action: SyncAction
  remote: string
  outcome: SyncRunOutcome
  /** bd's message (or the formatted error). */
  message: string
  /** Epoch ms when the run finished. */
  at: number
  /** Started by the auto-sync timer rather than a click. */
  auto?: boolean
}

interface SyncState {
  /** Action currently running per repository path. */
  running: Record<string, SyncAction | undefined>
  /** Last finished run per repository path. */
  last: Record<string, SyncRunRecord | undefined>
  start: (repo: string, action: SyncAction) => void
  finish: (repo: string, record: SyncRunRecord) => void
}

/**
 * Remote sync state shared by the header sync button, the sync view
 * and the auto-sync timer, so a run started in one place shows as
 * running (and blocks a second run) everywhere.
 */
export const useSyncStore = create<SyncState>()(
  devtools(
    set => ({
      running: {},
      last: {},
      start: (repo, action) =>
        set(
          state => ({ running: { ...state.running, [repo]: action } }),
          undefined,
          'start'
        ),
      finish: (repo, record) =>
        set(
          state => ({
            running: { ...state.running, [repo]: undefined },
            last: { ...state.last, [repo]: record },
          }),
          undefined,
          'finish'
        ),
    }),
    { name: 'sync-store' }
  )
)
