/**
 * bd's agent audit log (wave 2027 C3): `.beads/interactions.jsonl`,
 * with the actor of every status, assignee and priority change and
 * what agents record themselves. Opt-in per workspace
 * (`audit.enabled`); see src-tauri/src/beads/audit.rs.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

/** The log grows while the view is open. */
export const AUDIT_REFRESH_MS = 15_000
/** Entries the view keeps at most. */
export const AUDIT_LIMIT = 1000

const auditKey = (cwd: string) => ['beads', 'audit', cwd] as const

export function useAuditLog(cwd: string) {
  return useQuery({
    queryKey: auditKey(cwd),
    queryFn: async () => {
      const result = await commands.bdAuditLog(cwd, null, AUDIT_LIMIT)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    refetchInterval: AUDIT_REFRESH_MS,
  })
}

export function useEnableAudit(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const result = await commands.bdAuditEnable(cwd, true)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: auditKey(cwd) }),
  })
}
