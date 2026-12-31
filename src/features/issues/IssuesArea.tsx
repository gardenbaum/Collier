/**
 * IssuesArea — «All issues»: the filtered issues as the list or as
 * the board, with a switch between them (Collier wave «Mensch und
 * Agenten im Blick», package 1). The choice is persisted in
 * `useIssueLayoutStore`.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Columns3, Filter, List, SlidersHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useInactiveHalf } from '@/lib/split-half'
import {
  useIssueLayoutStore,
  type IssueLayout,
} from '@/store/issue-layout-store'
import { IssueBoardView } from './IssueBoardView'
import { IssueListView } from './IssueListView'
import { TableSettings } from './TableSettings'
import { IssueFilterPanel } from './IssueFilterPanel'
import { usePanelFilterCount } from '@/hooks/use-panel-filter-count'
import { SegmentedButton } from '../../components/beads/SegmentedButton'

export interface IssuesAreaProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

export function IssuesArea({ cwd, onOpenIssue }: IssuesAreaProps) {
  const { t } = useTranslation()
  const liveLayout = useIssueLayoutStore(s => s.layout)
  const inactive = useInactiveHalf()
  const layout = inactive?.layout ?? liveLayout
  const [settingsOpen, setSettingsOpen] = useState(false)
  const filtersOpen = useIssueLayoutStore(s => s.filtersOpen)
  const filterCount = usePanelFilterCount()
  // An inactive split half shows its saved view; its filters are not
  // edited from here, so it only keeps the panel's space (no shift
  // when a click there activates it).
  const showFilters = inactive === null
  const option = (value: IssueLayout, icon: typeof List, label: string) => (
    <SegmentedButton
      testid={`issue-layout-${value}`}
      pressed={layout === value}
      onClick={() => useIssueLayoutStore.getState().setLayout(value)}
      icon={icon}
    >
      {label}
    </SegmentedButton>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 px-3 pt-2">
        <div
          role="group"
          aria-label={t('beads.board.layout')}
          className="flex gap-1"
        >
          {option('list', List, t('beads.board.asList'))}
          {option('board', Columns3, t('beads.board.asBoard'))}
        </div>
        {showFilters ? (
          <button
            type="button"
            data-testid="issue-filter-toggle"
            aria-expanded={filtersOpen}
            onClick={() => useIssueLayoutStore.getState().toggleFilters()}
            className={cn(
              'ml-2 flex items-center gap-1 rounded-[var(--radius)] px-2 py-0.5 text-[12px]',
              filtersOpen || filterCount > 0
                ? 'text-[color:var(--foreground)]'
                : 'text-[color:var(--muted-foreground)]',
              'hover:bg-[color:var(--sidebar-accent)]'
            )}
          >
            <Filter className="size-3.5" aria-hidden="true" />
            {t('sidebar.sections.filters')}
            {filterCount > 0 ? (
              <span
                data-testid="issue-filter-count"
                className="rounded-full bg-[color:var(--accent)]/20 px-1.5 font-mono text-[10px] text-[color:var(--accent-text)]"
              >
                {filterCount}
              </span>
            ) : null}
          </button>
        ) : null}
        {layout === 'list' ? (
          <button
            type="button"
            data-testid="table-settings-toggle"
            aria-expanded={settingsOpen}
            onClick={() => setSettingsOpen(open => !open)}
            className="ml-auto flex items-center gap-1 rounded-[var(--radius)] px-2 py-0.5 text-[12px] text-[color:var(--muted-foreground)] hover:bg-[color:var(--sidebar-accent)]"
          >
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            {t('beads.table.settings')}
          </button>
        ) : null}
      </div>
      {filtersOpen ? (
        <IssueFilterPanel
          placeholder={!showFilters}
          showClearAll={layout === 'board'}
        />
      ) : null}
      {layout === 'list' && settingsOpen ? <TableSettings /> : null}
      {layout === 'board' ? (
        <IssueBoardView cwd={cwd} onOpenIssue={onOpenIssue} />
      ) : (
        <IssueListView cwd={cwd} onOpenIssue={onOpenIssue} />
      )}
    </div>
  )
}
