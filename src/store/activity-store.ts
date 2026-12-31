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

/** Workspaces with a feed; the least recently active one drops off
 *  (Native-01 D03), so the feeds stay bounded across projects too. */
export const ACTIVITY_REPO_LIMIT = 10

const EMPTY: readonly ActivityEntry[] = []

interface ActivityState {
  byRepo: Record<string, readonly ActivityEntry[]>
  /** Add a batch's entries (oldest first) in one store update. */
  recordMany: (repo: string, entries: readonly ActivityEntry[]) => void
  clear: (repo: string) => void
}

export const useActivityStore = create<ActivityState>()(
  devtools(
    set => ({
      byRepo: {},
      recordMany: (repo, entries) => {
        if (entries.length === 0) return
        set(
          state => {
            const previous = state.byRepo[repo] ?? EMPTY
            // Most recently active last; the oldest beyond the limit
            // drop off.
            const kept = Object.entries(state.byRepo)
              .filter(([key]) => key !== repo)
              .slice(-(ACTIVITY_REPO_LIMIT - 1))
            const feed = [...[...entries].reverse(), ...previous].slice(
              0,
              ACTIVITY_LIMIT
            )
            return {
              byRepo: Object.fromEntries([...kept, [repo, feed]]) as Record<
                string,
                readonly ActivityEntry[]
              >,
            }
          },
          undefined,
          'recordMany'
        )
      },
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
