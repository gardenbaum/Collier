/**
 * Issue-list sort — the active column sort of the issue list.
 *
 * Lives in Zustand (not component state) so a saved view can carry
 * its sort and restore it. Not persisted: like before, a fresh
 * launch starts in bd's native order. Clicking the active header
 * flips the direction; another header starts at `asc`.
 */
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import type { SortKey, SortState } from '@/lib/issue-sort'

interface IssueSortState {
  sort: SortState | null
  setSort: (sort: SortState | null) => void
  toggleSort: (key: SortKey) => void
}

export const useIssueSortStore = create<IssueSortState>()(
  devtools(
    set => ({
      sort: null,
      setSort: sort => set({ sort }, false, 'setSort'),
      toggleSort: key =>
        set(
          state => ({
            sort:
              state.sort && state.sort.key === key
                ? {
                    key,
                    direction: state.sort.direction === 'asc' ? 'desc' : 'asc',
                  }
                : { key, direction: 'asc' },
          }),
          false,
          'toggleSort'
        ),
    }),
    { name: 'issue-sort-store' }
  )
)
