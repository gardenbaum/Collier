/**
 * Project knowledge (`bd memories`, `bd remember`, `bd forget`): the
 * short notes bd hands to every agent session via `bd prime`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { Memory } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'

const memoriesKey = (cwd: string) => ['beads', 'memories', cwd] as const

export function useMemories(cwd: string) {
  return useQuery({
    queryKey: memoriesKey(cwd),
    queryFn: async () => {
      const result = await commands.bdMemories(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

/** Case-insensitive match on key and content; blank matches all. */
export function filterMemories(
  memories: readonly Memory[],
  search: string
): Memory[] {
  const needle = search.trim().toLowerCase()
  if (needle === '') return [...memories]
  return memories.filter(
    m =>
      m.key.toLowerCase().includes(needle) ||
      m.content.toLowerCase().includes(needle)
  )
}

export function useRemember(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ content, key }: { content: string; key: string }) => {
      const result = await commands.bdRemember(cwd, content, key || null)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: memoriesKey(cwd) }),
  })
}

export function useForget(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (key: string) => {
      const result = await commands.bdForget(cwd, key)
      if (result.status !== 'ok') throw result.error
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: memoriesKey(cwd) }),
  })
}
