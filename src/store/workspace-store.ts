/**
 * Workspace store — Zustand slice for the active beads repository.
 *
 * Holds the path of the repo the user is currently working in, the
 * main-view tab selection, and the issue id of the open detail drawer.
 * All three are read by `App.tsx` (bootstrap flow), `MainWindowContent`
 * (view router) and `IssueDetailView` (drawer overlay).
 *
 * `repoPath` is persisted to localStorage so a restart drops the user
 * back into the last workspace without a re-pick. `version: 1` makes
 * any future schema change opt-in via a `migrate` step instead of a
 * silent corruption.
 *
 * **M4 — multi-workspace switcher.** The header dropdown lets the
 * user jump between known Beads workspaces without going back to
 * the bootstrap screen. `switchWorkspace(path)` is the action: it
 * updates `repoPath`, closes any open detail drawer, clears the
 * TanStack Query cache for the old workspace (so list / detail /
 * graph views refetch against the new repo). Recording the path in
 * `recent_repos` is done by `openWorkspace` in
 * `src/lib/workspace-actions.ts`, which wraps this action. The queryClient is captured via a setter installed by
 * `installQueryClient` on app boot — see `src/main.tsx`. We
 * deliberately don't take a `queryClient` parameter on every
 * action because the singleton is process-global and stable.
 */
import type { QueryClient } from '@tanstack/react-query'
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import { touchWorkspace } from '@/lib/workspace-cache'

export type WorkspaceView =
  | 'list'
  | 'ready'
  | 'blocked'
  | 'search'
  | 'epic'
  | 'graph'
  | 'gates'
  | 'swarm'
  | 'sync'
  | 'worktree'
  | 'status'
  | 'raw'
  | 'attention'
  | 'projects'
  | 'activity'
  | 'agents'
  | 'duplicates'
  | 'memories'
  | 'safety'
  | 'templates'
  | 'connections'
  | 'reports'

export const WORKSPACE_VIEWS: readonly WorkspaceView[] = [
  'list',
  'ready',
  'blocked',
  'search',
  'epic',
  'graph',
  'gates',
  'swarm',
  'sync',
  'worktree',
  'status',
  'raw',
  'attention',
  'projects',
  'activity',
  'agents',
  'duplicates',
  'memories',
  'safety',
  'templates',
  'connections',
  'reports',
] as const

interface WorkspaceState {
  repoPath: string | null
  activeView: WorkspaceView
  selectedIssueId: string | null
  /**
   * M5 keyboard navigation: the issue id of the row highlighted
   * by j/k in the active list view. Distinct from `selectedIssueId`
   * (which tracks the currently-open detail drawer). Cleared on
   * workspace switch, repo path change, and when Escape is pressed
   * without an open drawer.
   */
  selectedRowId: string | null
  /**
   * Work-01: the issue the detail showed last, so Ctrl+. can bring
   * the detail back after it was closed. Runtime only.
   */
  lastIssueId: string | null

  setRepoPath: (path: string | null) => void
  setActiveView: (view: WorkspaceView) => void
  setSelectedIssueId: (id: string | null) => void
  /**
   * M5 keyboard navigation: move the keyboard cursor to the given
   * row id. No-op when the value is unchanged. Always a UI-only
   * mutation — never affects `selectedIssueId` or the open drawer.
   */
  setSelectedRowId: (id: string | null) => void
  /**
   * Show issue `id` in the detail. Also moves the keyboard cursor to
   * it (Work-01: the detail follows the cursor and the other way
   * round), so the list highlights the open issue.
   */
  openIssue: (id: string) => void
  closeIssue: () => void
  /** Ctrl+.: close the detail, or open it on the cursor row or the last issue. */
  toggleDetail: () => void
  reset: () => void
  /**
   * Switch to a different Beads workspace in-place. Updates
   * `repoPath`, closes the open detail drawer, drops the old
   * workspace's TanStack Query cache (so list / detail / graph
   * refetch against the new repo). Use `openWorkspace` from
   * `@/lib/workspace-actions` to also record the path in
   * `recent_repos`. No-op when `path` equals the current `repoPath`.
   */
  switchWorkspace: (path: string) => void
}

