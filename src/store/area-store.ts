/**
 * Area memory (Work-01 C): the view last open in each navigation
 * area, so switching back to an area returns to where you were.
 *
 * Runtime only (UI state, not persisted). `attachAreaMemory`
 * records every `activeView` change; `goToArea` opens an area.
 */
import { create } from 'zustand'
import { AREA_VIEWS, areaOf, type AreaId } from '@/lib/navigation'
import { useWorkspaceStore, type WorkspaceView } from '@/store/workspace-store'

interface AreaState {
  lastView: Partial<Record<AreaId, WorkspaceView>>
  remember: (view: WorkspaceView) => void
}

export const useAreaStore = create<AreaState>()(set => ({
  lastView: {},
  remember: view => {
    const area = areaOf(view)
    if (area === null) return
    set(state =>
      state.lastView[area] === view
        ? state
        : { lastView: { ...state.lastView, [area]: view } }
    )
  },
}))

/** Open `area` at its last view (or its first view). */
export function goToArea(area: AreaId): void {
  const view = useAreaStore.getState().lastView[area] ?? AREA_VIEWS[area][0]
  if (view !== undefined) useWorkspaceStore.getState().setActiveView(view)
}

/** Record view changes; returns the unsubscribe function. */
export function attachAreaMemory(): () => void {
  useAreaStore.getState().remember(useWorkspaceStore.getState().activeView)
  return useWorkspaceStore.subscribe((state, prev) => {
    if (state.activeView !== prev.activeView) {
      useAreaStore.getState().remember(state.activeView)
    }
  })
}

/** The area the sidebar shows: the active view's, Work for «All projects». */
export function useActiveArea(): AreaId {
  return useWorkspaceStore(s => areaOf(s.activeView) ?? 'work')
}
