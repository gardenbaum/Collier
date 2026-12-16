/**
 * ProjectsView — «All projects»: every known workspace with its
 * open / in-progress / blocked counts, in the rail's order.
 *
 * The active workspace's counts come from its issue dataset, so they
 * follow every watcher batch. Every other workspace shows a compact
 * Rust summary (`bd_workspace_summary`, Native-01 D02): no issue list
 * of an inactive workspace is loaded into the cache. A failing
 * workspace shows its error without holding up the others; the time
 * of each summary is shown, and «Refresh» takes new ones.
 */
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { useQueryClient } from '@tanstack/react-query'
import { useBeadList } from '@/hooks/useBeadList'
import { useWorkspaceSummary } from '@/hooks/useWorkspaceSummary'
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
  const queryClient = useQueryClient()

  return (
    <section
      data-testid="projects-view"
      aria-busy={isLoading}
      className="flex flex-col gap-2 overflow-y-auto p-4"
    >
      <div className="flex justify-end">
        <Button
          size="sm"
          variant="outline"
          data-testid="projects-refresh"
          onClick={() => {
            void queryClient.invalidateQueries({
              queryKey: ['beads', 'summary'],
            })
          }}
        >
          {t('projects.refresh')}
        </Button>
      </div>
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

interface RowCounts {
  counts: { open: number; inProgress: number; blocked: number } | null
  error: unknown
  /** When the counts were taken (summaries only). */
  takenAtMs: number | null
}

/** Counts of the open workspace, from its live issue dataset. */
function useActiveCounts(path: string): RowCounts {
  const list = useBeadList(path)
  return {
    counts: list.data ? workspaceCounts(list.data) : null,
    error: list.error,
    takenAtMs: null,
  }
}

/** Counts of another workspace, from its Rust summary. */
function useSummaryCounts(path: string): RowCounts {
  const summary = useWorkspaceSummary(path)
  return {
    counts: summary.data ?? null,
    error: summary.error,
    takenAtMs: summary.data?.takenAtMs ?? null,
  }
}

function ProjectRow({
  workspace,
  active,
}: {
  workspace: DisplayWorkspace
  active: boolean
}) {
  return active ? (
    <ActiveProjectRow workspace={workspace} />
  ) : (
    <OtherProjectRow workspace={workspace} />
  )
}

function ActiveProjectRow({ workspace }: { workspace: DisplayWorkspace }) {
  const row = useActiveCounts(workspace.entry.path)
  return <ProjectRowView workspace={workspace} active row={row} />
}

function OtherProjectRow({ workspace }: { workspace: DisplayWorkspace }) {
  const row = useSummaryCounts(workspace.entry.path)
  return <ProjectRowView workspace={workspace} active={false} row={row} />
}

function ProjectRowView({
  workspace,
  active,
  row,
}: {
  workspace: DisplayWorkspace
  active: boolean
  row: RowCounts
}) {
  const { t, i18n } = useTranslation()
  const path = workspace.entry.path
  const { counts, error, takenAtMs } = row
  const cell = (n: number | undefined) => (
    <span role="cell" className="text-right tabular-nums">
      {n ?? '–'}
    </span>
  )
  const subtitle =
    error != null
      ? t('projects.loadFailed', { error: formatBdError(error) })
      : takenAtMs === null
        ? path
        : t('projects.takenAt', {
            path,
            time: new Intl.DateTimeFormat(i18n.language, {
              timeStyle: 'short',
            }).format(takenAtMs),
          })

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
            {subtitle}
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
