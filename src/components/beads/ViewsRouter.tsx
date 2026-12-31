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
import { useInactiveHalf } from '@/lib/split-half'
import { useWorkspaceStore } from '@/store/workspace-store'
import { IssuesArea } from '../../features/issues/IssuesArea'
import { ReadyView } from '../../features/issues/ReadyView'
import { BlockedView } from '../../features/issues/BlockedView'
import { SearchView } from '../../features/issues/SearchView'
import { EpicView } from '../../features/epics/EpicView'
import { StatusOverviewView } from '../../features/status/StatusOverviewView'
import { AttentionView } from '../../features/attention/AttentionView'
import { ActivityView } from '../../features/activity/ActivityView'
import { AgentsView } from '../../features/agents/AgentsView'

// The views a session usually opens (list, ready, blocked, search,
// epics, status, attention, activity, agents) are in the main bundle.
// The others load on first use (Native-02 B13).
const ConnectionsView = lazy(() =>
  import('../../features/repository/ConnectionsView').then(m => ({
    default: m.ConnectionsView,
  }))
)
const ReportsView = lazy(() =>
  import('../../features/reports/ReportsView').then(m => ({
    default: m.ReportsView,
  }))
)
const DepGraphView = lazy(() =>
  import('../../features/graph/DepGraphView').then(m => ({
    default: m.DepGraphView,
  }))
)
const GatesView = lazy(() =>
  import('../../features/gates/GatesView').then(m => ({ default: m.GatesView }))
)
const SwarmView = lazy(() =>
  import('../../features/agents/SwarmView').then(m => ({
    default: m.SwarmView,
  }))
)
const SyncStatusView = lazy(() =>
  import('../../features/repository/SyncStatusView').then(m => ({
    default: m.SyncStatusView,
  }))
)
const WorktreeListView = lazy(() =>
  import('../../features/agents/WorktreeListView').then(m => ({
    default: m.WorktreeListView,
  }))
)
const ProjectsView = lazy(() =>
  import('../../features/projects/ProjectsView').then(m => ({
    default: m.ProjectsView,
  }))
)
const DuplicatesView = lazy(() =>
  import('../../features/repository/DuplicatesView').then(m => ({
    default: m.DuplicatesView,
  }))
)
const MemoriesView = lazy(() =>
  import('../../features/repository/MemoriesView').then(m => ({
    default: m.MemoriesView,
  }))
)
const SafetyView = lazy(() =>
  import('../../features/repository/SafetyView').then(m => ({
    default: m.SafetyView,
  }))
)
const TemplatesView = lazy(() =>
  import('../../features/templates/TemplatesView').then(m => ({
    default: m.TemplatesView,
  }))
)
const RawCommandPanel = lazy(() =>
  import('../../features/raw/RawCommandPanel').then(m => ({
    default: m.RawCommandPanel,
  }))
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
  const liveView = useWorkspaceStore(s => s.activeView)
  // The inactive half of a split shows its own view (Tempo-01 7b).
  const activeView = useInactiveHalf()?.view ?? liveView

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
