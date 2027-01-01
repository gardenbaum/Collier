/**
 * bd's events journal (wave «Sicherheitsnetz und Vorlagen», package 2):
 * what changed in the workspace across sessions, with the actor. Opt-in
 * per workspace; see src-tauri/src/beads/journal.rs.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

/** The journal grows while the view is open; bd keeps 7 days. */
export const JOURNAL_REFRESH_MS = 15_000

const journalKey = (cwd: string) => ['beads', 'journal', cwd] as const

export function useJournal(cwd: string) {
  return useQuery({
    queryKey: journalKey(cwd),
    queryFn: async () => {
      const result = await commands.bdJournal(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    // Nothing new arrives while the journal is off; turning it on
    // invalidates the query.
    refetchInterval: query =>
      query.state.data?.enabled === false ? false : JOURNAL_REFRESH_MS,
  })
}

export function useEnableJournal(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const result = await commands.bdJournalEnable(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: journalKey(cwd) }),
  })
}
