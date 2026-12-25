/**
 * Navigation history (Work-01 D, Collier-3jg.9): back and forward
 * through the views and issues you opened, per workspace.
 *
 * An entry is a view plus the open issue (or none). At most
 * `HISTORY_LIMIT` entries per workspace; persisted in localStorage
 * (`collier-history`) so back works after a restart. A local setting,
 * never bd state.
 *
 * Walking the table with j/k while the detail follows the cursor
 * would add an entry per key press. Issue-to-issue changes within
 * `COALESCE_MS` in the same view therefore replace the newest entry:
 * a burst of j/k leaves one entry, a deliberate open stays.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import { useWorkspaceStore, type WorkspaceView } from '@/store/workspace-store'

export const HISTORY_LIMIT = 50
export const COALESCE_MS = 800

export interface HistoryEntry {
  view: WorkspaceView
  issueId: string | null
}

export interface RepoHistory {
  entries: HistoryEntry[]
  /** Position of the current entry in `entries`. */
  index: number
}

interface HistoryState {
  byRepo: Record<string, RepoHistory>
  /** Internal: when the newest entry was recorded (not persisted). */
  _lastAt: number
  record: (repo: string, entry: HistoryEntry, now: number) => void
  /** Step `delta` (-1 back, +1 forward); the entry to show, or null. */
  step: (repo: string, delta: -1 | 1) => HistoryEntry | null
}

const EMPTY: RepoHistory = { entries: [], index: -1 }

const same = (a: HistoryEntry | undefined, b: HistoryEntry) =>
  a !== undefined && a.view === b.view && a.issueId === b.issueId

export const useHistoryStore = create<HistoryState>()(
  devtools(
    persist(
      (set, get) => ({
        byRepo: {},
        _lastAt: 0,
        record: (repo, entry, now) => {
          const { byRepo, _lastAt } = get()
          const history = byRepo[repo] ?? EMPTY
          const current = history.entries[history.index]
          if (same(current, entry)) return
          // Forward entries are dropped by a new step, as in a browser.
          const kept = history.entries.slice(0, history.index + 1)
          const coalesce =
            current !== undefined &&
            current.view === entry.view &&
            current.issueId !== null &&
            entry.issueId !== null &&
            now - _lastAt < COALESCE_MS
          const entries = coalesce
            ? [...kept.slice(0, -1), entry]
            : [...kept, entry].slice(-HISTORY_LIMIT)
          set(
            {
              byRepo: {
                ...byRepo,
                [repo]: { entries, index: entries.length - 1 },
              },
              _lastAt: now,
            },
            false,
            'record'
          )
        },
        step: (repo, delta) => {
          const history = get().byRepo[repo] ?? EMPTY
          const index = history.index + delta
          const entry = history.entries[index]
          if (entry === undefined) return null
          set(
            state => ({
              byRepo: { ...state.byRepo, [repo]: { ...history, index } },
              // The next open after Back is a new step: it must not be
              // folded into the entry the user went back to.
              _lastAt: 0,
            }),
            false,
            'step'
          )
          return entry
        },
      }),
      {
        name: 'collier-history',
        version: 1,
        partialize: state => ({ byRepo: state.byRepo }),
      }
    ),
    { name: 'history-store' }
  )
)

/** Can `repo` go back / forward? */
export function useHistoryReach(repo: string | null): {
  back: boolean
  forward: boolean
} {
  const back = useHistoryStore(s => {
    const h = repo === null ? undefined : s.byRepo[repo]
    return h !== undefined && h.index > 0
  })
  const forward = useHistoryStore(s => {
    const h = repo === null ? undefined : s.byRepo[repo]
    return h !== undefined && h.index < h.entries.length - 1
  })
  return { back, forward }
}

let applying = false

/** Go back (-1) or forward (+1) in the active workspace's history. */
export function navigateHistory(delta: -1 | 1): boolean {
  const workspace = useWorkspaceStore.getState()
  const repo = workspace.repoPath
  if (repo === null) return false
  const entry = useHistoryStore.getState().step(repo, delta)
  if (entry === null) return false
  applying = true
  try {
    workspace.setActiveView(entry.view)
    if (entry.issueId === null) workspace.closeIssue()
    else workspace.openIssue(entry.issueId)
  } finally {
    applying = false
  }
  return true
}

/**
 * Record view and issue changes of the workspace store; returns the
 * unsubscribe function. `clock` is injectable for tests.
 */
export function attachHistory(clock: () => number = Date.now): () => void {
  const recordNow = () => {
    const { repoPath, activeView, selectedIssueId } =
      useWorkspaceStore.getState()
    if (repoPath === null) return
    useHistoryStore
      .getState()
      .record(repoPath, { view: activeView, issueId: selectedIssueId }, clock())
  }
  recordNow()
  return useWorkspaceStore.subscribe((state, prev) => {
    if (applying) return
    if (state.repoPath !== prev.repoPath) {
      // A workspace switch shows that workspace with the detail
      // closed; record what is shown, so the current entry matches
      // the screen and Back returns to the issue that was open.
      recordNow()
      return
    }
    if (
      state.activeView !== prev.activeView ||
      state.selectedIssueId !== prev.selectedIssueId
    ) {
      recordNow()
    }
  })
}
