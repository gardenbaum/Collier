import { DiagnosticsDialog } from '@/components/diagnostics/DiagnosticsDialog'
import { useLayoutEffect } from 'react'
import {
  ResizablePanelGroup,
  ResizablePanel,
  ResizableHandle,
} from '@/components/ui/resizable'
import { TitleBar } from '@/components/titlebar/TitleBar'
import { Sidebar } from '@/components/layout/Sidebar'
import { WorkspaceRail } from '@/components/layout/WorkspaceRail'
import { MainWindowContent } from '@/components/layout/MainWindowContent'
import { CommandPalette } from '@/components/command-palette/CommandPalette'
import { PreferencesDialog } from '@/components/preferences/PreferencesDialog'
import { KeyboardShortcutsDialog } from '@/components/shortcuts/KeyboardShortcutsDialog'
import { ErrorReportHost } from '@/components/error-report/ErrorReportHost'
import { WelcomeTour } from '@/components/welcome/WelcomeTour'
import { AppToaster } from './AppToaster'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useMainWindowEventListeners } from '@/hooks/useMainWindowEventListeners'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { cn } from '@/lib/utils'

/**
 * Layout sizing configuration for the 2-panel app shell.
 * All values are percentages of total width. Sidebar default + main
 * default must sum to 100.
 */
const LAYOUT = {
  sidebar: { default: 20, min: 17, max: 30 },
  main: { min: 40 },
} as const

const MAIN_DEFAULT = 100 - LAYOUT.sidebar.default

export function MainWindow() {
  const sidebarVisible = useUIStore(s => s.sidebarVisible)
  const repoPath = useWorkspaceStore(s => s.repoPath)
  useMainWindowEventListeners()
  // A layout effect (Tempo-02 package 1): it runs before the passive
  // effects in which the children's queries start, so the watcher is
  // attached before facets, insights or the graph ask for data. Asked
  // first, each of them found no watcher and read the whole list on
  // its own, next to the watcher's first read.
  useLayoutEffect(() => {
    if (repoPath === null) return
    commands
      .attachWatchRepo(repoPath)
      .catch(err => logger.warn('Failed to attach watcher', { err }))
  }, [repoPath])

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden rounded-[var(--app-corner-radius)] bg-[color:var(--background)]">
      <TitleBar />
      <div className="flex flex-1 overflow-hidden">
        {sidebarVisible ? <WorkspaceRail /> : null}
        <ResizablePanelGroup direction="horizontal">
          <ResizablePanel
            defaultSize={LAYOUT.sidebar.default}
            minSize={LAYOUT.sidebar.min}
            maxSize={LAYOUT.sidebar.max}
            className={cn(!sidebarVisible && 'hidden')}
          >
            <Sidebar />
          </ResizablePanel>
          <ResizableHandle className={cn(!sidebarVisible && 'hidden')} />
          <ResizablePanel defaultSize={MAIN_DEFAULT} minSize={LAYOUT.main.min}>
            <MainWindowContent />
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
      <CommandPalette />
      <PreferencesDialog />
      <KeyboardShortcutsDialog />
      <WelcomeTour />
      <DiagnosticsDialog />
      <ErrorReportHost />
      <AppToaster />
    </div>
  )
}
