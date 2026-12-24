/**
 * Bounded workspace cache (Collier wave «Mensch und Agenten im
 * Blick», package 5). TanStack Query keeps every workspace's issue
 * data until `gcTime` runs out; switching through many workspaces
 * would hold all of them in memory meanwhile. Collier keeps the data
 * of the `WORKSPACE_CACHE_LIMIT` most recently used workspaces and
 * drops the rest at once, but never data a mounted view still reads
 * (a query with observers, e.g. in «All projects»).
 *
 * The issue rows are not in the query cache but in the rows store
 * (`workspace-rows`). They count as workspace data here and are
 * dropped with the queries of an evicted workspace.
 */
import type { QueryClient } from '@tanstack/react-query'
import { dropWorkspaceRows, workspaceRowsStats } from '@/lib/workspace-rows'

export const WORKSPACE_CACHE_LIMIT = 6

/** Usage order per client, most recent first. */
const usage = new WeakMap<QueryClient, string[]>()

/**
 * Workspace path of a `['beads', kind, cwd, …]` query key. Summaries
 * (`['beads', 'summary', cwd]`, a few counts) are no workspace
 * dataset: they neither count towards the limit nor get pruned.
 */
function workspaceOf(queryKey: readonly unknown[]): string | null {
  return queryKey[0] === 'beads' &&
    queryKey[1] !== 'summary' &&
    typeof queryKey[2] === 'string'
    ? queryKey[2]
    : null
}

/** Paths with cached beads data or rows, most recently used first. */
export function cachedWorkspaces(client: QueryClient): string[] {
  const paths = new Set<string>(workspaceRowsStats().workspaces)
  for (const query of client.getQueryCache().getAll()) {
    const path = workspaceOf(query.queryKey)
    if (path !== null) paths.add(path)
  }
  const recent = usage.get(client) ?? []
  const rank = (path: string) => {
    const i = recent.indexOf(path)
    return i === -1 ? Number.POSITIVE_INFINITY : i
  }
  return [...paths].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

/**
 * Mark `path` as just used and drop the cached data of workspaces
 * beyond the limit. `previous` (the workspace being left) is marked
 * used just before `path`, so both rank ahead of everything else
 * before anything is pruned. Returns the evicted paths.
 */
export function touchWorkspace(
  client: QueryClient,
  path: string,
  options: { previous?: string | null; limit?: number } = {}
): string[] {
  const { previous = null, limit = WORKSPACE_CACHE_LIMIT } = options
  const front =
    previous !== null && previous !== path ? [path, previous] : [path]
  const recent = usage.get(client) ?? []
  usage.set(
    client,
    [...front, ...recent.filter(p => !front.includes(p))].slice(0, 50)
  )
  // The workspace being left now shows a summary; the one it held is
  // from before its last edits.
  if (previous !== null && previous !== path) {
    void client.invalidateQueries({
      queryKey: ['beads', 'summary', previous],
      refetchType: 'none',
    })
  }
  return pruneWorkspaces(client, limit)
}

/**
 * Drop the data of workspaces beyond `limit`, least recently used
 * first, but never data a mounted view still reads. Returns the
 * evicted paths.
 */
export function pruneWorkspaces(
  client: QueryClient,
  limit: number = WORKSPACE_CACHE_LIMIT
): string[] {
  const evicted = cachedWorkspaces(client).slice(limit)
  for (const old of evicted) {
    client.removeQueries({
      predicate: query =>
        workspaceOf(query.queryKey) === old && query.getObserversCount() === 0,
    })
    dropWorkspaceRows(old)
  }
  return evicted
}

/**
 * Apply the limit again whenever a workspace query loses its last
 * observer (Native-01 D03): data that a view protected during a
 * switch (e.g. «All projects») goes once that view is gone, not only
 * at the next switch. Pruning waits for the current task so a view
 * that remounts at once keeps its data. Returns the unsubscribe.
 */
export function installWorkspacePruning(
  client: QueryClient,
  limit: number = WORKSPACE_CACHE_LIMIT
): () => void {
  let scheduled = false
  return client.getQueryCache().subscribe(event => {
    if (event.type !== 'observerRemoved' || scheduled) return
    if (workspaceOf(event.query.queryKey) === null) return
    if (event.query.getObserversCount() > 0) return
    scheduled = true
    setTimeout(() => {
      scheduled = false
      pruneWorkspaces(client, limit)
    }, 0)
  })
}

export interface CacheStats {
  queries: number
  workspaces: number
  /** Rows in the rows store, over all workspaces. */
  issuesInMemory: number
  /** Issues with a write in flight (the batches' `pending` ids). */
  writesPending: number
}

/** Counts over the TanStack Query cache and the rows store. */
export function cacheStats(client: QueryClient): CacheStats {
  const rows = workspaceRowsStats()
  return {
    queries: client.getQueryCache().getAll().length,
    workspaces: cachedWorkspaces(client).length,
    issuesInMemory: rows.rows,
    writesPending: rows.pending,
  }
}
