/**
 * Operational state and wisps (wave «Collier verbindet», package 6):
 * `bd state list`, the state-change events under an issue,
 * `bd set-state`, ephemeral issues and `bd promote`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

const stateKey = (cwd: string, id: string) =>
  ['beads', 'state', cwd, id] as const
const wispKey = (cwd: string) => ['beads', 'wisps', cwd] as const

export function useIssueState(cwd: string, id: string) {
  return useQuery({
    queryKey: stateKey(cwd, id),
    queryFn: async () => {
      const [values, history] = await Promise.all([
        commands.bdStateList(cwd, id),
        commands.bdStateHistory(cwd, id),
      ])
      if (values.status === 'error') throw values.error
      if (history.status === 'error') throw history.error
      return { values: values.data, history: history.data }
    },
  })
}

export interface SetStateInput {
  dimension: string
  value: string
  reason: string
}

export function useSetState(cwd: string, id: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ dimension, value, reason }: SetStateInput) => {
      const result = await commands.bdSetState(
        cwd,
        id,
        dimension,
        value,
        reason.trim() === '' ? null : reason
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
    // The state lives in labels and adds an event child: the list,
    // the detail and the facets all change.
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
    },
  })
}

export function useWisps(cwd: string) {
  return useQuery({
    queryKey: wispKey(cwd),
    queryFn: async () => {
      const result = await commands.bdWispList(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

export function usePromote(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const result = await commands.bdPromote(cwd, id, null)
      if (result.status === 'ok') return id
      throw result.error
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
    },
  })
}
