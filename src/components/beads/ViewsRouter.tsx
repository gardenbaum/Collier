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
import { StatusOverviewView } from './views/StatusOverviewView'
import { AttentionView } from './views/AttentionView'
import { ActivityView } from './views/ActivityView'
import { AgentsView } from './views/AgentsView'

// The views a session usually opens (list, ready, blocked, search,
// epics, status, attention, activity, agents) are in the main bundle.
// The others load on first use (Native-02 B13).
const ConnectionsView = lazy(() =>
  import('./views/ConnectionsView').then(m => ({ default: m.ConnectionsView }))
)
const ReportsView = lazy(() =>
  import('./views/ReportsView').then(m => ({ default: m.ReportsView }))
)
const DepGraphView = lazy(() =>
  import('./views/DepGraphView').then(m => ({ default: m.DepGraphView }))
)
const GatesView = lazy(() =>
  import('./views/GatesView').then(m => ({ default: m.GatesView }))
)
const SwarmView = lazy(() =>
  import('./views/SwarmView').then(m => ({ default: m.SwarmView }))
)
const SyncStatusView = lazy(() =>
  import('./views/SyncStatusView').then(m => ({ default: m.SyncStatusView }))
)
const WorktreeListView = lazy(() =>
  import('./views/WorktreeListView').then(m => ({
    default: m.WorktreeListView,
  }))
)
const ProjectsView = lazy(() =>
  import('./views/ProjectsView').then(m => ({ default: m.ProjectsView }))
)
const DuplicatesView = lazy(() =>
  import('./views/DuplicatesView').then(m => ({ default: m.DuplicatesView }))
)
const MemoriesView = lazy(() =>
  import('./views/MemoriesView').then(m => ({ default: m.MemoriesView }))
)
const SafetyView = lazy(() =>
  import('./views/SafetyView').then(m => ({ default: m.SafetyView }))
)
const TemplatesView = lazy(() =>
  import('./views/TemplatesView').then(m => ({ default: m.TemplatesView }))
)
const RawCommandPanel = lazy(() =>
  import('./raw/RawCommandPanel').then(m => ({ default: m.RawCommandPanel }))
)

export interface ViewsRouterProps {
  /** Active workspace repository root. */
  cwd: string
  /** Called when a row in a list view is activated. */
  onOpenIssue: (id: string) => void
}

export function ViewsRouter(props: ViewsRouterProps) {
  // One boundary for every view: a view that loads on first use shows
  // nothing for the moment its chunk takes.
  return (
    <Suspense fallback={null}>
      <ActiveView {...props} />
    </Suspense>
  )
}

function ActiveView({ cwd, onOpenIssue }: ViewsRouterProps) {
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
      return <ConnectionsView key={cwd} cwd={cwd} onOpenIssue={onOpenIssue} />
    case 'reports':
      return <ReportsView key={cwd} cwd={cwd} onOpenIssue={onOpenIssue} />
    default:
      return null
  }
}
