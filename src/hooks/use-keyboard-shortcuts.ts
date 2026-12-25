import { useEffect } from 'react'
import { useUIStore } from '@/store/ui-store'
import type { CommandContext } from '@/lib/commands/types'
import { executeCommand } from '@/lib/commands/registry'
import { useWorkspaceStore } from '@/store/workspace-store'
import { goToArea } from '@/store/area-store'
import { AREA_IDS } from '@/lib/navigation'

/**
 * Handles global keyboard shortcuts for the application.
 *
 * Currently handles:
 * - Cmd/Ctrl+, : Open preferences
 * - Cmd/Ctrl+1 : Toggle sidebar
 * - Cmd/Ctrl+O : Open a workspace folder
 * - Cmd/Ctrl+Shift+O : Open the workspace switcher
 * - Cmd/Ctrl+. : Show or hide the issue detail (Work-01)
 * - Cmd/Ctrl+Shift+1…5 : Open the Work, Plan, Agents, Repository or
 *   Tools area (Work-01)
 */
export function useKeyboardShortcuts(commandContext: CommandContext) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) {
        // Physical digit keys: Shift changes `key` per layout.
        const digit = /^Digit([1-5])$/.exec(e.code)?.[1]
        if (e.shiftKey && digit !== undefined) {
          const area = AREA_IDS[Number(digit) - 1]
          if (area !== undefined) {
            e.preventDefault()
            goToArea(area)
          }
          return
        }
        switch (e.key) {
          case ',': {
            e.preventDefault()
            commandContext.openPreferences()
            break
          }
          case '1': {
            e.preventDefault()
            const { sidebarVisible, setSidebarVisible } = useUIStore.getState()
            setSidebarVisible(!sidebarVisible)
            break
          }
          case '.': {
            e.preventDefault()
            useWorkspaceStore.getState().toggleDetail()
            break
          }
          case 'o':
          case 'O': {
            e.preventDefault()
            void executeCommand(
              e.shiftKey ? 'workspace-switch' : 'workspace-open-folder',
              commandContext
            )
            break
          }
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [commandContext])
}
