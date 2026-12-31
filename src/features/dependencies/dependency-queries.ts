/**
 * The two queries behind an issue's dependency list: the outgoing
 * edges (`bd dep list`, seeded from `bd show`) and the incoming ones
 * (`bd dep list --direction up`). Shared by the list itself and the
 * detail section's header, which counts what the list shows.
 */
import { commands } from '@/lib/tauri-bindings'

export const depListQuery = (cwd: string, issueId: string) => ({
  queryKey: ['beads', 'depList', cwd, issueId],
  queryFn: async () => {
    const result = await commands.bdDepList(cwd, issueId)
    if (result.status === 'ok') return result.data
    throw result.error
  },
})

// `bd show` (bd 1.4.0) only reports `dependent_count`, so the
// incoming edges need their own call.
export const dependentsQuery = (cwd: string, issueId: string) => ({
  queryKey: ['beads', 'dependents', cwd, issueId],
  queryFn: async () => {
    const result = await commands.bdDepDependents(cwd, issueId)
    if (result.status === 'ok') return result.data
    throw result.error
  },
})