// Module-level queryClient handle. Set once at app boot via
// `installQueryClient` (see src/main.tsx); used by `switchWorkspace`
// to drop the old workspace's query cache. Kept module-private so
// callers can't mutate it from outside the store.
let queryClient: QueryClient | null = null

/**
 * Wire the TanStack Query singleton into the workspace store so
 * `switchWorkspace` can clear the old workspace's cache. Idempotent
 * — re-calling with the same client is a no-op. MUST be called once
 * during app boot, after `QueryClientProvider` mounts.
 */
export function installQueryClient(client: QueryClient): void {
  queryClient = client
}

/**
 * Read-only access for tests and the `switchWorkspace` action.
 * Returns null when the app hasn't installed a client yet (the
 * store itself never throws on this — `switchWorkspace` simply
 * skips the invalidation step in that case so the store stays
 * usable from isolated tests).
 *
 * @internal
 */
export function getQueryClient(): QueryClient | null {
  return queryClient
}

export const useWorkspaceStore = create<WorkspaceState>()(
  devtools(
    persist(
      (set, get) => ({
        repoPath: null,
        activeView: 'list',
        selectedIssueId: null,
        selectedRowId: null,
        lastIssueId: null,

        setRepoPath: path =>
          set(state =>
            state.repoPath === path
              ? state
              : {
                  repoPath: path,
                  selectedIssueId: null,
                  selectedRowId: null,
                  lastIssueId: null,
                }
          ),
        setActiveView: view => set({ activeView: view }),
        setSelectedIssueId: id => set({ selectedIssueId: id }),
        setSelectedRowId: id =>
          set(state =>
            state.selectedRowId === id ? state : { selectedRowId: id }
          ),
        openIssue: id => set({ selectedIssueId: id, selectedRowId: id }),
        closeIssue: () =>
          set(state => ({
            selectedIssueId: null,
            lastIssueId: state.selectedIssueId ?? state.lastIssueId,
          })),
        toggleDetail: () => {
          const { selectedIssueId, selectedRowId, lastIssueId } = get()
          if (selectedIssueId !== null) {
            get().closeIssue()
            return
          }
          const id = selectedRowId ?? lastIssueId
          if (id !== null) get().openIssue(id)
        },
        reset: () =>
          set({
            repoPath: null,
            activeView: 'list',
            selectedIssueId: null,
            selectedRowId: null,
            lastIssueId: null,
          }),
        switchWorkspace: path => {
          if (path.length === 0) return
          const current = get().repoPath
          if (current === path) return
          // Each workspace's beads list + show caches are keyed
          // on its own path (`['beads', 'list', cwd, filters]` and
          // `['beads', 'show', cwd, id]`), so a switch is naturally
          // isolated by the queryKey — the OLD workspace's
          // component re-renders with a new queryKey and TanStack
          // Query discards it as garbage, the NEW workspace's
          // component renders with its OWN queryKey and finds
          // either a fresh cached list (if it was loaded before
          // — instant render) or runs the queryFn (cold bd
          // subprocess, ~1-2s on Dolt). The previous implementation
          // called `removeQueries({ queryKey: ['beads'] })` which
          // wiped every workspace's cache, forcing a fresh `bd
          // list --json` subprocess on every switch and racing the
          // e2e spec's 10s budget under Dolt cold-start (r9 test
          // 5: 'can switch back to the first fixture and reload'
          // failed with 'Received string: 0 issues' / 'Loading...').
          // Keep `selectedIssueId: null` — the old issue is from
          // a different workspace. Same applies to `selectedRowId`:
          // the keyboard cursor points at a row in the previous
          // workspace's list, which is no longer rendered.
          set({
            repoPath: path,
            selectedIssueId: null,
            selectedRowId: null,
            lastIssueId: null,
          })
          // Keep the data of the last few workspaces, not all of
          // them (`workspace-cache`).
          if (queryClient !== null) {
            touchWorkspace(queryClient, path, { previous: current })
          }
        },
      }),
      {
        name: 'collier-workspace',
        version: 1,
        // We intentionally persist only the repo path; view + selection
        // are runtime concerns that should reset on launch.
        partialize: state => ({ repoPath: state.repoPath }),
      }
    ),
    { name: 'workspace-store' }
  )
)
