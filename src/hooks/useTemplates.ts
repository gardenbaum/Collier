/**
 * Templates (wave «Sicherheitsnetz und Vorlagen», package 3): bd's
 * formulas (`bd formula list/show`), pouring one into issues
 * (`bd mol pour`) and saving an epic as a formula (`bd mol distill`).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { VarValue } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'

const formulasKey = (cwd: string) => ['beads', 'formulas', cwd] as const

export function useFormulas(cwd: string) {
  return useQuery({
    queryKey: formulasKey(cwd),
    queryFn: async () => {
      const result = await commands.bdFormulas(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

export function useFormula(cwd: string, name: string | null) {
  return useQuery({
    queryKey: [...formulasKey(cwd), name],
    enabled: name !== null,
    queryFn: async () => {
      const result = await commands.bdFormula(cwd, name ?? '')
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

export interface PourInput {
  name: string
  vars: VarValue[]
  title: string
  assignee: string
}

export function usePour(cwd: string) {
  return useMutation({
    mutationFn: async ({ name, vars, title, assignee }: PourInput) => {
      const result = await commands.bdPour(
        cwd,
        name,
        vars,
        title.trim() || null,
        assignee.trim() || null
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

export function useDistill(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ epicId, name }: { epicId: string; name: string }) => {
      const result = await commands.bdDistill(cwd, epicId.trim(), name.trim())
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: formulasKey(cwd) }),
  })
}

/** Letters, digits, '-', '_' and '.', not starting with '-'. */
export function isTemplateName(name: string): boolean {
  return /^[A-Za-z0-9_.][A-Za-z0-9_.-]*$/.test(name.trim())
}
