import {
  Activity,
  ArrowRight,
  Bug,
  Compass,
  Keyboard,
  Search,
  Sidebar,
  Settings,
} from 'lucide-react'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore, WORKSPACE_VIEWS } from '@/store/workspace-store'
import { focusSearchInput } from '@/hooks/use-keyboard-navigation'
import type { AppCommand } from './types'

export const navigationCommands: AppCommand[] = [
  {
    id: 'show-sidebar',
    labelKey: 'commands.showLeftSidebar.label',
    descriptionKey: 'commands.showLeftSidebar.description',
    icon: Sidebar,
    group: 'navigation',
    shortcut: 'Mod+B',
    keywords: ['sidebar', 'panel', 'show'],

    execute: () => {
      useUIStore.getState().setSidebarVisible(true)
    },

    isAvailable: () => !useUIStore.getState().sidebarVisible,
  },

  {
    id: 'hide-sidebar',
    labelKey: 'commands.hideLeftSidebar.label',
    descriptionKey: 'commands.hideLeftSidebar.description',
    icon: Sidebar,
    group: 'navigation',
    shortcut: 'Mod+B',
    keywords: ['sidebar', 'panel', 'hide'],

    execute: () => {
      useUIStore.getState().setSidebarVisible(false)
    },

    isAvailable: () => useUIStore.getState().sidebarVisible,
  },

  {
    id: 'show-shortcuts',
    labelKey: 'commands.showShortcuts.label',
    descriptionKey: 'commands.showShortcuts.description',
    icon: Keyboard,
    group: 'settings',
    shortcut: '?',
    keywords: ['keyboard', 'shortcuts', 'keys', 'hotkeys', 'help'],

    execute: () => {
      useUIStore.getState().setShortcutsOpen(true)
    },
  },

  {
    id: 'create-error-report',
    labelKey: 'commands.errorReport.label',
    descriptionKey: 'commands.errorReport.description',
    icon: Bug,
    group: 'settings',
    keywords: ['bug', 'error', 'crash', 'report', 'problem', 'feedback'],

    execute: () => {
      useUIStore.getState().setErrorReport({})
    },
  },

  {
    id: 'show-welcome-tour',
    labelKey: 'commands.showTour.label',
    descriptionKey: 'commands.showTour.description',
    icon: Compass,
    group: 'settings',
    keywords: ['tour', 'welcome', 'help', 'introduction', 'getting started'],

    execute: () => {
      useUIStore.getState().setTourOpen(true)
    },
  },

  {
    id: 'open-preferences',
    labelKey: 'commands.openPreferences.label',
    descriptionKey: 'commands.openPreferences.description',
    icon: Settings,
    group: 'settings',
    shortcut: 'Mod+,',
    keywords: ['preferences', 'settings', 'config', 'options'],

    execute: context => {
      context.openPreferences()
    },
  },

  {
    id: 'open-diagnostics',
    labelKey: 'commands.openDiagnostics.label',
    descriptionKey: 'commands.openDiagnostics.description',
    icon: Activity,
    group: 'settings',
    keywords: ['diagnostics', 'performance', 'bd', 'latency', 'debug'],

    execute: () => {
      useUIStore.getState().setDiagnosticsOpen(true)
    },
  },

  {
    // M5 keyboard navigation: command-palette equivalent of the
    // `/` shortcut. Same code path (switch view + dispatch focus
    // event) so the behaviour is identical whether the user types
    // `/` on the body or runs the command from the palette.
    id: 'go-to-search',
    labelKey: 'commands.goToSearch.label',
    descriptionKey: 'commands.goToSearch.description',
    icon: Search,
    group: 'navigation',
    shortcut: '/',
    keywords: ['search', 'find', 'query', 'lookup'],

    execute: () => {
      useWorkspaceStore.getState().setActiveView('search')
      focusSearchInput()
    },
  },
  ...goToViewCommands(),
]

/**
 * One palette entry per view (search has its own, above). The tool
 * views (sync, worktrees, swarms, raw) left the sidebar, so the
 * palette is their keyboard route; see `src/lib/navigation.ts`.
 */
function goToViewCommands(): AppCommand[] {
  const views = WORKSPACE_VIEWS.filter(view => view !== 'search')
  return views.map(view => ({
    id: `go-to-view-${view}`,
    labelKey: `commands.goToView.${view}.label`,
    icon: ArrowRight,
    group: 'navigation',
    keywords: [view],
    execute: () => {
      useWorkspaceStore.getState().setActiveView(view)
    },
    isAvailable: () => useWorkspaceStore.getState().repoPath !== null,
  }))
}
