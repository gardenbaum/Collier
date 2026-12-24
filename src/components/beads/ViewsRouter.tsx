/**
 * ViewsRouter — single-render switch over the workspace's active view.
 *
 * The router intentionally lives in a dedicated component so the parent
 * (MainWindowContent) can keep its layout structure (header / tabs /
 * content / drawer) in one place. Each branch renders the dedicated
 * view component for the active tab; data fetching and shell styling
 * stay encapsulated inside each view.
 */
import { lazy, Suspense } from 'react'
import { useWorkspaceStore } from '@/store/workspace-store'
import { IssuesArea } from './issues/IssuesArea'
import { ReadyView } from './issues/ReadyView'
import { BlockedView } from './issues/BlockedView'
import { SearchView } from './issues/SearchView'
import { EpicView } from './views/EpicView'
import { DepGraphView } from './views/DepGraphView'
import { GatesView } from './views/GatesView'
import { SwarmView } from './views/SwarmView'
import { SyncStatusView } from './views/SyncStatusView'
import { WorktreeListView } from './views/WorktreeListView'
import { StatusOverviewView } from './views/StatusOverviewView'
import { RawCommandPanel } from './raw/RawCommandPanel'
import { AttentionView } from './views/AttentionView'
import { ProjectsView } from './views/ProjectsView'
import { ActivityView } from './views/ActivityView'
import { AgentsView } from './views/AgentsView'
import { DuplicatesView } from './views/DuplicatesView'
import { MemoriesView } from './views/MemoriesView'
import { SafetyView } from './views/SafetyView'
import { TemplatesView } from './views/TemplatesView'

// Tool views of the wave «Collier verbindet» load on first use, so
// they stay out of the initial bundle.
const ConnectionsView = lazy(() =>
  import('./views/ConnectionsView').then(m => ({ default: m.ConnectionsView }))
)
const ReportsView = lazy(() =>
  import('./views/ReportsView').then(m => ({ default: m.ReportsView }))
)

export interface ViewsRouterProps {
  /** Active workspace repository root. */
  cwd: string
  /** Called when a row in a list view is activated. */
  onOpenIssue: (id: string) => void
}

export function ViewsRouter({ cwd, onOpenIssue }: ViewsRouterProps) {
  const activeView = useWorkspaceStore(s => s.activeView)

  switch (activeView) {
    case 'list':
      return <IssuesArea cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'ready':
      return <ReadyView cwd={cwd} />
    case 'blocked':
      return <BlockedView cwd={cwd} />
    case 'search':
      return <SearchView cwd={cwd} />
    case 'epic':
      return <EpicView cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'graph':
      return <DepGraphView cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'gates':
      return <GatesView cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'swarm':
      return <SwarmView cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'sync':
      return <SyncStatusView cwd={cwd} />
    case 'worktree':
      return <WorktreeListView cwd={cwd} />
    case 'status':
      return <StatusOverviewView cwd={cwd} />
    case 'raw':
      return <RawCommandPanel cwd={cwd} />
    case 'attention':
      return <AttentionView cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'projects':
      return <ProjectsView cwd={cwd} />
    case 'activity':
      return <ActivityView cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'agents':
      return <AgentsView cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'duplicates':
      return <DuplicatesView key={cwd} cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'memories':
      return <MemoriesView key={cwd} cwd={cwd} />
    case 'safety':
      return <SafetyView key={cwd} cwd={cwd} />
    case 'templates':
      return <TemplatesView key={cwd} cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'connections':
      return (
        <Suspense fallback={null}>
          <ConnectionsView key={cwd} cwd={cwd} onOpenIssue={onOpenIssue} />
        </Suspense>
      )
    case 'reports':
      return (
        <Suspense fallback={null}>
          <ReportsView key={cwd} cwd={cwd} onOpenIssue={onOpenIssue} />
        </Suspense>
      )
    default:
      return null
  }
}
