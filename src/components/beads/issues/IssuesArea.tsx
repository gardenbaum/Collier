/**
 * IssuesArea — «All issues»: the filtered issues as the list or as
 * the board, with a switch between them (Collier wave «Mensch und
 * Agenten im Blick», package 1). The choice is persisted in
 * `useIssueLayoutStore`.
 */
import { useTranslation } from 'react-i18next'
import { Columns3, List } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  useIssueLayoutStore,
  type IssueLayout,
} from '@/store/issue-layout-store'
import { IssueBoardView } from './IssueBoardView'
import { IssueListView } from './IssueListView'

export interface IssuesAreaProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

export function IssuesArea({ cwd, onOpenIssue }: IssuesAreaProps) {
  const { t } = useTranslation()
  const layout = useIssueLayoutStore(s => s.layout)
  const option = (value: IssueLayout, icon: typeof List, label: string) => {
    const Icon = icon
    return (
      <button
        type="button"
        data-testid={`issue-layout-${value}`}
        aria-pressed={layout === value}
        onClick={() => useIssueLayoutStore.getState().setLayout(value)}
        className={cn(
          'flex items-center gap-1 rounded-[var(--radius)] px-2 py-0.5 text-[12px]',
          layout === value
            ? 'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)]'
            : 'text-[color:var(--muted-foreground)] hover:bg-[color:var(--sidebar-accent)]'
        )}
      >
        <Icon className="size-3.5" aria-hidden="true" />
        {label}
      </button>
    )
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="group"
        aria-label={t('beads.board.layout')}
        className="flex gap-1 px-3 pt-2"
      >
        {option('list', List, t('beads.board.asList'))}
        {option('board', Columns3, t('beads.board.asBoard'))}
      </div>
      {layout === 'board' ? (
        <IssueBoardView cwd={cwd} onOpenIssue={onOpenIssue} />
      ) : (
        <IssueListView cwd={cwd} onOpenIssue={onOpenIssue} />
      )}
    </div>
  )
}
