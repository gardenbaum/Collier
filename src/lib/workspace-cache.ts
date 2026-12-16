/**
 * Bounded workspace cache (Collier wave «Mensch und Agenten im
 * Blick», package 5). TanStack Query keeps every workspace's issue
 * data until `gcTime` runs out; switching through many workspaces
 * would hold all of them in memory meanwhile. Collier keeps the data
 * of the `WORKSPACE_CACHE_LIMIT` most recently used workspaces and
 * drops the rest at once, but never data a mounted view still reads
 * (a query with observers, e.g. in «All projects»).
 */
import type { QueryClient } from '@tanstack/react-query'
import type { Issue } from '@/lib/bindings'

export const WORKSPACE_CACHE_LIMIT = 6

/** Usage order per client, most recent first. */
const usage = new WeakMap<QueryClient, string[]>()

/** Workspace path of a `['beads', kind, cwd, …]` query key. */
function workspaceOf(queryKey: readonly unknown[]): string | null {
  return queryKey[0] === 'beads' && typeof queryKey[2] === 'string'
    ? queryKey[2]
    : null
}

/** Paths with cached beads data, most recently used first. */
export function cachedWorkspaces(client: QueryClient): string[] {
  const paths = new Set<string>()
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
  const evicted = cachedWorkspaces(client).slice(limit)
  for (const old of evicted) {
    client.removeQueries({
      predicate: query =>
        workspaceOf(query.queryKey) === old && query.getObserversCount() === 0,
    })
  }
  return evicted
}

export interface CacheStats {
  queries: number
  workspaces: number
  issuesInMemory: number
}

/** Counts over the TanStack Query cache. */
export function cacheStats(client: QueryClient): CacheStats {
  let issuesInMemory = 0
  const all = client.getQueryCache().getAll()
  for (const query of all) {
    const [root, kind] = query.queryKey
    const data = query.state.data
    if (root === 'beads' && kind === 'list' && Array.isArray(data)) {
      issuesInMemory += (data as Issue[]).length
    }
  }
  return {
    queries: all.length,
    workspaces: cachedWorkspaces(client).length,
    issuesInMemory,
  }
}
