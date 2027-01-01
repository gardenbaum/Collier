import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

/** Drawer actions a command can trigger (Collier-0c0). */
export type IssueActionKind =
  'claim' | 'close' | 'reopen' | 'delete' | 'labels' | 'replace'

/**
 * A request from the command system to the issue detail drawer. The
 * drawer owns the forms and the pending/error state, so a command
 * only says what should happen; `seq` makes repeated requests for
 * the same action distinct.
 */
export interface IssueActionRequest {
  kind: IssueActionKind
  issueId: string
  seq: number
}

interface UIState {
  sidebarVisible: boolean
  commandPaletteOpen: boolean
  /** Whether the title-bar workspace switcher dropdown is open. Lives
   *  here so the command palette and the app menu can open it. */
  workspaceSwitcherOpen: boolean
  preferencesOpen: boolean
  /** Whether the diagnostics dialog (bd calls, caches) is open. */
  diagnosticsOpen: boolean
  /** Whether the keyboard shortcuts overview (`?`) is open. */
  shortcutsOpen: boolean
  /** Whether the short welcome tour is open (after the sample
   *  project, or from the palette). */
  tourOpen: boolean
  /** The open error report: `null` when closed, else the crash it is
   *  about (empty when none). */
  errorReport: { crash?: string } | null
  /** Whether the "New issue" dialog (IssueCreateForm) is open. */
  createIssueOpen: boolean
  /** Parent preselected in the "New issue" dialog (e.g. the epic
   *  whose "Add child" button opened it). `null` = no parent. */
  createIssueParent: string | null
  lastQuickPaneEntry: string | null
  /** Pending drawer action requested by a command, or `null`. */
  issueActionRequest: IssueActionRequest | null

  toggleSidebar: () => void
  setSidebarVisible: (visible: boolean) => void
  toggleCommandPalette: () => void
  setCommandPaletteOpen: (open: boolean) => void
  setWorkspaceSwitcherOpen: (open: boolean) => void
  togglePreferences: () => void
  setPreferencesOpen: (open: boolean) => void
  setDiagnosticsOpen: (open: boolean) => void
  setShortcutsOpen: (open: boolean) => void
  setTourOpen: (open: boolean) => void
  setErrorReport: (report: { crash?: string } | null) => void
  setCreateIssueOpen: (open: boolean, parent?: string | null) => void
  setLastQuickPaneEntry: (text: string) => void
  requestIssueAction: (kind: IssueActionKind, issueId: string) => void
  clearIssueActionRequest: () => void
  setSquareCorners: (enabled: boolean) => void
}

export const useUIStore = create<UIState>()(
  devtools(
    set => ({
      sidebarVisible: true,
      commandPaletteOpen: false,
      workspaceSwitcherOpen: false,
      preferencesOpen: false,
      diagnosticsOpen: false,
      shortcutsOpen: false,
      tourOpen: false,
      errorReport: null,
      createIssueOpen: false,
      createIssueParent: null,
      lastQuickPaneEntry: null,
      issueActionRequest: null,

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

      setWorkspaceSwitcherOpen: open =>
        set(
          { workspaceSwitcherOpen: open },
          undefined,
          'setWorkspaceSwitcherOpen'
        ),

      togglePreferences: () =>
        set(
          state => ({ preferencesOpen: !state.preferencesOpen }),
          undefined,
          'togglePreferences'
        ),

      setPreferencesOpen: open =>
        set({ preferencesOpen: open }, undefined, 'setPreferencesOpen'),

      setDiagnosticsOpen: open =>
        set({ diagnosticsOpen: open }, undefined, 'setDiagnosticsOpen'),

      setShortcutsOpen: open =>
        set({ shortcutsOpen: open }, undefined, 'setShortcutsOpen'),

      setTourOpen: open => set({ tourOpen: open }, undefined, 'setTourOpen'),

      setErrorReport: report =>
        set({ errorReport: report }, undefined, 'setErrorReport'),

      setCreateIssueOpen: (open, parent = null) =>
        set(
          { createIssueOpen: open, createIssueParent: open ? parent : null },
          undefined,
          'setCreateIssueOpen'
        ),

      setLastQuickPaneEntry: text =>
        set({ lastQuickPaneEntry: text }, undefined, 'setLastQuickPaneEntry'),

      requestIssueAction: (kind, issueId) =>
        set(
          state => ({
            issueActionRequest: {
              kind,
              issueId,
              seq: (state.issueActionRequest?.seq ?? 0) + 1,
            },
          }),
          undefined,
          'requestIssueAction'
        ),

      clearIssueActionRequest: () =>
        set({ issueActionRequest: null }, undefined, 'clearIssueActionRequest'),

      setSquareCorners: (enabled: boolean) => {
        document.documentElement.classList.toggle('square-corners', enabled)
      },
    }),
    {
      name: 'ui-store',
    }
  )
)
