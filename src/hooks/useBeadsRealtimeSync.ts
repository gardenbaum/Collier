/**
 * useBeadsRealtimeSync — targeted per-issue cache patches.
 *
 * Subscribes to the per-issue events emitted by the Rust watcher
 * (`src-tauri/src/beads/watcher.rs`) and patches the matching
 * TanStack Query cache entries in-place, so external mutations
 * (`bd update …` from a sibling shell, an editor save that
 * rewrites `.beads/issues.jsonl`, a sync hook) flow into the
 * active view in ≤ ~1 s **without** invalidating every beads
 * query.
 *
 * Events consumed:
 *   - `beads-data-reset`     — the watcher's baseline read (sent
 *                              once per attach); written into the
 *                              list caches, see `applyBaseline`
 *   - `beads-issue-created`  — append the new issue to the
 *                              unfiltered list caches
 *   - `beads-issue-updated`  — replace the matching issue in the
 *                              unfiltered list caches
 *   - `beads-issue-deleted`  — remove the issue from every cached
 *                              list variant + drop its show cache
 *   - `beads-store-changed`  — a write the issue list doesn't show
 *                              (a gate, a comment edit); only the
 *                              dependent views below refetch
 *
 * Created/updated/deleted events are also recorded in the activity
 * feed (`src/store/activity-store.ts`), diffed against the watcher's
 * own previous version of the issue (seeded by `beads-data-reset`).
 * Not against the list cache: Collier's optimistic updates write the
 * cache before the watcher sees the change, which would hide it.
 *
 * Every event also marks the workspace's other `['beads', …]`
 * queries stale (gates, graph, ready/blocked, …), because they
 * derive from the same store but can't be patched from one issue
 * payload; see `flushDependentViews`. That includes the filtered
 * list variants (whether the issue still matches a filter is bd's
 * call) and the detail (`show`) cache of every changed issue,
 * because the watcher's `bd list` payload lacks what `bd show`
 * adds (e.g. dependencies).
 *
 * Sibling to `useBeadsInvalidation` and mounted alongside it
 * inside `MainWindowContent` so every view / drawer benefits
 * without each one re-subscribing.
 */
import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { listen } from '@tauri-apps/api/event'
import type { Issue } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { activityForDelete, activityForUpsert } from '@/lib/activity'
import { useActivityStore } from '@/store/activity-store'
import { measureUntilVisible } from '@/lib/visible-latency'
import { useWorkspaceStore } from '@/store/workspace-store'

interface BeadsIssuePayload {
  repo_path: string
  issue: Issue
}

interface BeadsIssueDeletedPayload {
  repo_path: string
  issue_id: string
}

interface BeadsDataResetPayload {
  repo_path: string
  issues: Issue[]
}

interface BeadsStoreChangedPayload {
  repo_path: string
}

/**
 * One watcher read emits one event per changed issue. The dependent
 * views are invalidated once per burst, this long after its first
 * event, so a bulk change costs one refetch per mounted view
 * instead of one per issue.
 */
export const DEPENDENT_VIEWS_DELAY_MS = 100

/**
 * True for a list query without filters, i.e. one that holds exactly
 * what the watcher reads (`bd list --all`). Unset filter dimensions
 * stay `undefined` in the key (see `IssueListView`).
 */
function isUnfilteredList(queryKey: readonly unknown[]): boolean {
  const filters = queryKey[3]
  return (
    typeof filters === 'object' &&
    filters !== null &&
    Object.values(filters).every(value => value === undefined)
  )
}

/** The issue as the unfiltered list caches hold it right now. */
function cachedIssue(
  queryClient: QueryClient,
  cwd: string,
  issueId: string
): Issue | undefined {
  const lists = queryClient.getQueriesData<Issue[]>({
    queryKey: ['beads', 'list', cwd],
    predicate: query => isUnfilteredList(query.queryKey),
  })
  for (const [, issues] of lists) {
    const hit = issues?.find(issue => issue.id === issueId)
    if (hit !== undefined) return hit
  }
  return undefined
}

/**
 * The watcher's last version of each issue per workspace, the base
 * for the activity diff. Falls back to the list cache for a workspace
 * whose baseline this hook has not seen.
 */
type Shadow = Map<string, Map<string, Issue>>

function previousIssue(
  shadow: Shadow,
  queryClient: QueryClient,
  cwd: string,
  issueId: string
): Issue | undefined {
  const known = shadow.get(cwd)
  if (known !== undefined) return known.get(issueId)
  return cachedIssue(queryClient, cwd, issueId)
}

function recordUpsert(
  shadow: Shadow,
  queryClient: QueryClient,
  cwd: string,
  issue: Issue,
  wasCreated: boolean
): void {
  const prev = previousIssue(shadow, queryClient, cwd, issue.id)
  shadow.get(cwd)?.set(issue.id, issue)
  const entry = activityForUpsert(prev, issue, Date.now(), wasCreated)
  if (entry !== null) useActivityStore.getState().record(cwd, entry)
}

