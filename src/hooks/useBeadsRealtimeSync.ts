/**
 * useBeadsRealtimeSync — applies the Rust watcher's batches to the
 * workspace rows store (`lib/workspace-rows`) and the query cache.
 *
 * The watcher (`src-tauri/src/beads/watcher/`) diffs every read
 * against its own snapshot and sends one `beads-watcher-batch` event
 * per reconciliation: a `baseline` (the whole list), a `delta`
 * (upserts and deletions) or a `store` batch (a write the list doesn't
 * show, e.g. a gate or a comment edit). Rust also sends a delta for
 * every step of an edit: the optimistic row, bd's answer, and the
 * confirmed row again when bd refused the write. Each batch carries
 * its session and revision, the ids with a write in flight, the
 * activity entries Rust computed and the kinds of data it touched.
 * This hook:
 *
 *   - hands every batch to `lib/watcher-sync`, which applies the
 *     batches of a workspace in order, once, and one at a time: old
 *     sessions and replays are ignored, and a gap or a failed write
 *     asks Rust to resend its snapshot (`watcherResync`, no bd call);
 *   - writes each batch into the rows store, the only place list rows
 *     live, and the batch's facets into the query cache;
 *   - records the batch's activity in the feed;
 *   - marks only the views stale that the batch's categories touch
 *     (B06), once per burst. A batch without any category only moves
 *     the view and marks nothing stale.
 *
 * Mounted once in `MainWindowContent`, next to `useBeadsInvalidation`.
 */
import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { listen } from '@tauri-apps/api/event'
import type { ChangeCategories, WatcherBatch } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { activityFromRecord } from '@/lib/activity'
import { useActivityStore } from '@/store/activity-store'
import { measureBatchStages } from '@/lib/batch-stages'
import { measureUntilVisible } from '@/lib/visible-latency'
import { useWorkspaceStore } from '@/store/workspace-store'
import {
  isStaleAfter,
  mergeCategories,
  NO_CHANGES,
  WATCHER_BATCH_EVENT,
} from '@/lib/watcher-batch'
import {
  appliedPosition,
  receiveBatch,
  resetWatcherSyncForTests,
} from '@/lib/watcher-sync'
import { applyBatchToRows, rowsLoaderKey } from '@/lib/workspace-rows'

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

/** True when a batch reports no kind of change: it only moves the
 *  view (an edit's optimistic row, bd's answer, a rollback). */
function isViewOnly(categories: ChangeCategories): boolean {
  return !Object.values(categories).some(Boolean)
}

/**
 * Write a batch into the rows store and the facets. Returns the ids
 * a delta names (for the detail and comment views). Throws when the
 * store can't take the batch; `watcher-sync` then asks for a baseline.
 */
async function applyToCaches(
  queryClient: QueryClient,
  batch: WatcherBatch
): Promise<Set<string>> {
  const cwd = batch.repoPath
  // First, so a batch the store refuses writes nothing at all.
  const named = applyBatchToRows(batch)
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
    // The rows are there now: a first load that failed is settled.
    const loader = rowsLoaderKey(cwd)
    if (queryClient.getQueryState(loader)?.status === 'error') {
      void queryClient.invalidateQueries({ queryKey: loader, exact: true })
    }
  }
  for (const id of batch.deleted) {
    queryClient.removeQueries({ queryKey: ['beads', 'show', cwd, id] })
  }
  return named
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
      const viewOnly = batch.kind === 'delta' && isViewOnly(batch.categories)
      if (viewOnly) {
        bump('viewUpdated', batch.upserts.length)
      } else if (batch.kind === 'delta') {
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
      // A view-only batch changed nothing in bd: no view is stale.
      // The edit that caused it rereads its own detail.
      if (!viewOnly) scheduleDependentViews(cwd, batch.categories, ids)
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
