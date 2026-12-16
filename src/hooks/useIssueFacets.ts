/**
 * useLabelFacets / useAssigneeFacets — labels and assignees of the
 * active workspace, derived from the shared issue dataset
 * (`useBeadList`). No extra `bd` call: the facets follow the list
 * cache, including the watcher's in-place patches.
 */
import { useMemo } from 'react'
import type { AssigneeWithCount, LabelWithCount } from '@/lib/bindings'
import { assigneeFacets, labelFacets } from '@/lib/issue-facets'
import { useBeadList } from './useBeadList'

export interface FacetState<T> {
  /** The facet rows once the dataset is loaded, otherwise `undefined`. */
  data: T[] | undefined
  isLoading: boolean
  isError: boolean
  error: unknown
}

export function useLabelFacets(cwd: string | null): FacetState<LabelWithCount> {
  const list = useBeadList(cwd)
  const data = useMemo(
    () => (list.data ? labelFacets(list.data) : undefined),
    [list.data]
  )
  return {
    data,
    isLoading: list.isLoading,
    isError: list.error != null,
    error: list.error,
  }
}

export function useAssigneeFacets(
  cwd: string | null
): FacetState<AssigneeWithCount> {
  const list = useBeadList(cwd)
  const data = useMemo(
    () => (list.data ? assigneeFacets(list.data) : undefined),
    [list.data]
  )
  return {
    data,
    isLoading: list.isLoading,
    isError: list.error != null,
    error: list.error,
  }
}
