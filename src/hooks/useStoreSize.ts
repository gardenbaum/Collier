import { useQuery } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

/** The store grows slowly: a look every quarter of an hour is enough. */
const REFRESH_MS = 15 * 60_000

/**
 * Size of the workspace's embedded bd store (`null` for server
 * modes). Only reads the directory, starts no bd process.
 */
export function useStoreSize(cwd: string) {
  return useQuery({
    queryKey: ['diagnostics', 'store', cwd],
    queryFn: async () => {
      const result = await commands.bdStoreSize(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    refetchInterval: REFRESH_MS,
  })
}
