/**
 * Close an issue as a duplicate of, or as superseded by, another one
 * (`bd duplicate --of` / `bd supersede --with`). bd closes the issue
 * and links it to the other; every `['beads', …]` view refetches.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

export type ReplaceKind = 'duplicate' | 'supersede'

export interface ReplaceInput {
  cwd: string
  /** The issue bd closes. */
  id: string
  /** The canonical issue or the replacement. */
  other: string
  kind: ReplaceKind
}

export function useCloseAsReplaced() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ cwd, id, other, kind }: ReplaceInput) => {
      const result =
        kind === 'duplicate'
          ? await commands.bdMarkDuplicate(cwd, id, other)
          : await commands.bdSupersede(cwd, id, other)
      if (result.status !== 'ok') throw result.error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
    },
  })
}
