/**
 * useBeadsRealtimeSync — applies the Rust watcher's batches to the
 * TanStack Query cache (wave Collier-Native-01, epic B).
 *
 * The watcher (`src-tauri/src/beads/watcher/`) diffs every read
 * against its own snapshot and sends one `beads-watcher-batch` event
 * per reconciliation: a `baseline` (the whole list), a `delta`
 * (upserts and deletions) or a `store` batch (a write the list doesn't
 * show, e.g. a gate or a comment edit). Each batch carries its
 * session and revision, the activity entries Rust computed and the
 * kinds of data it touched. This hook:
 *
 *   - hands every batch to `lib/watcher-sync`, which applies the
 *     batches of a workspace in order, once, and one at a time: old
 *     sessions and replays are ignored, and a gap or a failed write
 *     asks Rust to resend its snapshot (`watcherResync`, no bd call);
 *   - writes each batch into the unfiltered list caches in one pass,
 *     keeping the object of every untouched row;
 *   - holds back rows of issues with an edit in flight
 *     (`issue-revisions`, B05) and confirms them once the edit settles;
 *   - records the batch's activity in the feed;
 *   - marks only the views stale that the batch's categories touch
 *     (B06), once per burst.
 *
 * Mounted once in `MainWindowContent`, next to `useBeadsInvalidation`.
 */
import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { listen } from '@tauri-apps/api/event'
import type { ChangeCategories, WatcherBatch } from '@/lib/bindings'
import { commands, type IssueRow } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { activityFromRecord } from '@/lib/activity'
import { useActivityStore } from '@/store/activity-store'
import { measureBatchStages } from '@/lib/batch-stages'
import { measureUntilVisible } from '@/lib/visible-latency'
import { useWorkspaceStore } from '@/store/workspace-store'
import {
  applyBaseline,
  applyRows,
  isStaleAfter,
  isUnfilteredList,
  mergeCategories,
  NO_CHANGES,
  WATCHER_BATCH_EVENT,
} from '@/lib/watcher-batch'
import {
  appliedPosition,
  receiveBatch,
  resetWatcherSyncForTests,
} from '@/lib/watcher-sync'
import { deferRow, hasWriteInFlight, markDeleted } from '@/lib/issue-revisions'

/**
 * Dependent views are invalidated this long after the first batch of
 * a burst, so a burst costs one refetch per mounted view.
 */
export const DEPENDENT_VIEWS_DELAY_MS = 100

/** @internal Test helper: forget every applied batch. */
export function resetWatcherPositionsForTests(): void {
  resetWatcherSyncForTests()
}

/** Ask Rust to send `cwd`'s snapshot again as a baseline. */
export function resyncWatcher(cwd: string): Promise<unknown> {
  return commands.watcherResync(cwd).catch((error: unknown) => {
    logger.warn('watcher resync failed', { error })
  })
}

const unfilteredLists = (cwd: string) => ({
  queryKey: ['beads', 'list', cwd],
  predicate: (query: { queryKey: readonly unknown[] }) =>
    isUnfilteredList(query.queryKey),
})

/**
 * A list fetch that started before the batch would land after it and
 * undo it. Cancel such fetches (the cancel restores the patched data)
 * and mark them stale, so mounted views refetch at least as new data.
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
    void query
      .cancel({ revert: true })
      .then(() =>
        queryClient.invalidateQueries({ queryKey: query.queryKey, exact: true })
      )
  }
}

/**
 * Write a batch into the list caches. Returns the ids whose rows
 * changed (for the detail and comment views).
 */