function recordDelete(
  shadow: Shadow,
  queryClient: QueryClient,
  cwd: string,
  issueId: string
): void {
  const prev = previousIssue(shadow, queryClient, cwd, issueId)
  shadow.get(cwd)?.delete(issueId)
  useActivityStore
    .getState()
    .record(cwd, activityForDelete(issueId, prev, Date.now()))
}

/**
 * Write the watcher's baseline read into the caches. The Rust side
 * diffs every later read against exactly this list, so a change the
 * caches lack now would never arrive as a targeted event
 * (Collier-dc0). Unfiltered list variants take it verbatim; filtered
 * variants and issue details refetch, because filter membership and
 * detail-only fields can't be derived from it.
 */
async function applyBaseline(
  queryClient: QueryClient,
  cwd: string,
  issues: Issue[]
): Promise<void> {
  const unfiltered = {
    queryKey: ['beads', 'list', cwd],
    predicate: (query: { queryKey: readonly unknown[] }) =>
      isUnfilteredList(query.queryKey),
  }
  // A list fetch still in flight may have read before the baseline;
  // its result must not overwrite it.
  await queryClient.cancelQueries(unfiltered)
  queryClient.setQueriesData<Issue[]>(unfiltered, issues)
  void queryClient.invalidateQueries({
    queryKey: ['beads', 'list', cwd],
    predicate: query => !isUnfilteredList(query.queryKey),
  })
  void queryClient.invalidateQueries({ queryKey: ['beads', 'show', cwd] })
}

/**
 * Patch the matching issue into every unfiltered list variant for
 * `cwd`. Used for both `created` and `updated`:
 *
 *   - If the issue ID is already in the cached list, replace
 *     the matching row (handles the case where the watcher
 *     re-sends `created` for an already-known ID, e.g. after
 *     a snapshot reset).
 *   - If the issue ID is NOT in the cached list, append it
 *     (the `created` case).
 *
 * Filtered lists and the issue's `show` cache are left alone here;
 * `flushDependentViews` refetches them, because a changed issue may
 * leave or enter a filter and the list payload is not a full detail.
 */
function patchIssueIntoLists(
  queryClient: QueryClient,
  cwd: string,
  issue: Issue
): void {
  queryClient.setQueriesData<Issue[]>(
    {
      queryKey: ['beads', 'list', cwd],
      predicate: query => isUnfilteredList(query.queryKey),
    },
    prev => {
      if (!prev) return prev
      const idx = prev.findIndex(i => i.id === issue.id)
      if (idx === -1) {
        return [...prev, issue]
      }
      const next = prev.slice()
      next[idx] = issue
      return next
    }
  )
  refetchStaleInFlightLists(queryClient, cwd)
}

/**
 * A list fetch that started before the watcher's read would land
 * after the patch and silently undo it. Cancel such fetches (the
 * cancel restores the patched data, since a manual cache write
 * becomes the revert point) and mark them stale, so mounted views
 * refetch data at least as new as the patch. Idle lists are left
 * alone.
 */
function refetchStaleInFlightLists(
  queryClient: QueryClient,
  cwd: string
): void {
  const inFlight = queryClient.getQueryCache().findAll({
    queryKey: ['beads', 'list', cwd],
    predicate: query => query.state.fetchStatus === 'fetching',
  })
  for (const query of inFlight) {
    void query.cancel({ revert: true }).then(() =>
      queryClient.invalidateQueries({
        queryKey: query.queryKey,
        exact: true,
      })
    )
  }
}

/**
 * Remove the matching issue from every cached list variant for
 * `cwd` and drop its dedicated `['beads', 'show', cwd, id]`
 * cache entry so a re-mount refetches from disk.
 */
function removeIssueFromCaches(
  queryClient: QueryClient,
  cwd: string,
  issueId: string
): void {
  queryClient.setQueriesData<Issue[]>(
    { queryKey: ['beads', 'list', cwd] },
    prev => (prev ? prev.filter(i => i.id !== issueId) : prev)
  )
  refetchStaleInFlightLists(queryClient, cwd)
  queryClient.removeQueries({ queryKey: ['beads', 'show', cwd, issueId] })
}

