/**
 * ProjectsView — «All projects»: every known workspace with its
 * open / in-progress / blocked counts, in the rail's order.
 *
 * Opening this view loads each workspace's issue dataset under the
 * same query key the workspace itself uses (`['beads', 'list', path,
 * {}]`), so switching to a project afterwards shows its list at once
 * and the rail gets its counts. Inactive entries are dropped by
 * TanStack Query's normal garbage collection.
 */
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { useBeadList } from '@/hooks/useBeadList'
import {
  useOrderedWorkspaces,
  type DisplayWorkspace,
} from '@/hooks/useWorkspaceEntries'
import { formatBdError } from '@/lib/error-format'
import { workspaceCounts } from '@/lib/workspace-counts'
import { openWorkspace } from '@/lib/workspace-actions'
import { logger } from '@/lib/logger'
import { initials } from '@/store/workspace-prefs-store'
import { useWorkspaceStore } from '@/store/workspace-store'

export function ProjectsView({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const { workspaces, isLoading } = useOrderedWorkspaces(cwd)

  return (
    <section
      data-testid="projects-view"
      aria-busy={isLoading}
      className="flex flex-col gap-2 overflow-y-auto p-4"
    >
      <div
        role="table"
        aria-label={t('projects.label')}
        className="flex flex-col"
      >
        <div
          role="row"
          className="grid grid-cols-[minmax(0,1fr)_80px_80px_80px_96px] gap-2 border-b border-[color:var(--border)] px-2 pb-1 text-[11px] uppercase tracking-wide text-[color:var(--muted-foreground)]"
        >
          <span role="columnheader">{t('projects.columns.project')}</span>
          <span role="columnheader" className="text-right">
            {t('projects.columns.open')}
          </span>
          <span role="columnheader" className="text-right">
            {t('projects.columns.inProgress')}
          </span>
          <span role="columnheader" className="text-right">
            {t('projects.columns.blocked')}
          </span>
          <span role="columnheader" />
        </div>
        {workspaces.map(ws => (
          <ProjectRow
            key={ws.entry.path}
            workspace={ws}
            active={ws.entry.path === cwd}
          />
        ))}
      </div>
    </section>
  )
}

function ProjectRow({
  workspace,
  active,
}: {
  workspace: DisplayWorkspace
  active: boolean
}) {
  const { t } = useTranslation()
  const path = workspace.entry.path
  const list = useBeadList(path)
  const counts = list.data ? workspaceCounts(list.data) : null
  const cell = (n: number | undefined) => (
    <span role="cell" className="text-right tabular-nums">
      {n ?? '–'}
    </span>
  )

  return (
    <div
      role="row"
      data-testid="projects-row"
      data-workspace-path={path}
      className="grid grid-cols-[minmax(0,1fr)_80px_80px_80px_96px] items-center gap-2 border-b border-[color:var(--border)] px-2 py-2 text-[13px]"
    >
      <span role="cell" className="flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className="w-6 shrink-0 text-center">
          {workspace.emoji ?? initials(workspace.entry.name)}
        </span>
        <span className="min-w-0">
          <span className="block truncate font-medium">{workspace.label}</span>
          <span className="block truncate font-mono text-[11px] text-[color:var(--muted-foreground)]">
            {list.error != null
              ? t('projects.loadFailed', { error: formatBdError(list.error) })
              : path}
          </span>
        </span>
      </span>
      {cell(counts?.open)}
      {cell(counts?.inProgress)}
      {cell(counts?.blocked)}
      <span role="cell" className="text-right">
        {active ? (
          <span className="text-[11px] text-[color:var(--muted-foreground)]">
            {t('projects.current')}
          </span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            data-testid="projects-open"
            onClick={() => {
              openWorkspace(path)
                .then(() => useWorkspaceStore.getState().setActiveView('list'))
                .catch((error: unknown) => {
                  logger.error('openWorkspace failed', { error })
                })
            }}
          >
            {t('projects.open')}
          </Button>
        )}
      </span>
    </div>
  )
}
