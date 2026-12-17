/**
 * useFacets / useLabelFacets / useAssigneeFacets — labels, assignees
 * and status counts of a workspace, counted in Rust (Collier-Native-01
 * E05). The watcher keeps them incrementally and sends them with its
 * batches (written into `['beads', 'facets', cwd]` by
 * `useBeadsRealtimeSync`); `bd_facets` serves the first read from the
 * watcher's snapshot. The UI holds no counter of its own: it only
 * sorts for the user's locale.
 */
import { hashKey, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import type { AssigneeWithCount, Facets, LabelWithCount } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'

export interface FacetState<T> {
  /** The facet rows once the dataset is loaded, otherwise `undefined`. */
  data: T[] | undefined
  isLoading: boolean
  isError: boolean
  error: unknown
}

export const facetsKey = (cwd: string | null) => ['beads', 'facets', cwd]

export function useFacets(cwd: string | null) {
  return useQuery({
    queryKey: facetsKey(cwd),
    queryFn: async () => {
      if (cwd === null) throw new Error('useFacets: cwd is null')
      const result = await commands.bdFacets(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    enabled: cwd !== null,
  })
}

/** Facets already in the cache (no fetch), e.g. for the workspace rail. */
export function useCachedFacets(cwd: string): Facets | undefined {
  const queryClient = useQueryClient()
  const queryKey = facetsKey(cwd)
  const queryHash = hashKey(queryKey)
  return useSyncExternalStore(
    onChange =>
      queryClient.getQueryCache().subscribe(event => {
        if (event.query.queryHash === queryHash) onChange()
      }),
    () => queryClient.getQueryData<Facets>(queryKey)
  )
}

function useSorted<T>(
  cwd: string | null,
  pick: (facets: Facets) => T[],
  name: (row: T) => string
): FacetState<T> {
  const query = useFacets(cwd)
  const rows = query.data === undefined ? undefined : pick(query.data)
  // Sorting for the locale is the UI's part; the React Compiler
  // memoizes it on `rows`, which keeps its reference while the
  // counts stay the same.
  const data =
    rows === undefined
      ? undefined
      : [...rows].sort((a, b) => name(a).localeCompare(name(b)))
  return {
    data,
    isLoading: query.isLoading,
    isError: query.error != null,
    error: query.error,
  }
}

export function useLabelFacets(cwd: string | null): FacetState<LabelWithCount> {
  return useSorted(
    cwd,
    facets => facets.labels,
    row => row.label
  )
}

export function useAssigneeFacets(
  cwd: string | null
): FacetState<AssigneeWithCount> {
  return useSorted(
    cwd,
    facets => facets.assignees,
    row => row.assignee
  )
}
