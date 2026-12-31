/**
 * GitHub bridge (wave «Collier verbindet», package 1): `bd github`
 * status, repository link and sync. See `src-tauri/src/beads/github.rs`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { GithubConflict, GithubDirection } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'

const statusKey = (cwd: string) => ['beads', 'github', 'status', cwd] as const

export function useGithubStatus(cwd: string) {
  return useQuery({
    queryKey: statusKey(cwd),
    queryFn: async () => {
      const result = await commands.bdGithubStatus(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

export function useGithubSetRepository(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (repository: string) => {
      const result = await commands.bdGithubSetRepository(
        cwd,
        repository.trim()
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: status => queryClient.setQueryData(statusKey(cwd), status),
  })
}

export interface GithubSyncInput {
  direction: GithubDirection
  conflict: GithubConflict
  dryRun: boolean
  issues: string[]
}

export function useGithubSync(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({
      direction,
      conflict,
      dryRun,
      issues,
    }: GithubSyncInput) => {
      const result = await commands.bdGithubSync(
        cwd,
        direction,
        conflict,
        dryRun,
        issues
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: outcome => {
      if (!outcome.dryRun)
        void queryClient.invalidateQueries({ queryKey: ['beads'] })
    },
  })
}

/** `Collier-a1, Collier-b2` or one per line → ids, duplicates dropped. */
export function parseIssueIds(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map(id => id.trim())
        .filter(Boolean)
    ),
  ]
}

/** `https://github.com/o/r/issues/12` → `o/r#12`; other refs: null. */
export function githubIssueLabel(ref: string): string | null {
  const match = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(
    ref.trim()
  )
  return match ? `${match[1]}#${match[2]}` : null
}
