/**
 * Dependency-graph view options (localStorage `collier-graph-prefs`):
 * hide closed issues, highlight the critical path, the depth of the
 * focus mode, whether epic links and unlinked issues are shown, and
 * whether the legend is unfolded. The focused issue itself is per visit (view state).
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

export const FOCUS_DEPTHS = [1, 2, 3, 5] as const

interface GraphPrefsState {
  hideClosed: boolean
  showCritical: boolean
  focusDepth: number
  showLegend: boolean
  hideParentLinks: boolean
  onlyConnected: boolean
  setHideClosed: (value: boolean) => void
  setShowCritical: (value: boolean) => void
  setFocusDepth: (depth: number) => void
  setShowLegend: (value: boolean) => void
  setHideParentLinks: (value: boolean) => void
  setOnlyConnected: (value: boolean) => void
}

export const useGraphPrefsStore = create<GraphPrefsState>()(
  devtools(
    persist(
      set => ({
        hideClosed: false,
        showCritical: true,
        focusDepth: 2,
        showLegend: true,
        hideParentLinks: false,
        onlyConnected: false,
        setHideClosed: hideClosed =>
          set({ hideClosed }, false, 'setHideClosed'),
        setShowCritical: showCritical =>
          set({ showCritical }, false, 'setShowCritical'),
        setFocusDepth: focusDepth =>
          set({ focusDepth }, false, 'setFocusDepth'),
        setShowLegend: showLegend =>
          set({ showLegend }, false, 'setShowLegend'),
        setHideParentLinks: hideParentLinks =>
          set({ hideParentLinks }, false, 'setHideParentLinks'),
        setOnlyConnected: onlyConnected =>
          set({ onlyConnected }, false, 'setOnlyConnected'),
      }),
      { name: 'collier-graph-prefs', version: 1 }
    ),
    { name: 'graph-prefs-store' }
  )
)
