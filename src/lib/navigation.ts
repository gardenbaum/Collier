/**
 * Navigation layout: which views the sidebar shows and where the
 * tool views went. Every `WorkspaceView` stays routable; this file
 * only decides what is a main area.
 *
 *   - Overview (`status`), «Braucht dich» (`attention`, with a
 *     counter) and Agents (`agents`), then the Issues group (`list`, `ready`, `blocked`,
 *     `epic`, `search` plus saved views), then Graph, Activity and Reports. Gates are part
 *     of «Braucht dich» (which links to the full gate list) and the
 *     palette.
 *   - `sync`, `worktree`, `duplicates`, `memories`, `templates`, `connections` and `safety`: workspace menu (sync also in the page
 *     header); `swarm` and `raw`: command palette. Every view has a
 *     palette entry (`go-to-view-*` in navigation-commands.ts).
 */
import type { WorkspaceView } from '@/store/workspace-store'

export const PRIMARY_VIEWS_BEFORE_ISSUES: readonly WorkspaceView[] = [
  'status',
  'attention',
  'agents',
]

export const ISSUE_VIEWS: readonly WorkspaceView[] = [
  'list',
  'ready',
  'blocked',
  'epic',
  'search',
]

export const PRIMARY_VIEWS_AFTER_ISSUES: readonly WorkspaceView[] = [
  'graph',
  'activity',
  'reports',
]

/** Tool views listed in the workspace menu (all are in the palette). */
export const WORKSPACE_MENU_VIEWS: readonly WorkspaceView[] = [
  'sync',
  'worktree',
  'duplicates',
  'memories',
  'templates',
  'connections',
  'safety',
]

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
