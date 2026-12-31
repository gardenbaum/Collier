/**
 * Issue-list sort — the active column sort of the issue list.
 *
 * Lives in Zustand (not component state) so a saved view can carry
 * its sort and restore it. Since Work-01 the sort belongs to a
 * workspace and survives a restart: it is persisted per repository
 * path (`collier-issue-sort`), and `attachToWorkspaceStore` swaps the
 * active sort when the workspace changes, like the filter. `null`
 * keeps bd's native order. Clicking the active header flips the
 * direction; another header starts at `asc`.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import type { SortKey, SortState } from '@/lib/issue-sort'

interface IssueSortState {
  sort: SortState | null
  /** Internal: the repository whose sort `sort` is. */
  _activeRepoPath: string | null
  /** Internal: the persisted sort of every repository. */
  _persistedByRepo: Record<string, SortState | null>
  /** Internal: cleanup for the workspace-store subscription. */
  _unsubscribeWorkspace?: () => void
  setSort: (sort: SortState | null) => void
  toggleSort: (key: SortKey) => void
  /** Internal: called by `attachToWorkspaceStore`. */
  _setActiveRepoPath: (path: string | null) => void
}

export const useIssueSortStore = create<IssueSortState>()(
  devtools(
    persist(
      (set, get) => {
        const write = (sort: SortState | null, action: string) => {
          const path = get()._activeRepoPath
          set(
            state => ({
              sort,
              _persistedByRepo:
                path === null
                  ? state._persistedByRepo
                  : { ...state._persistedByRepo, [path]: sort },
            }),
            false,
            action
          )
        }
        return {
          sort: null,
          _activeRepoPath: null,
          _persistedByRepo: {},
          setSort: sort => write(sort, 'setSort'),
          toggleSort: key => {
            const current = get().sort
            write(
              current && current.key === key
                ? {
                    key,
                    direction: current.direction === 'asc' ? 'desc' : 'asc',
                  }
                : { key, direction: 'asc' },
              'toggleSort'
            )
          },
          _setActiveRepoPath: path => {
            if (get()._activeRepoPath === path) return
            set(
              state => ({
                _activeRepoPath: path,
                sort:
                  path === null ? null : (state._persistedByRepo[path] ?? null),
              }),
              false,
              '_setActiveRepoPath'
            )
          },
        }
      },
      {
        name: 'collier-issue-sort',
        version: 1,
        partialize: state => ({ byRepo: state._persistedByRepo }),
        merge: (persisted: unknown, current: IssueSortState) => {
          const obj = persisted as
            { byRepo?: Record<string, SortState | null> } | undefined
          return { ...current, _persistedByRepo: obj?.byRepo ?? {} }
        },
      }
    ),
    { name: 'issue-sort-store' }
  )
)
