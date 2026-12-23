/**
 * Small gaps (wave «Sicherheitsnetz und Vorlagen», package 4):
 * `bd lint` for the issue in the detail, and `bd rename` of its ID.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'
import { useWorkspaceStore } from '@/store/workspace-store'

/** Missing recommended sections; refetched when the issue changes. */
export function useIssueLint(
  cwd: string,
  id: string,
  updatedAt: string | null | undefined,
  enabled: boolean
) {
  return useQuery({
    queryKey: ['beads', 'lint', cwd, id, updatedAt ?? null],
    enabled,
    queryFn: async () => {
      const result = await commands.bdLint(cwd, id)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

export function useRenameIssue(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, newId }: { id: string; newId: string }) => {
      const result = await commands.bdRename(cwd, id, newId.trim())
      if (result.status !== 'ok') throw result.error
      return newId.trim()
    },
    onSuccess: newId => {
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
      useWorkspaceStore.getState().openIssue(newId)
    },
  })
}

/** The database prefix of an ID including the dash, e.g. `fx-`. */
export function idPrefix(id: string): string {
  const dash = id.indexOf('-')
  return dash > 0 ? id.slice(0, dash + 1) : ''
}
