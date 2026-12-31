/**
 * depGraphLayout — pure layout + pan/zoom math for `DepGraphView`.
 *
 * Extracted from the React component so the same code paths can be
 * exercised by Vitest (unit) without spinning up the full view tree
 * (or the Tauri IPC layer, which mocks `commands.bdGraph` in tests).
 *
 * The ELK layout itself (`computeLayout`) lives in
 * `depGraphElkLayout.ts`, which only the layout worker imports, so
 * the ~470 KB (gzipped) ELK engine never lands in the main bundle.
 *
 * Concerns here:
 *   1. The laid-out graph types and the card size.
 *   2. `isBlockedNode(node)` — single source of truth for "this node
 *      should render as blocked", so the SVG component and the unit
 *      test never drift.
 *   3. `edgeKind(type)` — classify each DependencyType into the
 *      visual treatments: blocker / parent (solid, structural) vs
 *      related (dashed, informational).
 *   4. Pan / zoom math (`zoomAroundPoint`, `panByDrag`,
 *      `viewBoxFor`, `centreOnLayout`).
 *
 * No React, no DOM — only the math + classification.
 */
import type { GraphNode, DependencyType } from '@/lib/bindings'
import { palette } from '@/lib/design-tokens'

/** Dimensions of one rendered node card in layout units. */
export const NODE_WIDTH = 240
export const NODE_HEIGHT = 64

export interface LaidOutNode {
  /** Same id as the input GraphNode. */
  id: string
  /** Center-x in layout coordinates. */
  x: number
  /** Center-y in layout coordinates. */
  y: number
  /** The original GraphNode so the renderer can label / colour. */
  data: GraphNode
}

export interface LaidOutEdge {
  /** Blocker / parent end (the arrow's tail). */
  source: string
  /** Dependent end (the arrow's head). */
  target: string
  depType: DependencyType
  /**
   * Polyline points in layout coordinates, one vertex per element.
   * `points[0]` is at the source end, `points[last]` at the target
   * end. An empty array means the layout produced no route — the
   * renderer skips the edge.
   */
  points: readonly { x: number; y: number }[]
}

export interface LaidOutGraph {
  nodes: LaidOutNode[]
  edges: LaidOutEdge[]
  /** Total layout width (the renderer uses this to size the canvas). */
  width: number
  /** Total layout height. */
  height: number
}

/**
 * Decide whether a node should render with the "blocked" highlight.
 *
 * bd already sets `status = blocked` when an issue has an open
 * blocker, so the Rust side surfaces it on the `GraphNode`. We
 * delegate to that field — no client-side recomputation, no race
 * with the file-watcher, and the unit test reads the same flag
 * the renderer does.
 */
export function isBlockedNode(node: GraphNode): boolean {
  return node.status === 'blocked'
}

/**
 * Visual treatment for an edge. `blocker` / `parent` = primary
 * structural edges (solid). `related` = informational edge (dashed:
 * related, tracks, …). The renderer picks a stable colour per kind.
 */
export type EdgeKind = 'blocker' | 'parent' | 'related'

export function edgeKind(depType: DependencyType): EdgeKind {
  switch (depType) {
    case 'blocks':
    case 'conditional_blocks':
    case 'waits_for':
      return 'blocker'
    case 'parent_child':
      return 'parent'
    case 'related':
    case 'tracks':
    case 'discovered_from':
    case 'caused_by':
    case 'validates':
    case 'supersedes':
    case 'duplicates':
      return 'related'
  }
}

/**
 * Clamp a zoom factor to a sane range so the user can't shrink the
 * graph to a single pixel or zoom past the renderer. The lower
 * bound keeps the canvas interactive (click targets stay > 8px);
 * the upper bound keeps it from blowing past memory budgets.
 */
export const ZOOM_MIN = 0.2
export const ZOOM_MAX = 3

/**
 * Highest zoom the "fit" view picks: a graph of two or three issues
 * would otherwise be blown up to giant cards.
 */
export const FIT_ZOOM_MAX = 1.5

export function clampZoom(z: number): number {
  if (Number.isNaN(z)) return 1
  if (z < ZOOM_MIN) return ZOOM_MIN
  if (z > ZOOM_MAX) return ZOOM_MAX
  return z
}

/**
 * Wheel-driven zoom math: scale the canvas around the cursor so
 * the point under the cursor stays under the cursor. Standard
 * "zoom-to-cursor" — without it the graph slides around on every
 * wheel tick.
 *
 * `panX` / `panY` are the top-left of the SVG viewBox in layout
 * coordinates (the same convention `centreOnLayout` returns), and
 * `zoom` is screen pixels per layout unit. `cursor` is in viewport
 * pixels relative to the canvas' top-left corner.
 */
