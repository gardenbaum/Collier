/**
 * Graph analysis for the dependency graph (Collier wave «Mensch und
 * Agenten im Blick», package 3): hide closed issues, focus on the
 * neighbourhood of one issue, and find the critical path — the
 * longest chain of open blockers, i.e. the work that decides how
 * long the rest has to wait.
 *
 * Edges keep bd's wire orientation here (`source` depends on
 * `target`); "blocker" edges are `blocks`, `conditional_blocks` and
 * `waits_for` (see `edgeKind`).
 */
import type { Graph, GraphEdge } from '@/lib/bindings'

const BLOCKER_TYPES = new Set(['blocks', 'conditional_blocks', 'waits_for'])

export function isBlockerEdge(edge: GraphEdge): boolean {
  return BLOCKER_TYPES.has(edge.depType)
}

export interface GraphFilter {
  hideClosed: boolean
  /** Show only issues within `depth` links of `id`, in any direction. */
  focus: { id: string; depth: number } | null
}

/** The subgraph the view shows; edges need both ends visible. */
export function filterGraph(graph: Graph, filter: GraphFilter): Graph {
  let nodes = filter.hideClosed
    ? graph.nodes.filter(node => node.status !== 'closed')
    : graph.nodes
  let ids = new Set(nodes.map(node => node.id))
  let edges = graph.edges.filter(e => ids.has(e.source) && ids.has(e.target))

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
 * Longest chain of blocker edges between open issues (by number of
 * issues; ties go to the chain that starts with the smaller id, so
 * the result is stable). Issues in a dependency cycle (bd refuses to
 * create one, but a sync can merge one in) and what waits on them are
 * left out. Returns an
 * empty path when no open issue blocks another.
 */
export function criticalPath(graph: Graph): CriticalPath {
  const open = new Set(
    graph.nodes.filter(node => node.status !== 'closed').map(node => node.id)
  )
  // blocker → issues it blocks
  const blocks = new Map<string, string[]>()
  const indegree = new Map<string, number>()
  for (const id of open) indegree.set(id, 0)
  for (const edge of graph.edges) {
    if (!isBlockerEdge(edge)) continue
    const blocker = edge.target
    const blocked = edge.source
    if (!open.has(blocker) || !open.has(blocked) || blocker === blocked)
      continue
    const list = blocks.get(blocker)
    if (list) list.push(blocked)
    else blocks.set(blocker, [blocked])
    indegree.set(blocked, (indegree.get(blocked) ?? 0) + 1)
  }

  // Kahn's order; what never reaches indegree 0 sits in a cycle.
  const order: string[] = []
  const queue = [...open].filter(id => indegree.get(id) === 0).sort()
  while (queue.length > 0) {
    const id = queue.shift() as string
    order.push(id)
    for (const next of blocks.get(id) ?? []) {
      const left = (indegree.get(next) ?? 0) - 1
      indegree.set(next, left)
      if (left === 0) queue.push(next)
    }
  }

  // Longest chain ending at each issue, walking forward.
  const length = new Map<string, number>()
  const previous = new Map<string, string>()
  for (const id of order) length.set(id, 1)
  for (const id of order) {
    const here = length.get(id) ?? 1
    for (const next of blocks.get(id) ?? []) {
      if (!length.has(next)) continue
      if (here + 1 > (length.get(next) ?? 1)) {
        length.set(next, here + 1)
        previous.set(next, id)
      }
    }
  }

  let end: string | null = null
  let best = 1
  for (const id of order) {
    const len = length.get(id) ?? 1
    if (len > best) {
      best = len
      end = id
    }
  }
  if (end === null) return { ids: [], edges: new Set() }

  const ids = [end]
  let cursor = previous.get(end)
  while (cursor !== undefined) {
    ids.unshift(cursor)
    cursor = previous.get(cursor)
  }
  const edges = new Set<string>()
  for (let i = 1; i < ids.length; i++) {
    edges.add(criticalEdgeKey(ids[i - 1] as string, ids[i] as string))
  }
  return { ids, edges }
}
