/**
 * useAssignees — the workspace's known assignees (`bd` assignee list).
 *
 * Shared by the assignee pickers (inline assignee edit, bulk action
 * bar). It uses the sidebar's query key, `['beads', 'assignees', cwd]`,
 * so TanStack Query dedupes the fetch across every consumer on screen.
 */
import { useQuery } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

export function useAssignees(cwd: string) {
  return useQuery({
    queryKey: ['beads', 'assignees', cwd],
    queryFn: async () => {
      const result = await commands.bdAssigneeListAll(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}
