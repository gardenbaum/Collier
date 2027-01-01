import { useEffect } from 'react'
import { useUIStore } from '@/store/ui-store'
import type { CommandContext } from '@/lib/commands/types'
import { executeCommand } from '@/lib/commands/registry'
import { useWorkspaceStore } from '@/store/workspace-store'
import { goToArea } from '@/store/area-store'
import { AREA_IDS } from '@/lib/navigation'
import { applySavedViewAt } from '@/store/saved-views-store'
import { splitOf, useSplitViewStore } from '@/store/split-view-store'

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
 * - Cmd/Ctrl+B : Toggle sidebar (Cmd/Ctrl+1…9 are the issue tabs,
 *   `useIssueTabs`)
 * - Cmd/Ctrl+O : Open a workspace folder
 * - Cmd/Ctrl+Shift+O : Open the workspace switcher
 * - Cmd/Ctrl+. : Show or hide the issue detail (Work-01)
 * - Cmd/Ctrl+\ : Split the view or join it (Tempo-01 7b)
 * - Cmd/Ctrl+Alt+← / → : Make the left or right half active
 * - Cmd/Ctrl+Shift+1…5 : Open the Work, Plan, Agents, Repository or
 *   Tools area (Work-01)
 * - Alt+1…9 : Apply the first to ninth saved filter (Work-01); not in
 *   a text field, where Option+digit types a character on macOS
 * - Cmd/Ctrl+N : New issue (wave 2027 B2)
 * - ? : Keyboard shortcuts overview, outside text fields (wave 2027 B2)
 *
 * The overview's list is `SHORTCUTS` in `src/lib/shortcuts.ts`; keep it
 * in step when adding a key here.
 */
export function useKeyboardShortcuts(commandContext: CommandContext) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '?' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isTextField(e.target) &&
        !e.defaultPrevented &&
        // Not over another modal (the new-issue form, the detail
        // drawer): its own Escape handler would close it together
        // with the overview and lose a draft.
        document.querySelector('[aria-modal="true"]') === null
      ) {
        e.preventDefault()
        useUIStore.getState().setShortcutsOpen(true)
        return
      }
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
        const n = /^Digit([1-9])$/.exec(e.code)?.[1]
        if (n !== undefined && !isTextField(e.target)) {
          if (applySavedViewAt(Number(n))) e.preventDefault()
        }
        return
      }
      if (e.metaKey || e.ctrlKey) {
        const repo = useWorkspaceStore.getState().repoPath
        // Split view (Tempo-01 7b): Cmd/Ctrl+\ splits and joins. On a
        // Swiss layout `\` needs Alt (and Shift on a Mac), so the
        // character decides, or the US key position.
        if (e.key === '\\' || (e.code === 'Backslash' && !e.altKey)) {
          if (repo === null) return
          e.preventDefault()
          useSplitViewStore.getState().toggle(repo)
          return
        }
        if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          if (
            repo === null ||
            splitOf(useSplitViewStore.getState(), repo) === null
          )
            return
          e.preventDefault()
          useSplitViewStore
            .getState()
            .activate(repo, e.key === 'ArrowLeft' ? 'left' : 'right')
          return
        }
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
          case 'b':
          case 'B': {
            if (e.shiftKey) break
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
          case 'n':
          case 'N': {
            if (e.shiftKey || e.altKey) break
            e.preventDefault()
            void executeCommand('create-issue', commandContext)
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