async function applyToCaches(
  queryClient: QueryClient,
  batch: WatcherBatch
): Promise<Set<string>> {
  const cwd = batch.repoPath
  const changed = new Set<string>()
  // Facets are counted in Rust and travel with the batch (E05).
  if (batch.facets != null) {
    // A bd_facets read still in flight counted an older state; it
    // must not overwrite the batch (later batches may carry none).
    await queryClient.cancelQueries({
      queryKey: ['beads', 'facets', cwd],
      exact: true,
    })
    queryClient.setQueryData(['beads', 'facets', cwd], batch.facets)
  }
  if (batch.kind === 'baseline') {
    for (const row of batch.upserts) {
      if (hasWriteInFlight(cwd, row.id)) deferRow(cwd, row.id)
    }
    // A list fetch still in flight may have read before the
    // baseline; its result must not overwrite it.
    await queryClient.cancelQueries(unfilteredLists(cwd))
    queryClient.setQueriesData<IssueRow[]>(unfilteredLists(cwd), prev =>
      applyBaseline(prev, batch.upserts, id => hasWriteInFlight(cwd, id))
    )
    return changed
  }
  if (batch.kind === 'store') return changed

  const upserts = new Map<string, IssueRow>()
  for (const row of batch.upserts) {
    changed.add(row.id)
    if (hasWriteInFlight(cwd, row.id)) {
      deferRow(cwd, row.id)
    } else {
      upserts.set(row.id, row)
    }
  }
  const deleted = new Set(batch.deleted)
  for (const id of deleted) {
    changed.add(id)
    markDeleted(cwd, id)
  }
  queryClient.setQueriesData<IssueRow[]>(unfilteredLists(cwd), prev =>
    prev === undefined ? prev : applyRows(prev, upserts, deleted, batch.order)
  )
  if (deleted.size > 0) {
    // Filtered variants refetch, but a deleted row must vanish now.
    queryClient.setQueriesData<IssueRow[]>(
      {
        queryKey: ['beads', 'list', cwd],
        predicate: query => !isUnfilteredList(query.queryKey),
      },
      prev => prev?.filter(row => !deleted.has(row.id))
    )
    for (const id of deleted) {
      queryClient.removeQueries({ queryKey: ['beads', 'show', cwd, id] })
    }
  }
  refetchStaleInFlightLists(queryClient, cwd)
  return changed
}

/**
 * After the last edit of `ids` settled with a held-back watcher row
 * (or an unclear outcome), take the rows from a watcher read that
 * started after the edit. Returns false when no watcher could
 * confirm them; the caller then falls back to a refetch.
 */
export async function confirmIssues(
  queryClient: QueryClient,
  cwd: string,
  ids: string[]
): Promise<boolean> {
  const result = await Promise.resolve()
    .then(() => commands.watcherConfirm(cwd, ids))
    .catch((error: unknown) => ({ status: 'error' as const, error }))
  if (result.status === 'error') {
    logger.debug('watcher confirm unavailable', { error: result.error })
    return false
  }
  const { session, revision, issues } = result.data
  const last = appliedPosition(cwd)
  // A newer batch already carried these rows, or the watcher
  // restarted and its baseline is on the way.
  if (
    last !== undefined &&
    (last.session !== session || last.revision > revision)
  ) {
    return true
  }
  const upserts = new Map<string, IssueRow>()
  const deleted = new Set<string>()
  ids.forEach((id, index) => {
    // A newer edit of this issue started while the read ran: the row
    // may predate it. Hold it back; that edit confirms on its settle.
    if (hasWriteInFlight(cwd, id)) {
      deferRow(cwd, id)
      return
    }
    const row = issues[index]
    if (row === null || row === undefined) deleted.add(id)
    else upserts.set(id, row)
  })
  // Only rows that are cached already: a confirmation is no creation.
  queryClient.setQueriesData<IssueRow[]>(unfilteredLists(cwd), prev => {
    if (prev === undefined) return prev
    const known = new Map(
      [...upserts].filter(([id]) => prev.some(row => row.id === id))
    )
    return applyRows(prev, known, deleted)
  })
  for (const id of deleted) {
    queryClient.removeQueries({ queryKey: ['beads', 'show', cwd, id] })
  }
  return true
}

