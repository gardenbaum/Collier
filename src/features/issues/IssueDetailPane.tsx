/**
 * IssueDetailPane — the detail beside the table (Work-01 B).
 *
 * Not modal: the table stays usable, and j/k move the cursor while
 * the pane follows it. The pane is a labelled region
 * (`data-detail-pane`): Enter or Tab moves focus in, Escape inside it
 * returns focus to the cursor row (the keyboard hook does that), and
 * the close button or Escape in the table closes it. Narrow windows
 * use `IssueDetailDrawer` instead.
 *
 * The test ids are the drawer's (`issue-detail-drawer`,
 * `issue-detail-close`) so the E2E helpers work with both forms.
 */
import { useEffect, useId } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { IssueTabBar, IssueTabConfirm } from './IssueTabBar'
import { IssueDetailView } from './IssueDetailView'
import { Button } from '@/components/ui/button'
import { issueShowQuery, neighbourIds } from '@/lib/issue-show-query'
import { activeRowNavigator } from '@/lib/row-navigator'
import { tabsOf, useIssueTabsStore } from '@/store/issue-tabs-store'

/** Rows prefetched on each side of the open issue. */
const PREFETCH_RADIUS = 2

export interface IssueDetailPaneProps {
  cwd: string
  issueId: string
  onClose: () => void
  onOpenIssue?: (id: string) => void
}

export function IssueDetailPane({
  cwd,
  issueId,
  onClose,
  onOpenIssue,
}: IssueDetailPaneProps) {
  const { t } = useTranslation()
  const titleId = useId()
  const queryClient = useQueryClient()

  // The detail follows the cursor, so the next j/k lands on one of
  // these: prefetched, the switch renders once instead of twice.
  // Served from the watcher snapshot, a prefetch costs a few ms.
  // The open tabs too (Tempo-01 package 7): Ctrl+Tab lands on them.
  useEffect(() => {
    const ids = activeRowNavigator()?.ids() ?? []
    const tabs = tabsOf(useIssueTabsStore.getState(), cwd).tabs.map(
      tab => tab.id
    )
    const near = new Set([
      ...neighbourIds(ids, issueId, PREFETCH_RADIUS),
      ...tabs,
    ])
    near.delete(issueId)
    for (const id of near) {
      void queryClient.prefetchQuery(issueShowQuery(queryClient, cwd, id))
    }
  }, [queryClient, cwd, issueId])
  return (
    <section
      data-testid="issue-detail-drawer"
      data-detail-pane="true"
      data-detail-form="pane"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="flex h-full min-w-0 flex-col overflow-x-hidden overflow-y-auto border-l border-[color:var(--border)] bg-[color:var(--drawer)] text-[color:var(--foreground)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[color:var(--ring)]"
    >
      <div className="sticky top-0 z-10 flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[color:var(--border)] bg-[color:var(--card)] pr-2 pl-3">
        <IssueTabBar cwd={cwd} issueId={issueId} titleId={titleId} />
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={onClose}
          aria-label={t('beads.issueDetail.closePane')}
          title={t('beads.issueDetail.closePane')}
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
    </section>
  )
}
