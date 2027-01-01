/**
 * Mounts the error report for the main window (palette, Help, the
 * notice after a crash of the last run).
 */
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { useUIStore } from '@/store/ui-store'
import { commands } from '@/lib/tauri-bindings'
import { ErrorReportDialog } from './ErrorReportDialog'

export function ErrorReportHost() {
  const { t } = useTranslation()
  const report = useUIStore(state => state.errorReport)

  // Crash protection (wave 2027 B8): after a crash of the last run,
  // offer a report once. Nothing is sent by itself.
  useEffect(() => {
    void commands.takeLastPanic().then(panic => {
      if (panic === null) return
      toast.warning(t('errorReport.lastRunCrashed'), {
        duration: Infinity,
        action: {
          label: t('errorReport.create'),
          onClick: () => useUIStore.getState().setErrorReport({}),
        },
      })
    })
  }, [t])

  return (
    <ErrorReportDialog
      open={report !== null}
      crash={report?.crash}
      onOpenChange={open => {
        if (!open) useUIStore.getState().setErrorReport(null)
      }}
    />
  )
}
