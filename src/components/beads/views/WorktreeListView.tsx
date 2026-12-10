/**
 * WorktreeListView — read-only list of worktrees.
 *
 * bd 1.0.5 has no `worktree` subcommand; v1 ships as an empty state.
 * v2 will render `git worktree list` style info once `bd worktree` ships.
 */
import { GitBranch } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { EmptyState } from '@/components/atoms'

export interface WorktreeListViewProps {
  /** Repository root (unused for v1). */
  cwd: string
}

export function WorktreeListView({ cwd: _cwd }: WorktreeListViewProps) {
  const { t } = useTranslation()
  return (
    <section
      data-testid="worktree-view"
      aria-label={t('beads.views.worktree.title')}
      className="flex h-full flex-col"
    >
      <div
        data-testid="worktree-empty"
        className="flex flex-1 items-center justify-center"
      >
        <EmptyState
          icon={GitBranch}
          title={t('beads.views.worktree.empty.title')}
          body={t('beads.views.worktree.empty.body')}
        />
      </div>
    </section>
  )
}
