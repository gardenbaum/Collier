/**
 * Safety net of a workspace (wave «Sicherheitsnetz und Vorlagen»,
 * package 1): Dolt backups (`bd backup`), JSONL export and import
 * (`bd export`, `bd import`) and bd's health checks (`bd doctor`).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

const backupKey = (cwd: string) => ['beads', 'backup', cwd] as const

export function useBackupStatus(cwd: string) {
  return useQuery({
    queryKey: backupKey(cwd),
    queryFn: async () => {
      const result = await commands.bdBackupStatus(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

/** Backs up now; `destination` first points bd at a new folder. */
export function useBackupSync(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (destination: string | null) => {
      const result = await commands.bdBackupSync(cwd, destination)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: status => queryClient.setQueryData(backupKey(cwd), status),
  })
}

export function useExportJsonl(cwd: string) {
  return useMutation({
    mutationFn: async ({
      file,
      includeMemories,
    }: {
      file: string
      includeMemories: boolean
    }) => {
      const result = await commands.bdExportJsonl(cwd, file, includeMemories)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

export function useImportJsonl(cwd: string) {
  return useMutation({
    mutationFn: async ({ file, dryRun }: { file: string; dryRun: boolean }) => {
      const result = await commands.bdImportJsonl(cwd, file, dryRun)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

export function useDoctor(cwd: string) {
  return useMutation({
    mutationFn: async () => {
      const result = await commands.bdDoctor(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}

/** `file:///a/b` → `/a/b`; other URLs (DoltHub) stay as they are. */
export function displayDestination(url: string): string {
  if (!url.startsWith('file://')) return url
  try {
    return decodeURIComponent(url.slice('file://'.length))
  } catch {
    return url.slice('file://'.length)
  }
}

/** What `bd compact --days` would squash (wave «Collier verbindet», package 5). */
export function useCompactPreview(cwd: string) {
  return useMutation({
    mutationFn: async (days: number) => {
      const result = await commands.bdCompactPreview(cwd, days)
      if (result.status === 'ok') return { days, preview: result.data }
      throw result.error
    },
  })
}

/** Backs up, then squashes the history older than `days`. */
export function useCompactHistory(cwd: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (days: number) => {
      const result = await commands.bdCompactHistory(cwd, days)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['beads'] }),
  })
}

/** Closed issues `bd admin compact` would summarize. */
export function useCompactCandidates(cwd: string) {
  return useQuery({
    queryKey: ['beads', 'compact-candidates', cwd],
    queryFn: async () => {
      const result = await commands.bdCompactCandidates(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
}
