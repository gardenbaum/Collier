/**
 * MainWindowContent — the center pane of the main window.
 *
 * Renders the active Beads view (driven by the workspace store's
 * `activeView` + the `WORKSPACE_VIEWS` enum) plus the issue detail
 * drawer as an overlay. The page-header shows the current view's
 * title; view switching happens in the consolidated Sidebar.
 *
 * State onion (per AGENTS.md): local UI → Zustand (`workspace-store`),
 * server data → TanStack Query, persistent prefs → Tauri commands.
 * The fs-watch invalidation hook is mounted here so every view /
 * drawer benefits from fresh disk data without each one
 * re-subscribing.
 */
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Columns2, Plus } from 'lucide-react'
import { useWorkspaceStore, type WorkspaceView } from '@/store/workspace-store'
import { useBeadsInvalidation } from '@/hooks/useBeadsInvalidation'
import { useBeadsRealtimeSync } from '@/hooks/useBeadsRealtimeSync'
import { useKeyboardNavigation } from '@/hooks/use-keyboard-navigation'
import { useHistoryNavigation } from '@/hooks/use-history-navigation'
import { useIssueTabs, useIssueTabsRows } from '@/hooks/useIssueTabs'
import { navigateHistory, useHistoryReach } from '@/store/history-store'
import { usePlatform } from '@/hooks/use-platform'
import { useAutoSync } from '@/hooks/use-remote-sync'
import { SyncHeaderButton } from '@/features/sync/SyncHeaderButton'
import { WorkspaceSetupPanel } from '@/features/sync/WorkspaceSetupPanel'
import { setupPlanQueryKey } from '@/lib/remote-sync'
import { commands } from '@/lib/tauri-bindings'
import { StoreSizeNotice } from '@/components/diagnostics/StoreSizeNotice'
import { CachedRowsNotice } from '@/features/bootstrap/CachedRowsNotice'
import { ServerStateNotice } from '@/features/bootstrap/ServerStateNotice'
import { BdCompatibilityBanner } from '@/features/bootstrap/BdCompatibilityBanner'
import { SchemaGateDialog } from '@/features/bootstrap/SchemaGateDialog'
import { AgentNotifier } from '@/features/agents/AgentNotifier'
import { useMcpContext } from '@/hooks/useMcpServer'
import { IssueDetailDrawer } from '@/features/issues/IssueDetailDrawer'
import { IssueDetailPane } from '@/features/issues/IssueDetailPane'
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable'
import { useDefaultLayout } from 'react-resizable-panels'
import { useSplitWideWindow, useWideWindow } from '@/hooks/use-wide-window'
import { splitOf, useSplitViewStore } from '@/store/split-view-store'
import { SplitArea } from './SplitArea'
import { IssueCreateForm } from '@/features/issues/IssueCreateForm'
import { Button } from '@/components/ui/button'
import { executeCommand, useCommandContext } from '@/lib/commands'
import { useUIStore } from '@/store/ui-store'

/** i18n key for the page title of each view (`beads.views.<view>.title`). */
const PAGE_TITLE_KEYS: Record<WorkspaceView, string> = {
  list: 'beads.views.list.title',
  ready: 'beads.views.ready.title',
  blocked: 'beads.views.blocked.title',
  search: 'beads.views.search.title',
  epic: 'beads.views.epic.title',
  graph: 'beads.views.graph.title',
  gates: 'beads.views.gates.title',
  swarm: 'beads.views.swarm.title',
  sync: 'beads.views.sync.title',
  worktree: 'beads.views.worktree.title',
  status: 'beads.views.status.title',
  raw: 'beads.views.raw.title',
  attention: 'beads.views.attention.title',
  projects: 'projects.title',
  activity: 'beads.tabs.activity',
  agents: 'beads.views.agents.title',
  duplicates: 'beads.views.duplicates.title',
  memories: 'beads.views.memories.title',
  safety: 'beads.views.safety.title',
  templates: 'beads.views.templates.title',
  connections: 'beads.views.connections.title',
  reports: 'beads.tabs.reports',
}

/** Tabs against the rows, in its own component: it re-renders on
 *  every row change, the window does not. */
