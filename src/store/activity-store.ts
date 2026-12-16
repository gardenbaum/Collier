/**
 * Activity feed entries per workspace, newest first (see
 * `src/lib/activity.ts`). Kept for the session only: the watcher
 * diffs against its own baseline on every start, so changes made
 * while Collier was closed can't be reconstructed anyway.
 */
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { ActivityEntry } from '@/lib/activity'

/** Entries kept per workspace; older ones drop off. */
export const ACTIVITY_LIMIT = 300

const EMPTY: readonly ActivityEntry[] = []

interface ActivityState {
  byRepo: Record<string, readonly ActivityEntry[]>
  record: (repo: string, entry: ActivityEntry) => void
  clear: (repo: string) => void
}

export const useActivityStore = create<ActivityState>()(
  devtools(
    set => ({
      byRepo: {},
      record: (repo, entry) =>
        set(
          state => ({
            byRepo: {
              ...state.byRepo,
              [repo]: [entry, ...(state.byRepo[repo] ?? EMPTY)].slice(
                0,
                ACTIVITY_LIMIT
              ),
            },
          }),
          undefined,
          'record'
        ),
      clear: repo =>
        set(
          state => ({ byRepo: { ...state.byRepo, [repo]: EMPTY } }),
          undefined,
          'clear'
        ),
    }),
    { name: 'activity-store' }
  )
)

/** The workspace's feed, newest first. */
export function useActivity(repo: string | null): readonly ActivityEntry[] {
  return useActivityStore(state =>
    repo === null ? EMPTY : (state.byRepo[repo] ?? EMPTY)
  )
}
