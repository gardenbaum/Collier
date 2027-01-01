import { useQuery } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

/** Query key of the workspace's bd facts (`detectBd`). */
export const bdInfoQueryKey = (cwd: string) => ['bd-compat', cwd] as const

/**
 * bd version, schema and schema gate of the workspace at `cwd`. Runs
 * once per workspace; keyed outside `['beads']` so watcher events and
 * window focus never re-run it.
 */
export function useBdInfo(cwd: string) {
  return useQuery({
    queryKey: bdInfoQueryKey(cwd),
    queryFn: async () => {
      const result = await commands.detectBd(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    staleTime: Infinity,
    retry: false,
  })
}
