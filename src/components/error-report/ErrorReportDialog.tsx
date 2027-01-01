/**
 * Error report (wave 2027 B8): Collier puts together what helps to
 * find a problem (versions, a crash, the last errors), shows all of
 * it and sends nothing. The user can edit the text, copy it, save it
 * or open a GitHub issue with it.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { save as saveDialog } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { LoadingRows } from '@/components/atoms/LoadingRows'
import { commands } from '@/lib/tauri-bindings'
import { formatBdError } from '@/lib/error-format'
import { recentErrors } from '@/lib/recent-errors'
import { useWorkspaceStore } from '@/store/workspace-store'
import { issueUrl, MAX_URL_BODY } from './issue-url'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A crash of the interface, when the report is about one. */
  crash?: string
}

export function ErrorReportDialog({ open, onOpenChange, crash }: Props) {
  const { t } = useTranslation()
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    let live = true
    void commands
      .buildErrorReport({
        recent_errors: recentErrors(),
        crash: crash ?? null,
        view: useWorkspaceStore.getState().activeView,
      })
      .then(result => {
        if (!live) return
        if (result.status === 'ok') setText(result.data)
        else setFailed(formatBdError(result.error))
      })
    return () => {
      live = false
      setText(null)
      setFailed(null)
    }
  }, [open, crash])

  const copy = async () => {
    if (text === null) return
    await navigator.clipboard.writeText(text)
    toast.success(t('errorReport.copied'))
  }

  const saveToFile = async () => {
    if (text === null) return
    const file = await saveDialog({
      defaultPath: 'collier-error-report.md',
      filters: [{ name: 'Markdown', extensions: ['md', 'txt'] }],
    })
    if (typeof file !== 'string') return
    const result = await commands.saveErrorReport(file, text)
    if (result.status === 'error') {
      toast.error(t('errorReport.saveFailed'), {
        description: formatBdError(result.error),
      })
      return
    }
    toast.success(t('errorReport.saved'))
  }

  const openIssue = async () => {
    if (text === null) return
    if (text.length > MAX_URL_BODY) {
      await navigator.clipboard.writeText(text)
      toast.info(t('errorReport.pasteHint'))
    }
    await openUrl(issueUrl(t('errorReport.issueTitle'), text))
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="error-report-dialog" className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('errorReport.title')}</DialogTitle>
          <DialogDescription>{t('errorReport.description')}</DialogDescription>
        </DialogHeader>
        {failed !== null ? (
          <p role="alert" className="text-ui text-[color:var(--danger)]">
            {failed}
          </p>
        ) : text === null ? (
          <LoadingRows rows={4} />
        ) : (
          <textarea
            data-testid="error-report-text"
            aria-label={t('errorReport.textLabel')}
            value={text}
            onChange={e => setText(e.target.value)}
            spellCheck={false}
            className="h-72 w-full resize-none rounded-[var(--radius)] border border-[color:var(--border)] bg-[color:var(--background)] p-2 font-mono text-2xs text-[color:var(--foreground)]"
          />
        )}
        <DialogFooter className="gap-2 sm:justify-between">
          <Button
            type="button"
            variant="outline"
            disabled={text === null}
            onClick={() => void openIssue()}
            data-testid="error-report-issue"
          >
            {t('errorReport.openIssue')}
          </Button>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={text === null}
              onClick={() => void saveToFile()}
              data-testid="error-report-save"
            >
              {t('errorReport.save')}
            </Button>
            <Button
              type="button"
              disabled={text === null}
              onClick={() => void copy()}
              data-testid="error-report-copy"
            >
              {t('errorReport.copy')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
