/**
 * More repositories in one view (wave 2027 A4, `bd repo`): other beads
 * folders whose issues `bd repo sync` imports into this workspace, each
 * with its own prefix. Removing one takes its imported issues out of
 * this workspace again; the other folder keeps them. Rust side:
 * `src-tauri/src/beads/repos.rs`.
 */
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { commands } from '@/lib/tauri-bindings'
import { formatError } from '@/lib/error-format'

const reposKey = (cwd: string) => ['beads', 'repos', cwd] as const

export function OtherRepositories({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState<string | null>(null)
  const repos = useQuery({
    queryKey: reposKey(cwd),
    queryFn: async () => {
      const result = await commands.bdRepos(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  /** Run one bd repo call; a change re-reads the issues too. */
  const act = async <T,>(
    call: () => Promise<
      { status: 'ok'; data: T } | { status: 'error'; error: unknown }
    >,
    success: (data: T) => string
  ) => {
    setBusy(true)
    try {
      const result = await call()
      if (result.status === 'error') {
        toast.error(formatError(result.error))
        return
      }
      toast.success(success(result.data))
      await queryClient.invalidateQueries({ queryKey: ['beads'] })
    } finally {
      setBusy(false)
    }
  }

  const add = async () => {
    const picked = await openDialog({ directory: true, multiple: false })
    if (typeof picked !== 'string') return
    await act(
      () => commands.bdRepoAdd(cwd, picked),
      () => t('beads.repos.added', { path: picked })
    )
  }

  const additional = repos.data?.additional ?? []
  return (
    <section
      data-testid="connections-repos"
      aria-labelledby="connections-repos-title"
      className="flex flex-col gap-3 rounded-[var(--radius)] border border-[color:var(--border)] p-3 text-[12px]"
    >
      <h2 id="connections-repos-title" className="text-[13px] font-semibold">
        {t('beads.repos.title')}
      </h2>
      <p className="text-[color:var(--muted-foreground)]">
        {t('beads.repos.hint')}
      </p>
      {repos.error ? (
        <p role="alert" className="text-[color:var(--danger)]">
          {formatError(repos.error)}
        </p>
      ) : null}
      {repos.data && additional.length === 0 ? (
        <p
          data-testid="repos-empty"
          className="text-[color:var(--muted-foreground)]"
        >
          {t('beads.repos.empty')}
        </p>
      ) : null}
      {additional.length > 0 ? (
        <ul className="flex flex-col divide-y divide-[color:var(--border)]">
          {additional.map(path => (
            <li
              key={path}
              data-testid="repo-row"
              className="flex flex-wrap items-center gap-2 py-1.5"
            >
              <span className="min-w-0 flex-1 font-mono break-all">{path}</span>
              {confirming === path ? (
                <>
                  <span className="text-[color:var(--danger)]">
                    {t('beads.repos.removeWarning')}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    data-testid="repo-remove-confirm"
                    onClick={() => {
                      setConfirming(null)
                      void act(
                        () => commands.bdRepoRemove(cwd, path),
                        count => t('beads.repos.removed', { count, path })
                      )
                    }}
                  >
                    {t('beads.repos.removeConfirm')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirming(null)}
                  >
                    {t('beads.common.cancel')}
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  data-testid="repo-remove"
                  onClick={() => setConfirming(path)}
                >
                  {t('beads.repos.remove')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || !repos.data}
          data-testid="repo-add"
          onClick={() => void add()}
        >
          {t('beads.repos.add')}
        </Button>
        {additional.length > 0 ? (
          <Button
            type="button"
            size="sm"
            disabled={busy}
            data-testid="repo-sync"
            onClick={() =>
              void act(
                () => commands.bdRepoSync(cwd),
                outcome =>
                  t('beads.repos.synced', {
                    count: outcome.imported,
                    repos: outcome.synced,
                  })
              )
            }
          >
            {t('beads.repos.sync')}
          </Button>
        ) : null}
      </div>
    </section>
  )
}
