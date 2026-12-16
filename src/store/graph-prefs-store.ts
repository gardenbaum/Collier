/**
 * Dependency-graph view options (localStorage `collier-graph-prefs`):
 * hide closed issues, highlight the critical path, and the depth of
 * the focus mode. The focused issue itself is per visit (view state).
 */
import { create } from 'zustand'
import { devtools, persist } from 'zustand/middleware'

export const FOCUS_DEPTHS = [1, 2, 3, 5] as const

interface GraphPrefsState {
  hideClosed: boolean
  showCritical: boolean
  focusDepth: number
  setHideClosed: (value: boolean) => void
  setShowCritical: (value: boolean) => void
  setFocusDepth: (depth: number) => void
}

export const useGraphPrefsStore = create<GraphPrefsState>()(
  devtools(
    persist(
      set => ({
        hideClosed: false,
        showCritical: true,
        focusDepth: 2,
        setHideClosed: hideClosed =>
          set({ hideClosed }, false, 'setHideClosed'),
        setShowCritical: showCritical =>
          set({ showCritical }, false, 'setShowCritical'),
        setFocusDepth: focusDepth =>
          set({ focusDepth }, false, 'setFocusDepth'),
      }),
      { name: 'collier-graph-prefs', version: 1 }
    ),
    { name: 'graph-prefs-store' }
  )
)
