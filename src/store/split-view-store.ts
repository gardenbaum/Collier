/**
 * Split view (Tempo-01 package 7b, Collier-3jg.7): two views side by
 * side, each with its own view, layout and filter, per workspace and
 * kept across restarts.
 *
 * The active half lives where a single view always lived: the
 * workspace store's `activeView`, the filter store and the layout
 * store. So the sidebar, the filter chips, the keys and the history
 * work on the active half without knowing about the split. This store
 * keeps the other half's state; `activate` swaps the two.
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'
import type { BoardGroup } from '@/lib/board'
import {
  useIssueFilterStore,
  type IssueFilter,
} from '@/store/issue-filter-store'
import {
  useIssueLayoutStore,
  type IssueLayout,
} from '@/store/issue-layout-store'
import { useWorkspaceStore, type WorkspaceView } from '@/store/workspace-store'

export type Half = 'left' | 'right'

/** What one half shows. */
export interface HalfState {
  view: WorkspaceView
  filter: IssueFilter
  layout: IssueLayout
  boardGroup: BoardGroup
}

export interface WorkspaceSplit {
  /** The half the sidebar and the keys work on. */
  active: Half
  /** The state of the other half. */
  other: HalfState
  /**
   * The active half's view and layout as the workspace was left: both
   * are global, so another workspace changes them meanwhile. (Its
   * filter is kept per workspace by the filter store.)
   */
  left?: Pick<HalfState, 'view' | 'layout' | 'boardGroup'>
}

interface SplitViewState {
  /** Workspaces with a split; absent means one view. */
  byWorkspace: Record<string, WorkspaceSplit>
  /** Split the view, or join it back to the active half. */
  toggle: (repo: string) => void
  /** Make `half` the active one (swaps the two states). */
  activate: (repo: string, half: Half) => void
}

/** The live state: what the active half shows. */
export function liveHalfState(): HalfState {
  const filter = useIssueFilterStore.getState()
  const layout = useIssueLayoutStore.getState()
  return {
    view: useWorkspaceStore.getState().activeView,
    filter: {
      status: filter.status,
      priority: filter.priority,
      type: filter.type,
      labels: filter.labels,
      assignees: filter.assignees,
      schedule: filter.schedule,
    },
    layout: layout.layout,
    boardGroup: layout.boardGroup,
  }
}

function applyLive(state: HalfState): void {
  useWorkspaceStore.getState().setActiveView(state.view)
  useIssueFilterStore.getState().setFilter(state.filter)
  useIssueLayoutStore.getState().setLayout(state.layout)
  useIssueLayoutStore.getState().setBoardGroup(state.boardGroup)
}

/**
 * Keep a split workspace's active half across workspace switches:
 * save its view and layout on leaving, bring them back on return.
 * Returns the unsubscribe function.
 */
export function attachSplitWorkspaces(): () => void {
  return useWorkspaceStore.subscribe((state, prev) => {
    if (state.repoPath === prev.repoPath) return
    const store = useSplitViewStore.getState()
    const leaving = splitOf(store, prev.repoPath)
    if (leaving !== null && prev.repoPath !== null) {
      const layout = useIssueLayoutStore.getState()
      useSplitViewStore.setState({
        byWorkspace: {
          ...store.byWorkspace,
          [prev.repoPath]: {
            ...leaving,
            left: {
              view: prev.activeView,
              layout: layout.layout,
              boardGroup: layout.boardGroup,
            },
          },
        },
      })
    }
    const entering = splitOf(useSplitViewStore.getState(), state.repoPath)
    if (entering?.left !== undefined) {
      useWorkspaceStore.getState().setActiveView(entering.left.view)
      useIssueLayoutStore.getState().setLayout(entering.left.layout)
      useIssueLayoutStore.getState().setBoardGroup(entering.left.boardGroup)
    }
  })
}

export function splitOf(
  state: Pick<SplitViewState, 'byWorkspace'>,
  repo: string | null
): WorkspaceSplit | null {
  return repo === null ? null : (state.byWorkspace[repo] ?? null)
}

export const useSplitViewStore = create<SplitViewState>()(
  devtools(
    persist(
      (set, get) => ({
        byWorkspace: {},

        toggle: repo => {
          const current = splitOf(get(), repo)
          if (current !== null) {
            set({
              byWorkspace: Object.fromEntries(
                Object.entries(get().byWorkspace).filter(
                  ([key]) => key !== repo
                )
              ),
            })
            return
          }
          // The new half starts as the same view in the other layout:
          // list beside board.
          const live = liveHalfState()
          set({
            byWorkspace: {
              ...get().byWorkspace,
              [repo]: {
                active: 'left',
                other: {
                  ...live,
                  layout: live.layout === 'list' ? 'board' : 'list',
                },
              },
            },
          })
        },

        activate: (repo, half) => {
          const current = splitOf(get(), repo)
          if (current === null || current.active === half) return
          const other = liveHalfState()
          applyLive(current.other)
          set({
            byWorkspace: {
              ...get().byWorkspace,
              [repo]: { active: half, other },
            },
          })
        },
      }),
      { name: 'collier-split-view', version: 1 }
    ),
    { name: 'split-view-store' }
  )
)
