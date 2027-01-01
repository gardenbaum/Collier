/**
 * WorkspaceRail — a narrow strip at the left edge with one button per
 * known workspace (emoji or initials), so switching is one click.
 *
 * Each button shows how many issues are still open in that workspace,
 * read from the cached facets (`['beads', 'facets', path]`):
 * the active workspace always has it, others once they were opened
 * or loaded by "All projects". The rail never starts a bd call for a
 * workspace that isn't active.
 *
 * Right-click (or the pencil in the edit dialog) sets a custom name
 * and emoji and moves the workspace up or down; see
 * `src/store/workspace-prefs-store.ts`.
 */
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, LayoutGrid } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useCachedFacets } from '@/hooks/useIssueFacets'
import {
  useOrderedWorkspaces,
  type DisplayWorkspace,
} from '@/hooks/useWorkspaceEntries'
import { openWorkspace } from '@/lib/workspace-actions'
import { logger } from '@/lib/logger'
import { useWorkspaceStore } from '@/store/workspace-store'
import { initials, useWorkspacePrefsStore } from '@/store/workspace-prefs-store'

export function WorkspaceRail() {
  const { t } = useTranslation()
  const repoPath = useWorkspaceStore(s => s.repoPath)
  const activeView = useWorkspaceStore(s => s.activeView)
  const { workspaces } = useOrderedWorkspaces(repoPath)
  const [editing, setEditing] = useState<DisplayWorkspace | null>(null)
  const paths = workspaces.map(w => w.entry.path)

  return (
    <nav
      aria-label={t('workspaceRail.label')}
      data-testid="workspace-rail"
      className="flex w-12 shrink-0 flex-col items-center gap-1.5 overflow-y-auto border-r border-[color:var(--border)] bg-[color:var(--sidebar)] py-2"
    >
      {workspaces.map(ws => (
        <RailButton
          key={ws.entry.path}
          workspace={ws}
          active={ws.entry.path === repoPath}
          onEdit={() => setEditing(ws)}
        />
      ))}
      <button
        type="button"
        data-testid="workspace-rail-projects"
        aria-label={t('workspaceRail.allProjects')}
        title={t('workspaceRail.allProjects')}
        onClick={() => useWorkspaceStore.getState().setActiveView('projects')}
        className={cn(
          'mt-auto flex size-9 items-center justify-center rounded-[var(--radius)] text-[color:var(--muted-foreground)] hover:bg-[color:var(--sidebar-accent)] hover:text-[color:var(--foreground)]',
          activeView === 'projects' &&
            'bg-[color:var(--accent)]/20 text-[color:var(--accent-text)]'
        )}
      >
        <LayoutGrid className="size-4" aria-hidden="true" />
      </button>
      {editing !== null ? (
        <EditWorkspaceDialog
          workspace={editing}
          paths={paths}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </nav>
  )
}

interface RailButtonProps {
  workspace: DisplayWorkspace
  active: boolean
  onEdit: () => void
}

function RailButton({ workspace, active, onEdit }: RailButtonProps) {
  const { t } = useTranslation()
  const path = workspace.entry.path
  // Cached data only: never load a workspace just to draw its badge,
  // and never hold its dataset in the cache (no query observer).
  const counts = useCachedFacets(path)?.summary ?? null
  const title = [
    workspace.label,
    path,
    counts === null
      ? null
      : t('workspaceRail.counts', {
          open: counts.open,
          inProgress: counts.inProgress,
          blocked: counts.blocked,
        }),
    t('workspaceRail.hint'),
  ]
    .filter(line => line !== null)
    .join('\n')

  return (
    <button
      type="button"
      data-testid="workspace-rail-item"
      data-workspace-path={path}
      data-active={active}
      aria-current={active ? 'true' : undefined}
      title={title}
      onClick={() => {
        // From «All projects», a rail click goes to that workspace's
        // overview, also for the workspace that is already active.
        const leaveProjects = () => {
          const store = useWorkspaceStore.getState()
          if (store.activeView === 'projects') store.setActiveView('status')
        }
        if (active) {
          leaveProjects()
          return
        }
        openWorkspace(path)
          .then(leaveProjects)
          .catch((error: unknown) => {
            logger.error('openWorkspace failed', { error })
          })
      }}
      onContextMenu={e => {
        e.preventDefault()
        onEdit()
      }}
      className={cn(
        'relative flex size-9 shrink-0 items-center justify-center rounded-[var(--radius)] text-ui font-semibold',
        active
          ? 'bg-[color:var(--accent)]/25 text-[color:var(--accent-text)] ring-1 ring-[color:var(--accent)]'
          : 'bg-[color:var(--sidebar-accent)] text-[color:var(--foreground)] hover:bg-[color:var(--accent)]/15'
      )}
    >
      {/* The name comes from this text, not aria-label: the visible
          initials are no part of the name (WCAG 2.5.3). */}
      <span className="sr-only">{workspace.label}</span>
      <span aria-hidden="true" className={workspace.emoji ? 'text-lg' : ''}>
        {workspace.emoji ?? initials(workspace.entry.name)}
      </span>
      {counts !== null && counts.active > 0 ? (
        <span
          data-testid="workspace-rail-count"
          aria-hidden="true"
          className="absolute -right-1 -top-1 min-w-4 rounded-full bg-[color:var(--background)] px-1 text-center text-[9px] font-medium leading-4 tabular-nums text-[color:var(--muted-foreground)] ring-1 ring-[color:var(--border)]"
        >
          {counts.active > 99 ? '99+' : counts.active}
        </span>
      ) : null}
    </button>
  )
}

interface EditWorkspaceDialogProps {
  workspace: DisplayWorkspace
  paths: readonly string[]
  onClose: () => void
}

function EditWorkspaceDialog({
  workspace,
  paths,
  onClose,
}: EditWorkspaceDialogProps) {
  const { t } = useTranslation()
  const path = workspace.entry.path
  const pref = useWorkspacePrefsStore(s => s.byPath[path])
  const [name, setName] = useState(pref?.name ?? '')
  const [emoji, setEmoji] = useState(pref?.emoji ?? '')
  const index = paths.indexOf(path)

  const save = (e: FormEvent) => {
    e.preventDefault()
    useWorkspacePrefsStore.getState().setPref(path, { name, emoji })
    onClose()
  }
  const move = (step: -1 | 1) =>
    useWorkspacePrefsStore.getState().move(path, step, paths)

  return (
    <Dialog open onOpenChange={open => (open ? undefined : onClose())}>
      <DialogContent data-testid="workspace-edit-dialog">
        <form onSubmit={save} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t('workspaceRail.edit.title')}</DialogTitle>
            <DialogDescription className="break-all font-mono text-2xs">
              {path}
            </DialogDescription>
          </DialogHeader>
          <label className="flex flex-col gap-1 text-xs">
            {t('workspaceRail.edit.name')}
            <Input
              data-testid="workspace-edit-name"
              value={name}
              placeholder={workspace.entry.name}
              onChange={e => setName(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            {t('workspaceRail.edit.emoji')}
            <Input
              data-testid="workspace-edit-emoji"
              value={emoji}
              maxLength={16}
              placeholder={initials(workspace.entry.name)}
              onChange={e => setEmoji(e.target.value)}
            />
          </label>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-[color:var(--muted-foreground)]">
              {t('workspaceRail.edit.order')}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="workspace-edit-up"
              disabled={index <= 0}
              aria-label={t('workspaceRail.edit.moveUp')}
              onClick={() => move(-1)}
            >
              <ArrowUp className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="workspace-edit-down"
              disabled={index === -1 || index >= paths.length - 1}
              aria-label={t('workspaceRail.edit.moveDown')}
              onClick={() => move(1)}
            >
              <ArrowDown className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('workspaceRail.edit.cancel')}
            </Button>
            <Button type="submit" data-testid="workspace-edit-save">
              {t('workspaceRail.edit.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
