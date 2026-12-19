/**
 * depGraphElkLayout — the ELK layout of a dependency graph.
 *
 * Imported only by the layout worker (`depGraphLayout.worker.ts`) and
 * the test-only main-thread fallback in `useGraphLayout`, so the ELK
 * engine (elkjs, ~470 KB gzipped) stays out of the main bundle.
 *
 * Why ELK and not dagre: dagre puts every connected component (and
 * every issue without dependencies) side by side in one row. A real
 * workspace (146 issues, mostly unconnected) came out 27 000 px wide
 * and 1 600 px high, so the fitted view shrank every card to a couple
 * of pixels. ELK (algorithm `layered`) lays each component out on its
 * own, packs the components into rows that follow `ASPECT_RATIO`, and
 * routes edges orthogonally around the cards. It is deterministic for
 * the same input (fixed random seed; the input graph is never mutated).
 */
import ELK from 'elkjs/lib/elk.bundled.js'
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk-api'
import type { Graph } from '@/lib/bindings'
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  type LaidOutEdge,
  type LaidOutGraph,
  type LaidOutNode,
} from './depGraphLayout'

/**
 * Target width:height of the packed layout. A desktop window is
 * wider than tall; packing components to roughly that shape lets
 * the fitted view use the whole canvas.
 */
const ASPECT_RATIO = 1.6

/** Padding around the whole layout, in layout units. */
const MARGIN = 24

/**
 * ELK options. `DOWN` maps onto "upstream blockers at the top,
 * downstream work below" — the mental model Beads users get from
 * `bd dep --blocks`.
 */
const LAYOUT_OPTIONS: Record<string, string> = {
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.separateConnectedComponents': 'true',
  'elk.aspectRatio': String(ASPECT_RATIO),
  'elk.spacing.componentComponent': '48',
  'elk.spacing.nodeNode': '32',
  'elk.spacing.edgeNode': '16',
  'elk.spacing.edgeEdge': '12',
  'elk.layered.spacing.nodeNodeBetweenLayers': '64',
  'elk.layered.spacing.edgeNodeBetweenLayers': '20',
  'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
  'elk.layered.crossingMinimization.forceNodeModelOrder': 'false',
  'elk.padding': `[top=${MARGIN},left=${MARGIN},bottom=${MARGIN},right=${MARGIN}]`,
}

let elk: InstanceType<typeof ELK> | null = null

/**
 * Create the ELK engine now. Inside a Web Worker, loading elkjs sets
 * `self.onmessage` to ELK's own dispatcher (elk.bundled.js does that
 * whenever it finds no `document`), and the bundler only loads it on
 * first use. The layout worker calls this before it installs its own
 * message handler, so ELK can't replace that handler later.
 */
export function prepareElk(): InstanceType<typeof ELK> {
  elk ??= new ELK()
  return elk
}

/**
 * Flatten an ELK edge's route into one polyline. Layered layout gives
 * every edge exactly one section; a straight edge has no bend points.
 */
function edgePoints(edge: ElkExtendedEdge): { x: number; y: number }[] {
  const section = edge.sections?.[0]
  if (section === undefined) return []
  return [
    section.startPoint,
    ...(section.bendPoints ?? []),
    section.endPoint,
  ].map(p => ({ x: p.x, y: p.y }))
}

/**
 * Compute the layout-coordinate layout of a Graph using ELK.
 *
 * **Edge direction reversal.** The Rust `GraphEdge` carries the bd
 * `Dependency` semantics: each edge points FROM the dependent
 * issue (the one that "needs" `target`) TO the issue being
 * depended on. That lays out backwards in a DAG visual — blockers
 * should sit ABOVE the work they're blocking. Before handing the
 * graph to ELK we swap source ↔ target so `direction: DOWN` puts
 * the dependency (the blocker / parent epic) on top. The returned
 * `LaidOutEdge` carries the swapped (source = blocker, target =
 * dependent) orientation, which the SVG renderer uses as the
 * arrow's start / end.
 *
 * Edges that point to a node id absent from the node set (an
 * orphan — possible if a dep was added to a now-deleted issue)
 * are dropped at the input boundary; ELK would reject them.
 */
export async function computeLayout(graph: Graph): Promise<LaidOutGraph> {
  // Short-circuit the empty case so callers can rely on
  // `width === 0 && height === 0` meaning "nothing to draw".
  if (graph.nodes.length === 0) {
    return { nodes: [], edges: [], width: 0, height: 0 }
  }

  const knownIds = new Set(graph.nodes.map(n => n.id))
  const kept = graph.edges.filter(
    e => knownIds.has(e.source) && knownIds.has(e.target)
  )

  // ELK lays out in place: after `layout()` these very objects carry
  // the positions (x/y top-left, always set for a laid-out child)
  // and the edge routes.
  const children: ElkNode[] = graph.nodes.map(node => ({
    id: node.id,
    width: NODE_WIDTH,
    height: NODE_HEIGHT,
  }))
  const elkEdges: ElkExtendedEdge[] = kept.map((edge, index) => ({
    id: `e${index}`,
    // Reversed: the dependency (blocker / parent) is upstream.
    sources: [edge.target],
    targets: [edge.source],
  }))
  const root: ElkNode = {
    id: '__root__',
    layoutOptions: LAYOUT_OPTIONS,
    children,
    edges: elkEdges,
  }

  await prepareElk().layout(root)

  const nodes: LaidOutNode[] = graph.nodes.map((node, index) => {
    const child = children[index] as ElkNode
    return {
      id: node.id,
      x: (child.x as number) + NODE_WIDTH / 2,
      y: (child.y as number) + NODE_HEIGHT / 2,
      data: node,
    }
  })

  const edges: LaidOutEdge[] = kept.map((edge, index) => ({
    source: edge.target,
    target: edge.source,
    depType: edge.depType,
    points: edgePoints(elkEdges[index] as ElkExtendedEdge),
  }))

  return {
    nodes,
    edges,
    width: root.width as number,
    height: root.height as number,
  }
}