export function zoomAroundPoint(
  current: { panX: number; panY: number; zoom: number },
  cursor: { x: number; y: number },
  deltaZoom: number
): { panX: number; panY: number; zoom: number } {
  const newZoom = clampZoom(current.zoom * deltaZoom)
  // If the clamp swallowed the delta (already at the cap), return
  // the current state unchanged. Skipping the math here keeps the
  // graph pinned when the user wheels past the cap.
  if (newZoom === current.zoom) return current
  // The layout point under the cursor, before the zoom:
  const layoutX = current.panX + cursor.x / current.zoom
  const layoutY = current.panY + cursor.y / current.zoom
  // New viewBox origin keeps that layout point under the cursor.
  return {
    panX: layoutX - cursor.x / newZoom,
    panY: layoutY - cursor.y / newZoom,
    zoom: newZoom,
  }
}

/**
 * Pan for a pointer drag: moving the pointer by (dx, dy) screen
 * pixels moves the content with it, so the viewBox origin moves
 * the opposite way, scaled into layout units.
 */
export function panByDrag(
  start: { panX: number; panY: number },
  delta: { dx: number; dy: number },
  zoom: number
): { panX: number; panY: number } {
  return {
    panX: start.panX - delta.dx / zoom,
    panY: start.panY - delta.dy / zoom,
  }
}

/**
 * The pan that brings a node back into view, or `null` when it is
 * already fully visible. Used when the canvas shrinks (the detail
 * pane opens beside the graph): the issue just clicked must not end
 * up under the pane. The node is centred, zoom stays.
 */
export function panToShowNode(
  view: { panX: number; panY: number; zoom: number },
  viewport: { width: number; height: number },
  node: { x: number; y: number }
): { panX: number; panY: number } | null {
  if (viewport.width <= 0 || viewport.height <= 0) return null
  const visibleW = viewport.width / view.zoom
  const visibleH = viewport.height / view.zoom
  const inside =
    node.x - NODE_WIDTH / 2 >= view.panX &&
    node.x + NODE_WIDTH / 2 <= view.panX + visibleW &&
    node.y - NODE_HEIGHT / 2 >= view.panY &&
    node.y + NODE_HEIGHT / 2 <= view.panY + visibleH
  if (inside) return null
  return { panX: node.x - visibleW / 2, panY: node.y - visibleH / 2 }
}

/**
 * The SVG `viewBox` for a pan/zoom state: the visible window onto
 * the layout, sized from the viewport (not the layout), so one
 * layout unit is exactly `zoom` screen pixels.
 */
export function viewBoxFor(
  view: { panX: number; panY: number; zoom: number },
  viewport: { width: number; height: number }
): string {
  return `${view.panX} ${view.panY} ${viewport.width / view.zoom} ${viewport.height / view.zoom}`
}

/**
 * Centre the viewport on the layout's bounding box, picking a zoom
 * that fits the layout into the viewport (with a small margin) so
 * the user lands on the whole graph, not on (0,0) of an SVG that
 * is otherwise off-screen. The returned `panX` / `panY` are the
 * top-left of the viewBox in layout coordinates (i.e. they
 * describe what the SVG should render, not a CSS transform).
 *
 * The zoom is clamped to ZOOM_MIN / ZOOM_MAX so pathological layouts
 * (single-line graph, 500-issue workspace) don't end up at a
 * fraction-of-a-pixel scale where click targets become too small
 * for tauri-driver to hit. The 4% margin (0.96) keeps a thin
 * border of empty space so nodes don't kiss the SVG edge.
 */
export function centreOnLayout(
  layout: LaidOutGraph,
  viewport: { width: number; height: number }
): { panX: number; panY: number; zoom: number } {
  if (layout.width === 0 || layout.height === 0) {
    return { panX: 0, panY: 0, zoom: 1 }
  }
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { panX: 0, panY: 0, zoom: 1 }
  }
  const fitZoom = clampZoom(
    Math.min(
      Math.min(viewport.width / layout.width, viewport.height / layout.height) *
        0.96,
      FIT_ZOOM_MAX
    )
  )
  // The viewBox that fits the layout into the viewport, expressed
  // in layout coordinates: top-left = (panX, panY), size in layout
  // units = (viewport / zoom). Centring math keeps the layout
  // visually centred in the viewport.
  const visibleW = viewport.width / fitZoom
  const visibleH = viewport.height / fitZoom
  // A layout too large to fit even at ZOOM_MIN starts at its
  // top-left edge on the overflowing axis: centring would crop both
  // ends and show an arbitrary middle slice instead of the start.
  const panX = visibleW >= layout.width ? (layout.width - visibleW) / 2 : 0
  const panY = visibleH >= layout.height ? (layout.height - visibleH) / 2 : 0
  return { panX, panY, zoom: fitZoom }
}