function IssueTabsRows({ cwd }: { cwd: string }) {
  useIssueTabsRows(cwd)
  return null
}

export function MainWindowContent() {
  const { t } = useTranslation()
  const repoPath = useWorkspaceStore(s => s.repoPath)
  const activeView = useWorkspaceStore(s => s.activeView)
  const selectedIssueId = useWorkspaceStore(s => s.selectedIssueId)
  const openIssue = useWorkspaceStore(s => s.openIssue)
  const closeIssue = useWorkspaceStore(s => s.closeIssue)
  const createIssueOpen = useUIStore(s => s.createIssueOpen)
  const setCreateIssueOpen = useUIStore(s => s.setCreateIssueOpen)
  const createIssueParent = useUIStore(s => s.createIssueParent)
  const queryClient = useQueryClient()
  const commandContext = useCommandContext()
  const wideWindow = useWideWindow()
  // Tempo-01 7b: two halves and the detail need 1,400 px; below that
  // the detail opens as a drawer over the right half.
  const split = useSplitViewStore(s => splitOf(s, repoPath) !== null)
  const splitWide = useSplitWideWindow()
  useMcpContext()
  const wide = wideWindow && (!split || splitWide)
  // Work-01 B: the detail sits beside the view; its width is kept.
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: 'collier-detail-split',
    panelIds: ['view', 'detail'],
    onlySaveAfterUserInteractions: true,
  })
  const paneIssueId = wide ? selectedIssueId : null

  // Single fs-watch subscription per main window. Views / drawer all
  // benefit from the invalidation without each one re-subscribing.
  //   - useBeadsRealtimeSync applies the watcher's batches
  //     (`beads-watcher-batch`) to the TanStack Query cache in place
  //   - useBeadsInvalidation is the silent window-focus safety net
  useBeadsRealtimeSync()
  useBeadsInvalidation()
  // M5 keyboard navigation: j/k/Enter/Escape/h/l/`/` wired up
  // here so the active view's rows are navigable from anywhere
  // in the main window. The hook handles its own overlay guards
  // (drawer + command palette).
  useKeyboardNavigation()
  // Work-01 D: back and forward through opened views and issues.
  useHistoryNavigation()
  // Tempo-01 package 7: the issue tabs in the detail's header.
  useIssueTabs()
  const historyReach = useHistoryReach(repoPath)
  const platform = usePlatform()
  const historyShortcut = (bracket: string) =>
    platform === 'macos' ? `⌘${bracket}` : `Ctrl+${bracket}`
  // Opt-in periodic `bd sync` for workspaces with a Dolt remote.
  useAutoSync(repoPath)
  // A fresh clone has `.beads/` but no local database yet: offer
  // `bd bootstrap` instead of views that would all fail to load.
  const setupPlan = useQuery({
    queryKey: setupPlanQueryKey(repoPath ?? ''),
    queryFn: async () => {
      if (repoPath === null) return null
      const result = await commands.bdSetupPlan(repoPath)
      if (result.status === 'ok') return result.data ?? null
      throw result.error
    },
    enabled: repoPath !== null,
    staleTime: Infinity,
    retry: false,
  })

  if (repoPath === null) {
    // Defensive: MainWindow is only rendered once a repo is chosen,
    // so this branch should be unreachable in practice. Render a
    // minimal placeholder instead of a hard crash.
    return (
      <div className="flex h-full flex-1 items-center justify-center bg-[color:var(--background)] text-[color:var(--muted-foreground)]">
        {t('main.noWorkspaceSelected')}
      </div>
    )
  }

  const handleNewIssue = async () => {
    const r = await executeCommand('create-issue', commandContext)
    if (!r.success && r.error) commandContext.showToast(r.error, 'error')
  }

  const handleIssueCreated = (issueId: string) => {
    setCreateIssueOpen(false)
    // The watcher also reports the new issue, but refetching here makes
    // the list show it immediately instead of after the next tick.
    void queryClient.invalidateQueries({ queryKey: ['beads'] })
    openIssue(issueId)
  }

  return (
    <div className="flex h-full flex-col bg-[color:var(--background)]">
      <header
        className="flex h-10 shrink-0 items-center justify-between px-6 border-b border-[color:var(--border)]"
        data-testid="page-header"
      >
        <div className="flex items-center gap-2">
          <div className="-ml-2 flex items-center">
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={!historyReach.back}
              onClick={() => navigateHistory(-1)}
              aria-label={t('history.back')}
              title={`${t('history.back')} (${historyShortcut('[')})`}
              aria-keyshortcuts="Meta+BracketLeft Control+BracketLeft Alt+ArrowLeft"
              data-testid="history-back"
            >
              <ArrowLeft className="size-3.5" aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={!historyReach.forward}
              onClick={() => navigateHistory(1)}
              aria-label={t('history.forward')}
              title={`${t('history.forward')} (${historyShortcut(']')})`}
              aria-keyshortcuts="Meta+BracketRight Control+BracketRight Alt+ArrowRight"
              data-testid="history-forward"
            >
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
          <h1
            className="text-[13px] font-semibold text-[color:var(--foreground)]"
            data-testid="page-title"
          >
            {t(PAGE_TITLE_KEYS[activeView])}
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => useSplitViewStore.getState().toggle(repoPath)}
            aria-pressed={split}
            aria-label={t(split ? 'splitView.join' : 'splitView.split')}
            title={`${t(split ? 'splitView.join' : 'splitView.split')} (${historyShortcut('\\')})`}
            aria-keyshortcuts="Meta+Backslash Control+Backslash"
            data-testid="split-view-toggle"
          >
            <Columns2 className="size-3.5" aria-hidden="true" />
          </Button>
          <SyncHeaderButton cwd={repoPath} />
          {activeView === 'list' || activeView === 'ready' ? (
            <Button
              onClick={handleNewIssue}
              size="sm"
              variant="default"
              data-testid="page-header-new-issue"
            >
              <Plus className="size-3.5" />
              {t('sidebar.newIssue')}
            </Button>
          ) : null}
        </div>
      </header>

      <IssueTabsRows cwd={repoPath} />
      <BdCompatibilityBanner cwd={repoPath} />
      <SchemaGateDialog cwd={repoPath} />
      <AgentNotifier cwd={repoPath} />
      <CachedRowsNotice cwd={repoPath} />
      <StoreSizeNotice cwd={repoPath} />
      <ServerStateNotice cwd={repoPath} />

      <ResizablePanelGroup
        direction="horizontal"
        className="min-h-0 flex-1"
        defaultLayout={defaultLayout}
        onLayoutChanged={onLayoutChanged}
      >
        <ResizablePanel id="view" minSize="380px">
          <div
            className="flex h-full flex-col overflow-hidden"
            data-testid="main-viewport"
            data-region="main"
            tabIndex={-1}
            aria-label={t(PAGE_TITLE_KEYS[activeView])}
          >
            {setupPlan.data ? (
              <WorkspaceSetupPanel cwd={repoPath} plan={setupPlan.data} />
            ) : (
              <SplitArea cwd={repoPath} onOpenIssue={openIssue} />
            )}
          </div>
        </ResizablePanel>
        {paneIssueId !== null ? (
          <>
            <ResizableHandle
              aria-label={t('beads.issueDetail.resize')}
              data-testid="issue-detail-resize"
            />
            <ResizablePanel
              id="detail"
              defaultSize={38}
              minSize="340px"
              maxSize={60}
            >
              <IssueDetailPane
                cwd={repoPath}
                issueId={paneIssueId}
                onClose={closeIssue}
                onOpenIssue={openIssue}
              />
            </ResizablePanel>
          </>
        ) : null}
      </ResizablePanelGroup>

      {selectedIssueId !== null && !wide ? (
        <IssueDetailDrawer
          cwd={repoPath}
          issueId={selectedIssueId}
          onClose={closeIssue}
          onOpenIssue={openIssue}
        />
      ) : null}

      {createIssueOpen ? (
        <IssueCreateForm
          cwd={repoPath}
          initialParent={createIssueParent}
          onClose={() => setCreateIssueOpen(false)}
          onCreated={handleIssueCreated}
        />
      ) : null}
    </div>
  )
}
