/**
 * SchemaGateDialog — bd 1.5 refuses a 1.4 database until its schema is
 * migrated, one way (older bd releases cannot open it afterwards), or
 * a newer bd already migrated it and the installed bd is too old.
 *
 * Collier never migrates on its own: the dialog explains the choice,
 * asks for an explicit confirmation and backs `.beads` up before it
 * runs `bd migrate schema` (`beads::migrate`). A remote-backed database
 * is migrated on one clone only; every other clone pulls.
 */
import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { commands } from '@/lib/tauri-bindings'
import { bdInfoQueryKey, useBdInfo } from '@/hooks/useBdInfo'
import type { SchemaGate } from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import { closeWorkspace } from '@/lib/workspace-actions'
import { BootstrapDialog } from './BootstrapDialog'

type Busy = null | 'migrate' | 'adopt' | 'recheck'

export function SchemaGateDialog({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const detect = useBdInfo(cwd)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)

  const gate = detect.data?.schema_gate ?? null
  if (!gate) return null

  const recheck = async () => {
    await queryClient.invalidateQueries({ queryKey: bdInfoQueryKey(cwd) })
    await queryClient.invalidateQueries({ queryKey: ['beads'] })
  }

  const run = async (
    kind: Exclude<Busy, null>,
    action: () => Promise<void>
  ) => {
    setBusy(kind)
    setError(null)
    try {
      await action()
    } finally {
      setBusy(null)
    }
  }

  const migrate = (g: Extract<SchemaGate, { kind: 'consent' }>) =>
    run('migrate', async () => {
      const result = await commands.bdMigrateSchema(
        cwd,
        g.proxied || g.remote_backed,
        g.remote_backed
      )
      if (result.status === 'error') {
        setError(formatBdError(result.error))
        return
      }
      const { backup_path, push_error } = result.data
      if (push_error) {
        toast.warning(
          t('beads.schemaGate.migratedPushFailed', {
            backup: backup_path,
            error: push_error,
          })
        )
      } else {
        toast.success(t('beads.schemaGate.migrated', { backup: backup_path }))
      }
      await recheck()
    })

  const adopt = () =>
    run('adopt', async () => {
      const result = await commands.bdMigrateAdopt(cwd)
      if (result.status === 'error') {
        setError(formatBdError(result.error))
        return
      }
      await recheck()
      toast.success(t('beads.schemaGate.adoptDone'))
    })

  const leave = (
    <Button
      variant="ghost"
      data-testid="schema-gate-leave"
      onClick={() => closeWorkspace()}
    >
      {t('beads.schemaGate.otherWorkspace')}
    </Button>
  )

  if (gate.kind === 'ahead') {
    return (
      <BootstrapDialog
        open
        contentTestid="schema-gate-ahead"
        title={t('beads.schemaGate.aheadTitle')}
        description={t('beads.schemaGate.aheadBody', {
          database: gate.database_version,
          bd: gate.bd_version,
        })}
        footer={
          <>
            {leave}
            <Button
              data-testid="schema-gate-recheck"
              disabled={busy !== null}
              onClick={() => void run('recheck', recheck)}
            >
              {t('beads.schemaGate.recheck')}
            </Button>
          </>
        }
      />
    )
  }

  return (
    <BootstrapDialog
      open
      contentTestid="schema-gate-consent"
      title={t('beads.schemaGate.consentTitle')}
      description={t('beads.schemaGate.consentBody', {
        from: gate.current_version,
        to: gate.required_version,
      })}
      footer={
        <>
          {leave}
          {gate.remote_backed ? (
            <Button
              variant="outline"
              data-testid="schema-gate-adopt"
              disabled={busy !== null}
              onClick={() => void adopt()}
            >
              {busy === 'adopt'
                ? t('beads.schemaGate.adopting')
                : t('beads.schemaGate.adopt')}
            </Button>
          ) : null}
          <Button
            data-testid="schema-gate-migrate"
            disabled={!confirmed || busy !== null}
            onClick={() => void migrate(gate)}
          >
            {busy === 'migrate'
              ? t('beads.schemaGate.migrating')
              : t('beads.schemaGate.migrate')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <ul className="list-disc space-y-1 pl-5 text-[color:var(--muted-foreground)]">
          <li>{t('beads.schemaGate.pointBackup')}</li>
          <li>{t('beads.schemaGate.pointOneWay')}</li>
          {gate.remote_backed ? (
            <li>{t('beads.schemaGate.pointRemote')}</li>
          ) : null}
          {gate.proxied ? <li>{t('beads.schemaGate.pointProxied')}</li> : null}
        </ul>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            data-testid="schema-gate-confirm"
            checked={confirmed}
            onChange={e => setConfirmed(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            {gate.remote_backed
              ? t('beads.schemaGate.confirmRemote')
              : t('beads.schemaGate.confirm')}
          </span>
        </label>
        {error ? (
          <p role="alert" className="text-[color:var(--destructive)]">
            {error}
          </p>
        ) : null}
      </div>
    </BootstrapDialog>
  )
}
