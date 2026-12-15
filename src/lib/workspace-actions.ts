/**
 * Workspace actions shared by the title-bar switcher, the command
 * palette and the app menu.
 *
 * - `openWorkspace(path)` makes `path` the active workspace and records
 *   it in `recent_repos`, so the switcher lists it from then on.
 * - `pickWorkspaceFolder()` shows the native folder picker and opens
 *   the chosen folder.
 * - `closeWorkspace()` leaves the active workspace and returns to the
 *   start screen (repo selection).
 */
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { queryClient } from '@/lib/query-client'
import { useWorkspaceStore } from '@/store/workspace-store'

/** Query key of the switcher's workspace list. */
export const WORKSPACE_LIST_KEY = ['workspace-list'] as const

/**
 * Switch to `path` and remember it as a recent workspace. A failed
 * `addRecentRepo` is logged, not fatal: the switch still happens.
 */
export async function openWorkspace(path: string): Promise<void> {
  if (path.length === 0) return
  useWorkspaceStore.getState().switchWorkspace(path)
  const result = await commands.addRecentRepo(path)
  if (result.status === 'error') {
    logger.warn('addRecentRepo failed', { error: result.error })
  }
  await queryClient.invalidateQueries({ queryKey: WORKSPACE_LIST_KEY })
}

let picking = false

/**
 * Ask for a folder with the native picker and open it. Returns the
 * picked path, or `null` when the user cancelled.
 */
export async function pickWorkspaceFolder(): Promise<string | null> {
  // The shortcut can reach us twice (native menu accelerator and the
  // DOM key handler); only one picker may be open at a time.
  if (picking) return null
  picking = true
  try {
    const picked = await openDialog({ directory: true, multiple: false })
    if (typeof picked !== 'string') return null
    await openWorkspace(picked)
    return picked
  } finally {
    picking = false
  }
}

/** Leave the active workspace and show the start screen again. */
export function closeWorkspace(): void {
  useWorkspaceStore.getState().setRepoPath(null)
}
