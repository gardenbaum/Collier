/**
 * Origin of an issue (wave «Collier verbindet», package 2):
 * `bd provenance log/by-ref/record`. See
 * `src-tauri/src/beads/provenance.rs`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ProvenanceKind, RefKind } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'

const logKey = (cwd: string, issueId: string) =>
  ['beads', 'provenance', cwd, issueId] as const

export function useProvenanceLog(
  cwd: string,
  issueId: string,
  enabled: boolean
) {
  return useQuery({
    queryKey: logKey(cwd, issueId),
    enabled,
    queryFn: async () => {
      const result = await commands.bdProvenanceLog(cwd, issueId)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

export interface RecordInput {
  kind: ProvenanceKind
  reference: string
  refKind: RefKind | null
}

export function useRecordProvenance(cwd: string, issueId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ kind, reference, refKind }: RecordInput) => {
      const result = await commands.bdProvenanceRecord(
        cwd,
        issueId,
        kind,
        reference.trim(),
        refKind
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: logKey(cwd, issueId) }),
  })
}

export function useProvenanceByRef(cwd: string) {
  return useMutation({
    mutationFn: async (reference: string) => {
      const result = await commands.bdProvenanceByRef(cwd, reference.trim())
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

/** A 40-character SHA shortened like `git log --oneline`. */
export function shortRef(
  reference: string,
  refKind: string | null | undefined
): string {
  return refKind === 'git-sha' && /^[0-9a-f]{40}$/.test(reference)
    ? reference.slice(0, 7)
    : reference
}
