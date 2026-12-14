import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

interface UIState {
  sidebarVisible: boolean
  commandPaletteOpen: boolean
  preferencesOpen: boolean
  /** Whether the "New issue" dialog (IssueCreateForm) is open. */
  createIssueOpen: boolean
  /** Parent preselected in the "New issue" dialog (e.g. the epic
   *  whose "Add child" button opened it). `null` = no parent. */
  createIssueParent: string | null
  lastQuickPaneEntry: string | null

  toggleSidebar: () => void
  setSidebarVisible: (visible: boolean) => void
  toggleCommandPalette: () => void
  setCommandPaletteOpen: (open: boolean) => void
  togglePreferences: () => void
  setPreferencesOpen: (open: boolean) => void
  setCreateIssueOpen: (open: boolean, parent?: string | null) => void
  setLastQuickPaneEntry: (text: string) => void
  setSquareCorners: (enabled: boolean) => void
}

export const useUIStore = create<UIState>()(
  devtools(
    set => ({
      sidebarVisible: true,
      commandPaletteOpen: false,
      preferencesOpen: false,
      createIssueOpen: false,
      createIssueParent: null,
      lastQuickPaneEntry: null,

      toggleSidebar: () =>
        set(
          state => ({ sidebarVisible: !state.sidebarVisible }),
          undefined,
          'toggleSidebar'
        ),

      setSidebarVisible: visible =>
        set({ sidebarVisible: visible }, undefined, 'setSidebarVisible'),

      toggleCommandPalette: () =>
        set(
          state => ({ commandPaletteOpen: !state.commandPaletteOpen }),
          undefined,
          'toggleCommandPalette'
        ),

      setCommandPaletteOpen: open =>
        set({ commandPaletteOpen: open }, undefined, 'setCommandPaletteOpen'),

      togglePreferences: () =>
        set(
          state => ({ preferencesOpen: !state.preferencesOpen }),
          undefined,
          'togglePreferences'
        ),

      setPreferencesOpen: open =>
        set({ preferencesOpen: open }, undefined, 'setPreferencesOpen'),

      setCreateIssueOpen: (open, parent = null) =>
        set(
          { createIssueOpen: open, createIssueParent: open ? parent : null },
          undefined,
          'setCreateIssueOpen'
        ),

      setLastQuickPaneEntry: text =>
        set({ lastQuickPaneEntry: text }, undefined, 'setLastQuickPaneEntry'),

      setSquareCorners: (enabled: boolean) => {
        document.documentElement.classList.toggle('square-corners', enabled)
      },
    }),
    {
      name: 'ui-store',
    }
  )
)
