/**
 * Navigation layout (Work-01 C): five areas, each with its views.
 *
 *   - Work: «Braucht dich», all issues, ready, blocked, search, plus
 *     the workspace's favourites and saved filters (sidebar only).
 *   - Plan: overview, epics, graph, gates, templates, reports.
 *   - Agents: agents, activity, swarms, worktrees.
 *   - Repository: sync, connections, backup and health, duplicates,
 *     project knowledge.
 *   - Tools: raw command (plus the diagnostics window).
 *
 * The sidebar shows the area switcher on top and only the active
 * area's views below it. «All projects» (`projects`) stays in the
 * workspace rail and belongs to no area. Every view keeps its
 * palette entry (`go-to-view-*` in navigation-commands.ts).
 */
import type { WorkspaceView } from '@/store/workspace-store'

export const AREA_IDS = [
  'work',
  'plan',
  'agents',
  'repository',
  'tools',
] as const
export type AreaId = (typeof AREA_IDS)[number]

export const AREA_VIEWS: Record<AreaId, readonly WorkspaceView[]> = {
  work: ['attention', 'list', 'ready', 'blocked', 'search'],
  plan: ['status', 'epic', 'graph', 'gates', 'templates', 'reports'],
  agents: ['agents', 'activity', 'swarm', 'worktree'],
  repository: ['sync', 'connections', 'safety', 'duplicates', 'memories'],
  tools: ['raw'],
}

/** The area a view belongs to; `null` for «All projects». */
export function areaOf(view: WorkspaceView): AreaId | null {
  for (const area of AREA_IDS) {
    if (AREA_VIEWS[area].includes(view)) return area
  }
  return null
}

/** i18n key of each area's label. */
export const AREA_LABEL_KEYS: Record<AreaId, string> = {
  work: 'sidebar.areas.work',
  plan: 'sidebar.areas.plan',
  agents: 'sidebar.areas.agents',
  repository: 'sidebar.areas.repository',
  tools: 'sidebar.areas.tools',
}

/** i18n key of each view's navigation label. */
export const NAV_VIEW_LABEL_KEYS: Record<WorkspaceView, string> = {
  list: 'beads.tabs.list',
  ready: 'beads.tabs.ready',
  blocked: 'beads.tabs.blocked',
  search: 'beads.tabs.search',
  epic: 'beads.tabs.epic',
  graph: 'beads.tabs.graph',
  gates: 'beads.tabs.gates',
  swarm: 'beads.tabs.swarm',
  sync: 'beads.tabs.sync',
  worktree: 'beads.tabs.worktree',
  status: 'beads.tabs.status',
  raw: 'beads.tabs.raw',
  attention: 'beads.tabs.attention',
  projects: 'projects.title',
  activity: 'beads.tabs.activity',
  agents: 'beads.tabs.agents',
  duplicates: 'beads.tabs.duplicates',
  memories: 'beads.tabs.memories',
  safety: 'beads.tabs.safety',
  templates: 'beads.tabs.templates',
  connections: 'beads.tabs.connections',
  reports: 'beads.tabs.reports',
}
