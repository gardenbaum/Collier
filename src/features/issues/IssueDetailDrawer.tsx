import { useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { IssueTabBar, IssueTabConfirm } from './IssueTabBar'
import { IssueDetailView } from './IssueDetailView'
import { Button } from '@/components/ui/button'
import { useDialogA11y } from '@/hooks/useDialogA11y'

export interface IssueDetailDrawerProps {
  cwd: string
  issueId: string
  onClose: () => void
  onOpenIssue?: (id: string) => void
}

export function IssueDetailDrawer({
  cwd,
  issueId,
  onClose,
  onOpenIssue,
}: IssueDetailDrawerProps) {
  const { t } = useTranslation()
  const panelRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const titleId = useId()

  // M5 a11y: focus trap + restoration + Escape handling. The hook
  // mirrors what the inline implementation used to do — capture the
  // trigger on mount, focus the close button, trap Tab inside the
  // drawer, Escape closes, restore focus to the trigger on unmount —
  // but is now shared by every modal dialog in the app.
  useDialogA11y({
    panelRef,
    initialFocusRef: closeButtonRef,
    onClose,
  })

  // top-[38px]: the drawer starts below the 38px titlebar so it never
  // covers the window controls (left on macOS, right on Windows).
  // A click on the backdrop is a mouse shortcut; Escape closes the drawer
  // for the keyboard (useFocusTrap above).
  return (
    // eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-static-element-interactions
    <div
      className="fixed inset-x-0 top-[38px] bottom-0 z-40 flex justify-end bg-black/40 animate-in fade-in-0 duration-200"
      onClick={onClose}
      data-testid="issue-detail-drawer"
    >
      {/* Only stops the backdrop's click; not a control of its own. */}
      {/* eslint-disable-next-line jsx-a11y-x/click-events-have-key-events, jsx-a11y-x/no-noninteractive-element-interactions */}
      <div
        ref={panelRef}
        className="h-full w-full max-w-[480px] overflow-y-auto border-l border-[color:var(--border)] bg-[color:var(--drawer)] text-[color:var(--foreground)]"
        style={{
          backdropFilter: 'blur(24px)',
        }}
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between gap-2 pr-2 pl-3 h-10 border-b border-[color:var(--border)] bg-[color:var(--card)]">
          <IssueTabBar cwd={cwd} issueId={issueId} titleId={titleId} />
          <Button
            ref={closeButtonRef}
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label={t('beads.common.close')}
            data-testid="issue-detail-close"
          >
            <X className="size-4" />
          </Button>
        </div>
        <IssueTabConfirm cwd={cwd} />
        <IssueDetailView
          cwd={cwd}
          issueId={issueId}
          onOpenIssue={onOpenIssue}
          onDeleted={onClose}
        />
      </div>
    </div>
  )
}
