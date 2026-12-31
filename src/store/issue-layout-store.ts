/**
 * How «All issues» shows the filtered issues: as the list or as the
 * board, how the board groups its lanes, and whether the filter panel
 * above them is unfolded. Persisted, so Collier opens the way it was
 * left.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import type { BoardGroup } from '@/lib/board'

export type IssueLayout = 'list' | 'board'

interface IssueLayoutState {
  layout: IssueLayout
  boardGroup: BoardGroup
  filtersOpen: boolean
  setLayout: (layout: IssueLayout) => void
  setBoardGroup: (group: BoardGroup) => void
  toggleFilters: () => void
}

export const useIssueLayoutStore = create<IssueLayoutState>()(
  devtools(
    persist(
      set => ({
        layout: 'list',
        boardGroup: 'none',
        filtersOpen: true,
        setLayout: layout => set({ layout }),
        setBoardGroup: boardGroup => set({ boardGroup }),
        toggleFilters: () =>
          set(state => ({ filtersOpen: !state.filtersOpen })),
      }),
      { name: 'collier-issue-layout' }
    ),
    { name: 'issue-layout-store' }
  )
)
