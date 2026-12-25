import { useEffect } from 'react'
import { useUIStore } from '@/store/ui-store'
import type { CommandContext } from '@/lib/commands/types'
import { executeCommand } from '@/lib/commands/registry'
import { useWorkspaceStore } from '@/store/workspace-store'
import { goToArea } from '@/store/area-store'
import { AREA_IDS } from '@/lib/navigation'
import { applySavedViewAt } from '@/store/saved-views-store'

function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
}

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
 * - Alt+1…9 : Apply the first to ninth saved filter (Work-01); not in
 *   a text field, where Option+digit types a character on macOS
 */
export function useKeyboardShortcuts(commandContext: CommandContext) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
        const n = /^Digit([1-9])$/.exec(e.code)?.[1]
        if (n !== undefined && !isTextField(e.target)) {
          if (applySavedViewAt(Number(n))) e.preventDefault()
        }
        return
      }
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