/**
 * Style for an edge given its kind. The kinds differ by line style,
 * not only by colour (a «blocks» line is solid and dark, a parent
 * link thin and light, a «related» link dashed), so they stay apart
 * for colour-blind readers and in print. The critical path is drawn
 * over them in the accent colour. The legend below the graph uses
 * the same styles (`DepGraphLegend`).
 */
export function edgeStrokeStyle(kind: EdgeKind): {
  stroke: string
  strokeWidth: number
  strokeDasharray: string | undefined
} {
  switch (kind) {
    case 'blocker':
      return {
        stroke: palette.textSecondary,
        strokeWidth: 2,
        strokeDasharray: undefined,
      }
    case 'parent':
      return {
        stroke: palette.borderStrong,
        strokeWidth: 1.5,
        strokeDasharray: undefined,
      }
    case 'related':
      return {
        stroke: palette.textMuted,
        strokeWidth: 1.5,
        strokeDasharray: '5 4',
      }
  }
}

/** Most characters of the ID shown, even beside a short status. */
const ID_CHARS = 18
/**
 * The ID and the status share the card's first row: 196 units from
 * the type icon to the right padding. A 12 px mono character takes
 * about 7.3 units, a 12 px sans one at most about 7 (semibold), and
 * the two texts keep 10 units apart, so the ID gets what the status
 * leaves (at least 4 characters). Long or custom status names thus
 * shorten the ID instead of covering it.
 */
export function idCharsBeside(status: string): number {
  const free = 196 - status.length * 7 - 10
  return Math.max(4, Math.min(ID_CHARS, Math.floor(free / 7.3)))
}

/**
 * Graphs with more nodes than this draw only what is in view. Below
 * it every node stays in the DOM, so small graphs keep Tab order
 * through all nodes and tests can find any node.
 */
export const CULL_MIN_NODES = 300

/**
 * Below this zoom a large graph draws its cards without text and
 * icon: at 0.45 the 14 px title is about 6 px tall and unreadable,
 * and the text is most of what the browser has to paint.
 */
export const DETAIL_MIN_ZOOM = 0.45

/** The part of a large graph that is drawn for one view. */
export interface VisibleGraph {
  nodes: LaidOutNode[]
  edges: LaidOutEdge[]
  /** False when cards are drawn without text (zoomed far out). */
  detail: boolean
}

/**
 * The nodes and edges that touch the viewBox, plus a margin of one
 * card so a card sliding in during a pan is already there. Nodes in
 * `keep` (the open or focused issue) are always drawn, so keyboard
 * focus and the focus ring survive a pan.
 *
 * At 10'000 nodes the SVG with every node took 680–870 ms a frame
 * to pan or zoom in WebKitGTK; only what is in view keeps a frame
 * under 16 ms (see docs/developer/performance-targets.md).
 */
export function visibleGraph(
  layout: LaidOutGraph,
  view: { panX: number; panY: number; zoom: number },
  viewport: { width: number; height: number },
  keep: ReadonlySet<string>
): VisibleGraph {
  const large = layout.nodes.length > CULL_MIN_NODES
  if (!large || viewport.width <= 0 || viewport.height <= 0) {
    return { nodes: layout.nodes, edges: layout.edges, detail: true }
  }
  const left = view.panX - NODE_WIDTH
  const top = view.panY - NODE_HEIGHT
  const right = view.panX + viewport.width / view.zoom + NODE_WIDTH
  const bottom = view.panY + viewport.height / view.zoom + NODE_HEIGHT
  const nodes = layout.nodes.filter(
    node =>
      keep.has(node.id) ||
      (node.x >= left && node.x <= right && node.y >= top && node.y <= bottom)
  )
  const edges = layout.edges.filter(edge => {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const point of edge.points) {
      if (point.x < minX) minX = point.x
      if (point.x > maxX) maxX = point.x
      if (point.y < minY) minY = point.y
      if (point.y > maxY) maxY = point.y
    }
    return minX <= right && maxX >= left && minY <= bottom && maxY >= top
  })
  return { nodes, edges, detail: view.zoom >= DETAIL_MIN_ZOOM }
}
