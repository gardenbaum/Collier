/**
 * Saved views — named filter + sort combinations per workspace.
 *
 * A saved view captures the issue list's filter selection
 * (`useIssueFilterStore`) and column sort (`useIssueSortStore`)
 * under a name the user picks. Applying it restores both and shows
 * the list. Views are stored per repository path in localStorage
 * (`collier-saved-views`), so each workspace keeps its own set.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import type { SortState } from '@/lib/issue-sort'
import type { IssueFilter } from './issue-filter-store'

export interface SavedView {
  id: string
  name: string
  filter: IssueFilter
  sort: SortState | null
}

interface SavedViewsState {
  byRepo: Record<string, SavedView[]>
  /** Add a view for `repo`; a view with the same name is replaced. */
  saveView: (
    repo: string,
    name: string,
    filter: IssueFilter,
    sort: SortState | null
  ) => SavedView
  deleteView: (repo: string, id: string) => void
}

const newId = (): string =>
  `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

export const useSavedViewsStore = create<SavedViewsState>()(
  devtools(
    persist(
      set => ({
        byRepo: {},
        saveView: (repo, name, filter, sort) => {
          const view: SavedView = { id: newId(), name, filter, sort }
          set(
            state => {
              const rest = (state.byRepo[repo] ?? []).filter(
                v => v.name !== name
              )
              return { byRepo: { ...state.byRepo, [repo]: [...rest, view] } }
            },
            false,
            'saveView'
          )
          return view
        },
        deleteView: (repo, id) =>
          set(
            state => ({
              byRepo: {
                ...state.byRepo,
                [repo]: (state.byRepo[repo] ?? []).filter(v => v.id !== id),
              },
            }),
            false,
            'deleteView'
          ),
      }),
      { name: 'collier-saved-views', version: 1 }
    ),
    { name: 'saved-views-store' }
  )
)

const NO_VIEWS: SavedView[] = []

/** Saved views of `repo` (stable empty array when there are none). */
export function useSavedViews(repo: string | null): SavedView[] {
  return useSavedViewsStore(s =>
    repo === null ? NO_VIEWS : (s.byRepo[repo] ?? NO_VIEWS)
  )
}
