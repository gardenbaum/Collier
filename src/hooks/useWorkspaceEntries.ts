/**
 * useWorkspaceEntries — the known workspaces (current, recents,
 * registry) from `list_workspaces`, shared by the title-bar switcher,
 * the workspace rail and the projects view (one query key).
 */
import { useQuery } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'
import type { WorkspaceEntry } from '@/lib/bindings'
import { WORKSPACE_LIST_KEY } from '@/lib/workspace-actions'
import {
  orderPaths,
  useWorkspacePrefsStore,
  type WorkspacePref,
} from '@/store/workspace-prefs-store'

export function useWorkspaceListQuery(current: string | null) {
  return useQuery({
    queryKey: [...WORKSPACE_LIST_KEY, current],
    queryFn: async () => {
      const result = await commands.listWorkspaces(current)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    // Keyed on `current`: switching rewrites recent_repos, so the
    // list refetches for the new active workspace.
    staleTime: 30_000,
  })
}

export interface DisplayWorkspace {
  entry: WorkspaceEntry
  /** Custom name, else the folder name. */
  label: string
  emoji: string | undefined
}

const NO_PREF: WorkspacePref = {}

/** Existing workspaces in the user's rail order, with display names. */
export function useOrderedWorkspaces(current: string | null): {
  workspaces: DisplayWorkspace[]
  isLoading: boolean
} {
  const query = useWorkspaceListQuery(current)
  const byPath = useWorkspacePrefsStore(s => s.byPath)
  const order = useWorkspacePrefsStore(s => s.order)
  const entries = (query.data ?? []).filter(e => e.exists)
  const byKey = new Map(entries.map(e => [e.path, e]))
  const workspaces = orderPaths(
    entries.map(e => e.path),
    order
  ).flatMap(path => {
    const entry = byKey.get(path)
    if (entry === undefined) return []
    const pref = byPath[path] ?? NO_PREF
    return [{ entry, label: pref.name ?? entry.name, emoji: pref.emoji }]
  })
  return { workspaces, isLoading: query.isLoading }
}

/** Display name of one workspace path (custom name or folder name). */
export function useWorkspaceLabel(
  path: string | null,
  fallback: string | null
): string | null {
  const name = useWorkspacePrefsStore(s =>
    path === null ? undefined : s.byPath[path]?.name
  )
  return name ?? fallback
}
