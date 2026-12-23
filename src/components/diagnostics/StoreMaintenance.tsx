/**
 * Store size and «Clean up store» for the current workspace
 * (Collier-lvg). bd's embedded Dolt store grows with every write until
 * a garbage collection, and reads slow down with it (Collier-qtc).
 * `bd gc --skip-decay` deletes no issue but squashes Dolt commits older
 * than 30 days, so it runs only after a second click. Server modes
 * manage their own storage and show nothing here. «Back up first»
 * leads to the backup view (wave «Sicherheitsnetz und Vorlagen»).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { commands } from '@/lib/tauri-bindings'
import { formatBdError } from '@/lib/error-format'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'

const mb = (value: number | null) => (value ?? 0).toFixed(1)

function openBackup() {
  useUIStore.getState().setDiagnosticsOpen(false)
  useWorkspaceStore.getState().setActiveView('safety')
}

export function StoreMaintenance({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const [confirming, setConfirming] = useState(false)
  const size = useQuery({
    queryKey: ['diagnostics', 'store', cwd],
    queryFn: async () => {
      const result = await commands.bdStoreSize(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
  const gc = useMutation({
    mutationFn: async () => {
      const result = await commands.bdGc(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: outcome => {
      setConfirming(false)
      void size.refetch()
      toast.success(
        t('diagnostics.store.done', {
          before: mb(outcome.beforeMb),
          after: mb(outcome.afterMb),
        })
      )
    },
    onError: error => toast.error(formatBdError(error)),
  })

  const sizeMb = size.data?.sizeMb
  if (sizeMb === null || sizeMb === undefined) return null

  return (
    <div
      data-testid="diagnostics-store"
      className="flex flex-col gap-1 text-[12px]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span>{t('diagnostics.store.size', { size: mb(sizeMb) })}</span>
        {confirming ? (
          <>
            <Button
              size="sm"
              variant="destructive"
              data-testid="diagnostics-store-confirm"
              disabled={gc.isPending}
              onClick={() => gc.mutate()}
            >
              {gc.isPending
                ? t('diagnostics.store.running')
                : t('diagnostics.store.confirm')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              data-testid="diagnostics-store-cancel"
              disabled={gc.isPending}
              onClick={() => setConfirming(false)}
            >
              {t('beads.common.cancel')}
            </Button>
            <Button
              size="sm"
              variant="outline"
              data-testid="diagnostics-store-backup"
              disabled={gc.isPending}
              onClick={openBackup}
            >
              {t('diagnostics.store.backupFirst')}
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            data-testid="diagnostics-store-clean"
            onClick={() => setConfirming(true)}
          >
            {t('diagnostics.store.clean')}
          </Button>
        )}
      </div>
      <p className="text-[color:var(--muted-foreground)]">
        {t(confirming ? 'diagnostics.store.warning' : 'diagnostics.store.hint')}
      </p>
    </div>
  )
}
