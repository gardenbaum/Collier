/**
 * Saved views — named filter + sort combinations per workspace.
 *
 * A saved view captures the issue list's filter selection
 * (`useIssueFilterStore`), column sort (`useIssueSortStore`) and
 * table layout (`useIssueTableStore`: columns, widths, density,
 * grouping) under a name the user picks. Applying it restores them
 * and shows the list; views saved before the table layout existed
 * leave the current layout alone. Views are stored per repository path in localStorage
 * (`collier-saved-views`), so each workspace keeps its own set.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import type { SortState } from '@/lib/issue-sort'
import type { TableConfig } from '@/lib/table-columns'
import { migrateStoredFilter, type IssueFilter } from './issue-filter-store'

export interface SavedView {
  id: string
  name: string
  filter: IssueFilter
  sort: SortState | null
  table?: TableConfig
}

interface SavedViewsState {
  byRepo: Record<string, SavedView[]>
  /** Add a view for `repo`; a view with the same name is replaced. */
  saveView: (
    repo: string,
    name: string,
    filter: IssueFilter,
    sort: SortState | null,
    table?: TableConfig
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
        saveView: (repo, name, filter, sort, table) => {
          const view: SavedView = { id: newId(), name, filter, sort }
          if (table !== undefined) view.table = table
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
      {
        name: 'collier-saved-views',
        version: 2,
        // v1 → v2: filter priorities were stored as "P0".."P4".
        migrate: (persistedState: unknown) => {
          const obj = persistedState as
            Partial<Pick<SavedViewsState, 'byRepo'>> | undefined
          return {
            byRepo: Object.fromEntries(
              Object.entries(obj?.byRepo ?? {}).map(([repo, views]) => [
                repo,
                views.map(v => ({
                  ...v,
                  filter: migrateStoredFilter(v.filter),
                })),
              ])
            ),
          }
        },
      }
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
