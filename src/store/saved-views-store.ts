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
import {
  migrateStoredFilter,
  useIssueFilterStore,
  type IssueFilter,
} from './issue-filter-store'
import { useIssueSortStore } from './issue-sort-store'
import { useIssueTableStore } from './issue-table-store'
import { useWorkspaceStore } from './workspace-store'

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
  /** Rename a view; an empty name or one another view has is ignored. */
  renameView: (repo: string, id: string, name: string) => boolean
  /** Move a view one place up (-1) or down (+1) in the list. */
  moveView: (repo: string, id: string, delta: -1 | 1) => void
}

const newId = (): string =>
  `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

export const useSavedViewsStore = create<SavedViewsState>()(
  devtools(
    persist(
      (set, get) => ({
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
        renameView: (repo, id, name) => {
          const trimmed = name.trim()
          const views = get().byRepo[repo] ?? []
          if (trimmed === '') return false
          if (views.some(v => v.id !== id && v.name === trimmed)) return false
          set(
            state => ({
              byRepo: {
                ...state.byRepo,
                [repo]: views.map(v =>
                  v.id === id ? { ...v, name: trimmed } : v
                ),
              },
            }),
            false,
            'renameView'
          )
          return true
        },
        moveView: (repo, id, delta) => {
          const views = [...(get().byRepo[repo] ?? [])]
          const from = views.findIndex(v => v.id === id)
          const to = from + delta
          if (from < 0 || to < 0 || to >= views.length) return
          const [view] = views.splice(from, 1)
          if (view === undefined) return
          views.splice(to, 0, view)
          set(
            state => ({ byRepo: { ...state.byRepo, [repo]: views } }),
            false,
            'moveView'
          )
        },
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

/** Restore a saved view's filter, sort and table, and show the list. */
export function applySavedView(view: SavedView): void {
  useIssueFilterStore.getState().setFilter(view.filter)
  useIssueSortStore.getState().setSort(view.sort)
  if (view.table) useIssueTableStore.getState().setTable(view.table)
  useWorkspaceStore.getState().setActiveView('list')
}

/**
 * Apply the `n`-th (1-based) saved view of the open workspace
 * (Alt+1…9, Work-01 D). Returns whether there was one.
 */
export function applySavedViewAt(n: number): boolean {
  const repo = useWorkspaceStore.getState().repoPath
  if (repo === null) return false
  const view = useSavedViewsStore.getState().byRepo[repo]?.[n - 1]
  if (view === undefined) return false
  applySavedView(view)
  return true
}
