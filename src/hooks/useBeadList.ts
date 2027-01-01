/**
 * useBeadList — the full issue list of a workspace.
 *
 * The rows live in the workspace rows store (`lib/workspace-rows`),
 * which the watcher sync writes batch by batch. This hook reads them
 * and makes sure they get loaded once:
 *
 *   - `data`: the rows in bd's order once loaded, otherwise
 *     `undefined`. The array keeps its identity until the next change.
 *   - `isLoading`: true until the first rows arrive.
 *   - `isError` / `error`: the failed load.
 *
 * The loader is one query per workspace (`rowsLoaderKey`). Its data
 * is only a marker. When it runs it makes the store current:
 *
 *   - A workspace the watcher already feeds is asked for one more
 *     read (`watcherRefresh`); any change arrives as a batch.
 *   - Otherwise it calls `bd_list` (Rust answers from the watcher's
 *     snapshot when it has one) and hands the rows to the sync module
 *     as a seed. A batch that arrived meanwhile wins over the seed.
 *
 * So the many `invalidateQueries({ queryKey: ['beads'] })` calls after
 * a write cost one watcher read request with a watcher, and reload the
 * list without one. Batches never mark the loader stale
 * (`isStaleAfter`).
 *
 * This is the workspace's one issue dataset: `IssueListView` filters
 * and sorts it locally, and the epic tree, the status overview and
 * the agent views read the same rows.
 */
import { useQuery } from '@tanstack/react-query'
import { commands, type IssueRow } from '@/lib/tauri-bindings'
import { rowsLoaderKey, rowsMark, useWorkspaceRows } from '@/lib/workspace-rows'
import { seedWorkspace } from '@/lib/watcher-sync'

/**
 * Return shape of [`useBeadList`]. No fallback values: each view
 * renders its own skeleton / empty / error state.
 */
export interface BeadListState {
  /** Full issue list — `undefined` until the first rows arrive. */
  data: IssueRow[] | undefined
  /** True until the first rows arrive (or the load fails). */
  isLoading: boolean
  /** True when the last load failed. */
  isError: boolean
  /** Typed error from a failed load, or null. */
  error: unknown
  /** The rows come from the start cache and wait for the first real
   *  read: when they were saved (ISO time), else `null`. */
  cachedAt: string | null
  /** Reads the rows again, e.g. from «Try again» after a failure. */
  refetch: () => Promise<unknown>
  /** True while a read of the rows runs. */
  isFetching: boolean
}

/**
 * Make the rows of `cwd` current (the loader's query function).
 * Exported for tests.
 */
export async function loadWorkspaceRows(cwd: string | null): Promise<number> {
  // `enabled` below gates the query; the throw keeps the contract
  // obvious in stack traces if the gate ever regresses.
  if (cwd === null) {
    throw new Error('useBeadList: cwd is null')
  }
  const mark = rowsMark(cwd)
  if (mark === 0) {
    // Start cache (Tempo-01 package 4): show the last confirmed rows
    // at once; the read below replaces them.
    const cached = await Promise.resolve()
      .then(() => commands.bdCachedRows(cwd))
      .catch(() => null)
    if (cached !== null && cached.rows.length > 0) {
      seedWorkspace(cwd, cached.rows, mark, cached.savedAt)
    }
  }
  if (mark > 0) {
    const watched = await Promise.resolve()
      .then(() => commands.watcherRefresh(cwd))
      .catch(() => false)
    if (watched) return mark
  }
  const result = await commands.bdList(cwd, {})
  if (result.status === 'error') throw result.error
  seedWorkspace(cwd, result.data, mark)
  return mark
}

/**
 * Read the full bead list for `cwd`. Pass `null` to disable it
 * (before a workspace is selected).
 */
export function useBeadList(cwd: string | null): BeadListState {
  const { rows, loaded, cachedAt } = useWorkspaceRows(cwd)
  const loader = useQuery({
    queryKey: rowsLoaderKey(cwd),
    queryFn: () => loadWorkspaceRows(cwd),
    enabled: cwd !== null,
  })
  return {
    data: loaded ? rows : undefined,
    isLoading: !loaded && loader.isLoading,
    isError: loader.isError,
    error: loader.error,
    cachedAt,
    refetch: loader.refetch,
    isFetching: loader.isFetching,
  }
}
