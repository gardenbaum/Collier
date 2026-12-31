/**
 * Local filters of the dependency graph (Collier wave «Mensch und
 * Agenten im Blick», package 3): hide closed issues and focus on the
 * neighbourhood of one issue. They run on every click, so they stay
 * here without IPC. The critical path — the longest chain of open
 * blockers, the work that decides how long the rest has to wait — is
 * computed in Rust with the graph (Native-01 D05).
 *
 * Edges keep bd's wire orientation here (`source` depends on
 * `target`).
 */
import type { Graph } from '@/lib/bindings'

export interface GraphFilter {
  hideClosed: boolean
  /** Drop epic → child links (`parent_child`); default: shown. */
  hideParentLinks?: boolean
  /** Drop issues with no link left after the other filters. */
  onlyConnected?: boolean
  /** Show only issues within `depth` links of `id`, in any direction. */
  focus: { id: string; depth: number } | null
}

/** The subgraph the view shows; edges need both ends visible. */
export function filterGraph(graph: Graph, filter: GraphFilter): Graph {
  let nodes = filter.hideClosed
    ? graph.nodes.filter(node => node.status !== 'closed')
    : graph.nodes
  let ids = new Set(nodes.map(node => node.id))
  let edges = graph.edges.filter(
    e =>
      ids.has(e.source) &&
      ids.has(e.target) &&
      !(filter.hideParentLinks === true && e.depType === 'parent_child')
  )

  const focus = filter.focus
  if (focus !== null && ids.has(focus.id)) {
    const neighbours = new Map<string, string[]>()
    const link = (a: string, b: string) => {
      const list = neighbours.get(a)
      if (list) list.push(b)
      else neighbours.set(a, [b])
    }
    for (const edge of edges) {
      link(edge.source, edge.target)
      link(edge.target, edge.source)
    }
    const reached = new Set([focus.id])
    let frontier = [focus.id]
    for (let level = 0; level < focus.depth && frontier.length > 0; level++) {
      const next: string[] = []
      for (const id of frontier) {
        for (const other of neighbours.get(id) ?? []) {
          if (reached.has(other)) continue
          reached.add(other)
          next.push(other)
        }
      }
      frontier = next
    }
    nodes = nodes.filter(node => reached.has(node.id))
    ids = reached
    edges = edges.filter(e => ids.has(e.source) && ids.has(e.target))
  }
  if (filter.onlyConnected === true) {
    const linked = new Set(edges.flatMap(e => [e.source, e.target]))
    // The focused issue stays even when it has no link left.
    nodes = nodes.filter(n => linked.has(n.id) || n.id === focus?.id)
  }
  return { nodes, edges }
}

export interface CriticalPath {
  /** Issue ids from the first blocker to the last blocked issue. */
  ids: string[]
  /** `${blocker}->${blocked}` for each edge on the path. */
  edges: Set<string>
}

export const criticalEdgeKey = (blocker: string, blocked: string) =>
  `${blocker}->${blocked}`

/**
 * The part of the graph's critical path (computed in Rust per graph,
 * `graph::critical_path`, Native-01 D05) that `visible` shows: its
 * visible issues, and the edges whose both ends are visible.
 */
export function visibleCriticalPath(
  path: readonly string[],
  visible: Graph
): CriticalPath {
  const shown = new Set(visible.nodes.map(node => node.id))
  const edges = new Set<string>()
  for (let i = 1; i < path.length; i++) {
    const blocker = path[i - 1] as string
    const blocked = path[i] as string
    if (shown.has(blocker) && shown.has(blocked)) {
      edges.add(criticalEdgeKey(blocker, blocked))
    }
  }
  return { ids: path.filter(id => shown.has(id)), edges }
}
