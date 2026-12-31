/**
 * StoreSizeNotice — suggests cleaning up bd's store once it is large
 * enough to slow every read down (Collier-3jg.24). It only leads to
 * «Clean up store» in the diagnostics: `bd gc` also squashes old Dolt
 * history, so it never runs on its own.
 */
import { useTranslation } from 'react-i18next'
import { Database, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useStoreSize } from '@/hooks/useStoreSize'
import { STORE_HINT_MB, useStoreHintStore } from '@/store/store-hint-store'
import { useUIStore } from '@/store/ui-store'

export function StoreSizeNotice({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const dismissedAt = useStoreHintStore(s => s.dismissedAtMb[cwd] ?? 0)
  const sizeMb = useStoreSize(cwd).data?.sizeMb ?? 0
  if (sizeMb < dismissedAt + STORE_HINT_MB) return null
  return (
    <div
      role="status"
      data-testid="store-size-notice"
      className="flex shrink-0 items-center gap-2 border-b border-[color:var(--border)] bg-[color:var(--secondary)] px-6 py-1.5 text-[12px] text-[color:var(--muted-foreground)]"
    >
      <Database className="size-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1">
        {t('diagnostics.store.notice', { size: Math.round(sizeMb) })}
      </p>
      <Button
        size="sm"
        variant="outline"
        data-testid="store-size-notice-open"
        onClick={() => useUIStore.getState().setDiagnosticsOpen(true)}
      >
        {t('diagnostics.store.noticeOpen')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t('diagnostics.store.noticeDismiss')}
        data-testid="store-size-notice-dismiss"
        onClick={() => useStoreHintStore.getState().dismiss(cwd, sizeMb)}
      >
        <X className="size-3.5" aria-hidden />
      </Button>
    </div>
  )
}
