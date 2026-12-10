/**
 * WorktreeListView — read-only list of the repository's git worktrees.
 *
 * Backed by `bd worktree list --json` (`commands.bdWorktreeList`): one
 * row per worktree with its branch (or detached HEAD), how it reaches
 * the beads database, and its path. The row of the open workspace is
 * marked as current. Creating and removing worktrees stays in the CLI.
 */
import { useQuery } from '@tanstack/react-query'
import { Trans, useTranslation } from 'react-i18next'
import { GitBranch, RefreshCw } from 'lucide-react'
import { commands } from '@/lib/tauri-bindings'
import type { WorktreeEntry } from '@/lib/bindings'
import { formatError } from '@/lib/error-format'
import { EmptyState } from '@/components/atoms'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

export interface WorktreeListViewProps {
  /** Repository root passed to `bd worktree list`. */
  cwd: string
}

/** Beads states bd 1.3.4 reports; anything else renders verbatim. */
const BEADS_STATE_KEYS: Record<string, string> = {
  shared: 'beads.views.worktree.beadsState.shared',
  redirect: 'beads.views.worktree.beadsState.redirect',
  local: 'beads.views.worktree.beadsState.local',
  none: 'beads.views.worktree.beadsState.none',
}

function WorktreeRow({ entry }: { entry: WorktreeEntry }) {
  const { t } = useTranslation()
  const state = entry.beadsState
  const stateKey = BEADS_STATE_KEYS[state]
  const stateLabel = stateKey ? t(stateKey) : state
  return (
    <li
      data-testid="worktree-row"
      data-worktree-path={entry.path}
      data-current={entry.isCurrent ? 'true' : 'false'}
      aria-current={entry.isCurrent ? 'true' : undefined}
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-b border-[color:var(--border)] px-4 py-2"
    >
      <GitBranch
        aria-hidden="true"
        className="size-4 text-[color:var(--muted-foreground)]"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <span
            dir="auto"
            className="truncate text-sm font-medium text-[color:var(--foreground)] [text-align:match-parent]"
          >
            {entry.name}
          </span>
          {entry.isMain ? (
            <Badge variant="secondary">{t('beads.views.worktree.main')}</Badge>
          ) : null}
          {entry.isCurrent ? (
            <Badge data-testid="worktree-current">
              {t('beads.views.worktree.current')}
            </Badge>
          ) : null}
        </div>
        <span
          dir="ltr"
          title={entry.path}
          className="truncate font-mono text-xs [text-align:match-parent] text-[color:var(--muted-foreground)]"
        >
          {entry.path}
        </span>
      </div>
      <div className="flex flex-col items-end gap-0.5 text-xs">
        <span
          data-testid="worktree-branch"
          dir={entry.branch ? 'ltr' : undefined}
          className="font-mono text-[color:var(--foreground)]"
        >
          {entry.branch || t('beads.views.worktree.detached')}
        </span>
        <span
          data-testid="worktree-beads-state"
          data-beads-state={state}
          className="text-[color:var(--muted-foreground)]"
        >
          {stateLabel}
        </span>
      </div>
    </li>
  )
}

export function WorktreeListView({ cwd }: WorktreeListViewProps) {
  const { t } = useTranslation()
  // Under the `beads` prefix so the window-focus / watcher
  // invalidation refreshes it together with every other bd query.
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ['beads', 'worktrees', cwd],
    queryFn: async () => {
      const result = await commands.bdWorktreeList(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  const entries = data ?? []

  return (
    <section
      data-testid="worktree-view"
      aria-label={t('beads.views.worktree.title')}
      aria-busy={isLoading ? 'true' : undefined}
      className="flex h-full min-h-0 flex-col bg-[color:var(--background)] text-[color:var(--foreground)]"
    >
      <div className="flex items-center justify-between border-b border-[color:var(--border)] px-4 py-2 text-xs text-[color:var(--muted-foreground)]">
        <span data-testid="worktree-count">
          {data
            ? t('beads.views.worktree.count', { count: entries.length })
            : null}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="worktree-refresh"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          <RefreshCw aria-hidden="true" />
          {t('beads.views.worktree.refresh')}
        </Button>
      </div>
      {isLoading ? (
        <div
          data-testid="worktree-loading"
          className="flex min-h-0 flex-1 flex-col"
        >
          {[0, 1, 2].map(i => (
            <div
              key={i}
              data-testid="worktree-skeleton"
              className="m-2 h-9 rounded-[var(--radius)] bg-[color:var(--surface-high)]"
            />
          ))}
        </div>
      ) : error ? (
        <div
          data-testid="worktree-error"
          role="alert"
          className="flex flex-col gap-1 p-4 text-sm"
        >
          <span className="font-medium text-[color:var(--danger)]">
            {t('beads.views.worktree.error')}
          </span>
          <span className="font-mono text-xs text-[color:var(--muted-foreground)]">
            {formatError(error)}
          </span>
        </div>
      ) : entries.length === 0 ? (
        <div
          data-testid="worktree-empty"
          className="flex flex-1 items-center justify-center"
        >
          <EmptyState
            icon={GitBranch}
            title={t('beads.views.worktree.empty.title')}
            body={
              <Trans
                i18nKey="beads.views.worktree.empty.body"
                components={{ code: <code dir="ltr" className="font-mono" /> }}
              />
            }
          />
        </div>
      ) : (
        <ul
          data-testid="worktree-list"
          className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        >
          {entries.map(entry => (
            <WorktreeRow key={entry.path} entry={entry} />
          ))}
        </ul>
      )}
    </section>
  )
}
