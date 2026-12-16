/**
 * How «All issues» shows the filtered issues: as the list or as the
 * board, and how the board groups its lanes. Persisted, so Collier
 * opens the way it was left.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import type { BoardGroup } from '@/lib/board'

export type IssueLayout = 'list' | 'board'

interface IssueLayoutState {
  layout: IssueLayout
  boardGroup: BoardGroup
  setLayout: (layout: IssueLayout) => void
  setBoardGroup: (group: BoardGroup) => void
}

export const useIssueLayoutStore = create<IssueLayoutState>()(
  devtools(
    persist(
      set => ({
        layout: 'list',
        boardGroup: 'none',
        setLayout: layout => set({ layout }),
        setBoardGroup: boardGroup => set({ boardGroup }),
      }),
      { name: 'collier-issue-layout' }
    ),
    { name: 'issue-layout-store' }
  )
)