export function useBeadsRealtimeSync(): void {
  const queryClient = useQueryClient()

  useEffect(() => {
    let isMounted = true
    const unlistenFns: (() => void)[] = []
    const shadow: Shadow = new Map()

    // Dependent views: every `['beads', kind, cwd, …]` query except
    // the unfiltered lists the events patch in place, i.e. filtered
    // lists, gates, graph, ready, blocked, depList, depTree, search, swarms, sync-status, worktrees, statuses,
    // comments and history (epics and the status overview read the
    // list cache), plus the `show` cache of each changed issue.
    // The refetch is silent (no toast, see `useBeadsInvalidation`);
    // only mounted views refetch, the rest on their next mount.
    const staleRepos = new Map<string, Set<string>>()
    let flushScheduled = false
    const flushDependentViews = (): void => {
      flushScheduled = false
      if (!isMounted) return
      for (const [cwd, changedIds] of staleRepos) {
        void queryClient.invalidateQueries({
          queryKey: ['beads'],
          predicate: ({ queryKey }) => {
            const [, kind, repo, detail] = queryKey
            if (repo !== cwd) return false
            if (kind === 'list') return !isUnfilteredList(queryKey)
            if (kind === 'show') return changedIds.has(detail as string)
            return true
          },
        })
      }
      staleRepos.clear()
    }
    const invalidateDependentViews = (cwd: string, issueId?: string): void => {
      const changedIds = staleRepos.get(cwd) ?? new Set<string>()
      if (issueId !== undefined) changedIds.add(issueId)
      staleRepos.set(cwd, changedIds)
      if (!flushScheduled) {
        flushScheduled = true
        setTimeout(flushDependentViews, DEPENDENT_VIEWS_DELAY_MS)
      }
    }

    const setupListener = async <T>(
      eventName: string,
      handler: (payload: T) => void
    ): Promise<void> => {
      try {
        const unlisten = await listen<T>(eventName, evt => handler(evt.payload))
        if (!isMounted) {
          unlisten()
        } else {
          unlistenFns.push(unlisten)
        }
      } catch (error) {
        logger.error(`Failed to setup ${eventName} listener`, { error })
      }
    }

    // Filter helper: drop events whose `repo_path` doesn't match
    // the active workspace. Uses `getState()` so the effect
    // doesn't have to re-subscribe on repo changes.
    const activeRepoPath = (): string | null =>
      useWorkspaceStore.getState().repoPath

    // ponytail: E2E diagnostic counters under `import.meta.env.VITE_E2E` —
    // see `src/main.tsx` for the gate. Counters track every event
    // the React side processes (or drops on a repo_path mismatch)
    // so a future E2E timeout points at the layer that lost the
    // event without needing to attach a debugger.
    //
    // Returns the bumped counter (or undefined if the diag surface
    // isn't exposed — production builds). The `bump` helper avoids
    // `no-unused-expressions` and `no-non-null-assertion` rules by
    // keeping the conditional inline.
    const bump = (key: string): void => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = (globalThis as any).__collierDiag__ as
        Record<string, number> | undefined
      if (d !== undefined) {
        d[key] = (d[key] ?? 0) + 1
      }
    }

    void setupListener<BeadsDataResetPayload>('beads-data-reset', payload => {
      bump('dataReset')
      if (payload.repo_path !== activeRepoPath()) {
        bump('droppedRepoMismatch')
        return
      }
      logger.debug('beads-data-reset event received', {
        count: payload.issues.length,
      })
      shadow.set(
        payload.repo_path,
        new Map(payload.issues.map(issue => [issue.id, issue]))
      )
      void applyBaseline(queryClient, payload.repo_path, payload.issues)
      invalidateDependentViews(payload.repo_path)
    })

    // -- beads-issue-created --
    void setupListener<BeadsIssuePayload>('beads-issue-created', payload => {
      bump('issueCreated')
      if (payload.repo_path !== activeRepoPath()) {
        bump('droppedRepoMismatch')
        return
      }
      measureUntilVisible()
      recordUpsert(shadow, queryClient, payload.repo_path, payload.issue, true)
      patchIssueIntoLists(queryClient, payload.repo_path, payload.issue)
      invalidateDependentViews(payload.repo_path, payload.issue.id)
    })

    // -- beads-issue-updated --
    void setupListener<BeadsIssuePayload>('beads-issue-updated', payload => {
      bump('issueUpdated')
      if (payload.repo_path !== activeRepoPath()) {
        bump('droppedRepoMismatch')
        return
      }
      logger.debug('beads-issue-updated', { id: payload.issue.id })
      measureUntilVisible()
      recordUpsert(shadow, queryClient, payload.repo_path, payload.issue, false)
      patchIssueIntoLists(queryClient, payload.repo_path, payload.issue)
      invalidateDependentViews(payload.repo_path, payload.issue.id)
    })

    // -- beads-issue-deleted --
    void setupListener<BeadsIssueDeletedPayload>(
      'beads-issue-deleted',
      payload => {
        bump('issueDeleted')
        if (payload.repo_path !== activeRepoPath()) {
          bump('droppedRepoMismatch')
          return
        }
        logger.debug('beads-issue-deleted', { id: payload.issue_id })
        measureUntilVisible()
        recordDelete(shadow, queryClient, payload.repo_path, payload.issue_id)
        removeIssueFromCaches(queryClient, payload.repo_path, payload.issue_id)
        invalidateDependentViews(payload.repo_path)
      }
    )

    void setupListener<BeadsStoreChangedPayload>(
      'beads-store-changed',
      payload => {
        bump('storeChanged')
        if (payload.repo_path !== activeRepoPath()) {
          bump('droppedRepoMismatch')
          return
        }
        invalidateDependentViews(payload.repo_path)
      }
    )

    return () => {
      isMounted = false
      for (const unlisten of unlistenFns) {
        unlisten()
      }
    }
  }, [queryClient])
}