export function useBeadsRealtimeSync(): void {
  const queryClient = useQueryClient()

  useEffect(() => {
    let isMounted = true
    let unlisten: (() => void) | undefined

    // Dependent views, collected per workspace over a burst.
    const stale = new Map<
      string,
      { categories: ChangeCategories; ids: Set<string> }
    >()
    let flushScheduled = false
    const flushDependentViews = (): void => {
      flushScheduled = false
      if (!isMounted) return
      for (const [cwd, { categories, ids }] of stale) {
        void queryClient.invalidateQueries({
          queryKey: ['beads'],
          predicate: ({ queryKey }) =>
            isStaleAfter(queryKey, cwd, categories, ids),
        })
      }
      stale.clear()
    }
    const scheduleDependentViews = (
      cwd: string,
      categories: ChangeCategories,
      ids: Set<string>
    ): void => {
      const entry = stale.get(cwd) ?? { categories: NO_CHANGES, ids: new Set() }
      entry.categories = mergeCategories(entry.categories, categories)
      for (const id of ids) entry.ids.add(id)
      stale.set(cwd, entry)
      if (!flushScheduled) {
        flushScheduled = true
        setTimeout(flushDependentViews, DEPENDENT_VIEWS_DELAY_MS)
      }
    }

    // E2E diagnostic counters (see `src/main.tsx`): which layer lost
    // a change. Absent in production builds.
    const bump = (key: string, by = 1): void => {
      const d = (globalThis as { __collierDiag__?: Record<string, number> })
        .__collierDiag__
      if (d !== undefined && by > 0) d[key] = (d[key] ?? 0) + by
    }

    const apply = async (
      batch: WatcherBatch,
      receivedAt: number,
      receivedWall: number
    ) => {
      const cwd = batch.repoPath
      if (batch.kind === 'baseline') bump('dataReset')
      if (batch.kind === 'store') bump('storeChanged')
      if (batch.kind === 'delta') {
        bump('issueCreated', batch.created.length)
        bump('issueUpdated', batch.upserts.length - batch.created.length)
        bump('issueDeleted', batch.deleted.length)
      }
      const at = Date.now()
      useActivityStore.getState().recordMany(
        cwd,
        batch.activity.map(record => activityFromRecord(record, at))
      )
      const ids = await applyToCaches(queryClient, batch)
      if (batch.kind !== 'baseline' || batch.activity.length > 0) {
        measureUntilVisible(undefined, undefined, receivedAt)
      }
      measureBatchStages(batch.timing, receivedWall)
      scheduleDependentViews(cwd, batch.categories, ids)
    }

    const onBatch = (batch: WatcherBatch): void => {
      bump('batches')
      const cwd = batch.repoPath
      if (cwd !== useWorkspaceStore.getState().repoPath) {
        bump('droppedRepoMismatch')
        return
      }
      const receivedAt = performance.now()
      const receivedWall = Date.now()
      void receiveBatch(batch, {
        apply: next => apply(next, receivedAt, receivedWall),
        resync: target => {
          bump('resync')
          return resyncWatcher(target)
        },
        onOutcome: (outcome, dropped, error) => {
          if (outcome === 'stale') bump('droppedStale')
          if (outcome === 'gap') {
            logger.debug('watcher batch gap, resyncing', {
              last: appliedPosition(cwd),
              session: dropped.session,
              revision: dropped.revision,
            })
          }
          if (outcome === 'failed') {
            logger.warn('watcher batch not applied, resyncing', { error })
          }
        },
      })
    }

    listen<WatcherBatch>(WATCHER_BATCH_EVENT, event => onBatch(event.payload))
      .then(fn => {
        if (isMounted) unlisten = fn
        else fn()
      })
      .catch((error: unknown) =>
        logger.error(`Failed to setup ${WATCHER_BATCH_EVENT} listener`, {
          error,
        })
      )

    return () => {
      isMounted = false
      unlisten?.()
    }
  }, [queryClient])
}
