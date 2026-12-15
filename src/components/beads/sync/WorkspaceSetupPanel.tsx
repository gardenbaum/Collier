/**
 * WorkspaceSetupPanel — shown instead of the views when an embedded
 * workspace has no local database yet (a fresh clone, a new machine).
 *
 * `bd bootstrap --dry-run` decides what setting up means: clone from
 * the configured Dolt remote or from `refs/dolt/data` on git origin,
 * restore a backup, import the git-tracked `.beads/issues.jsonl`, or
 * create an empty database. The panel shows bd's plan and runs
 * `bd bootstrap --yes` on request; bootstrap never deletes data.
 */
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Database } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { commands } from '@/lib/tauri-bindings'
import type { SetupPlan } from '@/lib/bindings'
import { formatError } from '@/lib/error-format'
import { logger } from '@/lib/logger'
import { setupPlanQueryKey, syncRemotesQueryKey } from '@/lib/remote-sync'

const KNOWN_ACTIONS = new Set(['sync', 'jsonl-import', 'init', 'none'])

export function WorkspaceSetupPanel({
  cwd,
  plan,
}: {
  cwd: string
  plan: SetupPlan
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const actionKey = KNOWN_ACTIONS.has(plan.action) ? plan.action : 'other'

  const handleSetup = async () => {
    setRunning(true)
    setError(null)
    try {
      const result = await commands.bdSetupRun(cwd)
      if (result.status === 'error') {
        setError(formatError(result.error))
        return
      }
      toast.success(t('beads.setup.done'))
      // The watcher attached before the database existed; attach again
      // so it watches the new store.
      await commands
        .attachWatchRepo(cwd)
        .catch(err => logger.warn('Failed to re-attach watcher', { err }))
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: setupPlanQueryKey(cwd) }),
        queryClient.invalidateQueries({ queryKey: syncRemotesQueryKey(cwd) }),
        queryClient.invalidateQueries({ queryKey: ['beads'] }),
      ])
    } catch (err) {
      logger.error('bd bootstrap crashed', { err })
      setError(formatError(err))
    } finally {
      setRunning(false)
    }
  }

  return (
    <section
      data-testid="workspace-setup"
      data-action={plan.action}
      aria-label={t('beads.setup.title')}
      className="flex flex-1 items-center justify-center p-6"
    >
      <div className="flex max-w-lg flex-col gap-3 text-sm text-[color:var(--foreground)]">
        <div className="flex items-center gap-2">
          <Database
            aria-hidden="true"
            className="size-5 text-[color:var(--muted-foreground)]"
          />
          <h2 className="text-base font-semibold">{t('beads.setup.title')}</h2>
        </div>
        <p className="text-[color:var(--muted-foreground)]">
          {t('beads.setup.body')}
        </p>
        <p data-testid="workspace-setup-plan">
          {t(`beads.setup.action.${actionKey}`)}
        </p>
        {plan.reason ? (
          <p className="font-mono text-xs break-all text-[color:var(--muted-foreground)]">
            {plan.reason}
          </p>
        ) : null}
        {error ? (
          <p
            role="alert"
            data-testid="workspace-setup-error"
            className="font-mono text-xs break-all text-[color:var(--danger)]"
          >
            {error}
          </p>
        ) : null}
        <div>
          <Button
            type="button"
            data-testid="workspace-setup-run"
            disabled={running}
            onClick={() => void handleSetup()}
          >
            {running ? t('beads.setup.running') : t('beads.setup.run')}
          </Button>
        </div>
      </div>
    </section>
  )
}
